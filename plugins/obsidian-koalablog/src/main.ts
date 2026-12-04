import type { PaneType, WorkspaceLeaf } from 'obsidian'
import type { SharedDraft } from './note'
import type { Candidate, FileMetadata } from './protocol'
import type { Config } from './settings'
import { Notice, Platform, Plugin } from 'obsidian'
import { connect, SiteFiles } from './connection'
import { mobileConsentKey, proxyBinding } from './device-network'
import { prioritize } from './host'
import { COMPARE, ComparisonView, NOTE, RemoteNote } from './note'
import { code, metadata, movedFiles, readMetadata, record, responseError } from './protocol'
import { BlogSettings, defaults } from './settings'
import { BlogLinkSuggest } from './suggest'
import { FileTree, TREE } from './tree'

export default class Koalablog extends Plugin {
  readonly site = new SiteFiles(() => this.connection())
  config = defaults
  readonly drafts = new Map<string, SharedDraft>()
  readonly creates = new Map<string, 'sending' | { path: string }>()
  readonly opening = new Map<string, Promise<WorkspaceLeaf>>()
  readonly deleting = new Set<string>()
  client?: ReturnType<typeof connect>
  statusEl?: HTMLElement
  linkSuggest!: BlogLinkSuggest
  moving: string | null = null
  unloading = false

  private get trees() {
    return this.app.workspace.getLeavesOfType(TREE).map(leaf => leaf.view).filter(view => view instanceof FileTree)
  }

  async onload() {
    const saved = record(await this.loadData())
    this.config = { ...defaults }
    for (const key of Object.keys(defaults) as (keyof Config)[]) {
      if (typeof saved[key] === 'string')
        this.config[key] = saved[key]
    }
    if (Platform.isDesktopApp) {
      this.statusEl = this.addStatusBarItem()
      this.statusEl.setAttribute('role', 'status')
    }
    this.linkSuggest = new BlogLinkSuggest(this)
    this.registerEditorSuggest(this.linkSuggest)
    // Obsidian tries built-in providers first. This provider declines all Vault editors.
    prioritize(this.app.workspace, this.linkSuggest)
    this.registerView(COMPARE, leaf => new ComparisonView(leaf))
    this.registerEvent(this.app.workspace.on('active-leaf-change', (leaf) => {
      if (leaf?.view instanceof RemoteNote)
        leaf.view.update()
      else this.statusEl?.empty()
    }))
    this.registerView(TREE, leaf => new FileTree(leaf, this))
    this.registerView(NOTE, leaf => new RemoteNote(leaf, this))
    this.addSettingTab(new BlogSettings(this))
    this.addRibbonIcon('cloud', '打开 koalablog', () => this.showTree())
    this.addCommand({ id: 'open-tree', name: '打开博客目录', callback: () => this.showTree() })
  }

  connection() {
    if (!this.client) {
      const pending = connect(this.app, this.config, Platform.isDesktopApp)
      this.client = pending
      pending.catch(() => {
        if (this.client === pending)
          this.client = undefined
      })
    }
    return this.client
  }

  async configure(values: Config, allowMobileNetwork: boolean) {
    const config = { ...values }
    config.siteId = ''
    const client = await connect(this.app, config, Platform.isDesktopApp, allowMobileNetwork)
    const switching = this.config.siteId !== client.siteId || config.tokenSecret !== this.config.tokenSecret
    try {
      if (
        switching
        && (this.moving || this.deleting.size || this.creates.size
          || [...this.drafts.values()].some(d => d.unsaved))
      ) {
        throw new Error('当前站点仍有编辑稿或待确认提交，请先保存或对账。')
      }
      config.siteId = client.siteId
      await this.saveData(config)
      if (!Platform.isDesktopApp && config.proxyUrl && allowMobileNetwork)
        this.app.saveLocalStorage(mobileConsentKey, proxyBinding(config))
    }
    catch (error) {
      await client.close()
      throw error
    }
    const old = this.client
    this.config = config
    this.client = Promise.resolve(client)
    if (old)
      void old.then(c => c.close()).catch(() => {})
    if (switching) {
      for (const leaf of this.app.workspace.getLeavesOfType(NOTE)) leaf.detach()
      this.drafts.clear()
      this.creates.clear()
    }
    await this.refreshTree()
  }

  openExternal(url: string) {
    if (['https:', 'http:', 'mailto:'].includes(new URL(url).protocol))
      window.open(url, '_blank', 'noopener')
  }

  markUnsaved(siteId: string, id: number, unsaved: boolean) {
    for (const tree of this.trees) {
      if (tree.siteId === siteId)
        tree.markUnsaved(id, unsaved)
    }
  }

  async showTree() {
    let leaf: WorkspaceLeaf | null = this.app.workspace.getLeavesOfType(TREE)[0]
    if (!leaf) {
      leaf = this.app.workspace.getLeftLeaf(false)
      if (!leaf)
        return
      await leaf.setViewState({ type: TREE })
    }
    await this.app.workspace.revealLeaf(leaf)
  }

  refreshTree() {
    return Promise.all(this.trees.map(tree => tree.refresh()))
  }

  updateTreeFile(siteId: string, before: FileMetadata | null, after: FileMetadata | null) {
    if (before?.path !== after?.path)
      this.linkSuggest.invalidate()
    return Promise.all(this.trees.filter(tree => tree.siteId === siteId).map(tree => tree.changeFile(before, after)))
  }

  findNote(key: string) {
    return this.app.workspace.getLeavesOfType(NOTE).find((leaf) => {
      const { state } = leaf.getViewState()
      return typeof state?.siteId === 'string' && typeof state.remoteId === 'number' && `${state.siteId}/${state.remoteId}` === key
    })
  }

  async openFile(siteId: string, id: number, destination?: PaneType | false, fromTree = false): Promise<WorkspaceLeaf> {
    const key = `${siteId}/${id}`
    const workspace = this.app.workspace
    const open = async (existing?: WorkspaceLeaf) => {
      let reuse
      if (fromTree && !destination && !existing) {
        const leaf = workspace.getMostRecentLeaf()
        const view = leaf?.view
        if (!leaf?.pinned && !leaf?.working && view instanceof RemoteNote && view.siteId === siteId && view.draft) {
          if (!view.edited && !view.draft.unsaved && !view.editingTitle && !view.pathCommit)
            reuse = leaf
        }
      }
      const leaf = existing || reuse || workspace.getLeaf(destination || 'tab')
      if (!existing)
        await leaf.setViewState({ type: NOTE, active: true, state: { siteId, remoteId: id } })
      await workspace.revealLeaf(leaf)
      workspace.setActiveLeaf(leaf, { focus: true })
      if (leaf.view instanceof RemoteNote && leaf.view.getMode() === 'source')
        leaf.view.editor?.focus()
      return leaf
    }
    if (destination)
      return open()
    const existing = this.opening.get(key)
    if (existing)
      return existing
    const pending = open(this.findNote(key))
    this.opening.set(key, pending)
    try {
      return await pending
    }
    finally {
      this.opening.delete(key)
    }
  }

  async createFile(siteId: string, prefix: string, candidate: Candidate) {
    const key = `${siteId}:${prefix}`
    const route = '/api/sync/files'
    const state = this.creates.get(key)
    if (state === 'sending')
      throw new Error('同一路径正在提交。')
    if (state) {
      const existing = await this.site.lookup(siteId, state.path)
      this.creates.delete(key)
      if (existing) {
        await this.updateTreeFile(siteId, null, existing)
        throw new Error('原路径已有文章。请从目录打开核对。')
      }
      throw new Error('原路径当前没有文章。如果仍要新建，请再次确认。')
    }

    this.creates.set(key, 'sending')
    try {
      const { status, data } = await this.site.request(siteId, route, {
        method: 'POST',
        json: candidate,
      })
      if (status === 201) {
        const receipt = metadata.safeParse(record(data).file)
        if (!receipt.success)
          throw Object.assign(new Error('新建结果待确认。再次确认会先检查原路径。'), { code: 'INVALID_RESPONSE' })
        this.creates.delete(key)
        await this.updateTreeFile(siteId, null, receipt.data)
        return this.openFile(siteId, receipt.data.id)
      }
      if (status >= 500 || [408, 429].includes(status)) {
        this.creates.set(key, { path: candidate.path })
        throw new Error('新建结果待确认。再次确认会先检查原路径。')
      }
      if (status === 409 && record(data).error === 'path_conflict')
        throw Object.assign(new Error('目标路径已占用。'), { code: 'PATH_CONFLICT' })
      throw responseError(status)
    }
    catch (error) {
      if (this.creates.get(key) === 'sending' && ['CONNECTION_FAILED', 'TIMEOUT', 'ABORTED', 'INVALID_RESPONSE', 'UNSAFE_REDIRECT'].includes(code(error)))
        this.creates.set(key, { path: candidate.path })
      throw error
    }
    finally {
      if (this.creates.get(key) === 'sending')
        this.creates.delete(key)
    }
  }

  async moveDirectory(siteId: string, from: string, to: string) {
    if (to.startsWith(from))
      throw new Error('不能将目录移入自身或子目录。')
    const client = await this.connection()
    if (!client.capabilities.includes('move-directory'))
      throw new Error('请先更新博客服务端，以支持整目录移动。')
    if (this.moving)
      throw new Error('正在移动目录，请稍后再试。')
    for (const draft of this.drafts.values()) {
      if (draft.file.path.startsWith(from) && !draft.canSubmit)
        throw new Error('目录中有待确认的提交，请先处理。')
    }
    this.moving = from
    try {
      const { status, data } = await this.site.request(siteId, '/api/sync/directory', { method: 'PATCH', json: { from, to } })
      if (status === 409 && record(data).error === 'path_conflict')
        throw new Error('目标已有同名文件或目录，整目录保留在原位。')
      if (status !== 200)
        throw responseError(status)
      const { files } = movedFiles.parse(data)
      for (const file of files) {
        const draft = this.drafts.get(`${siteId}/${file.id}`)
        if (!draft)
          continue
        draft.applyMove(file, from + file.path.slice(to.length))
        draft.syncViews({ title: true })
      }
      this.linkSuggest.invalidate()
      for (const tree of this.trees) {
        if (tree.siteId === siteId)
          await tree.changeDirectory(from, to)
      }
      void new Notice(`已移动 ${files.length} 篇文章 · ${to}`)
    }
    catch (error) {
      if (['TIMEOUT', 'CONNECTION_FAILED', 'INVALID_RESPONSE', 'ABORTED'].includes(code(error))) {
        await this.refreshTree()
        throw new Error('移动结果待确认，请在目录中核对原路径和目标路径。')
      }
      throw error
    }
    finally {
      this.moving = null
    }
  }

  async renameFile(siteId: string, entry: FileMetadata, path: string) {
    if (entry.path === path)
      return
    const key = `${siteId}/${entry.id}`
    if (this.deleting.has(key))
      throw new Error('正在移入回收站。')
    const draft = this.drafts.get(key)
    if (draft) {
      if (draft.file.revision !== entry.revision) {
        if (draft.file.revision > entry.revision)
          await this.updateTreeFile(siteId, entry, draft.file)
        throw new Error('目录和编辑稿的版本不同，请先对照远端。')
      }
      const view = draft.views.values().next().value
      if (view) {
        if (!(await view.submit(path)))
          throw new Error(view.message || '路径未提交，请核对当前编辑状态。')
        return
      }
      if (!(await draft.save((route, options) => this.site.request(siteId, route, options), path)))
        throw new Error('路径未提交，请核对当前编辑状态。')
      await this.updateTreeFile(siteId, entry, draft.file)
      return
    }
    const { status, data } = await this.site.request(siteId, `/api/sync/files/${entry.id}`, {
      method: 'PATCH',
      json: { path, baseRevision: entry.revision },
    })
    if (status === 200) {
      const saved = readMetadata(data, entry.id)
      const current = this.drafts.get(key)
      if (current?.file.revision === entry.revision && current.canSubmit) {
        current.applyMove(saved, entry.path)
        current.syncViews({ title: true })
      }
      await this.updateTreeFile(siteId, entry, saved)
      return
    }
    if (status === 409 && record(data).error === 'source_conflict') {
      await this.updateTreeFile(siteId, entry, readMetadata(data))
      throw new Error('文件已更新，请核对路径后重试。')
    }
    if (status === 404)
      await this.updateTreeFile(siteId, entry, null)
    if (status === 409 && record(data).error === 'path_conflict')
      throw new Error('目标路径已占用。')
    throw responseError(status)
  }

  async trashFile(siteId: string, entry: FileMetadata) {
    const key = `${siteId}/${entry.id}`
    if (this.deleting.has(key))
      return
    const draft = this.drafts.get(key)
    if (draft?.unsaved)
      throw new Error('这篇文章还有编辑稿或待确认的保存，请先处理后再删除。')

    this.deleting.add(key)
    try {
      const { status, data } = await this.site.request(siteId, `/api/sync/files/${entry.id}`, {
        method: 'DELETE',
        json: { baseRevision: entry.revision },
      })
      if (status === 409 && record(data).error === 'source_conflict') {
        await this.updateTreeFile(siteId, entry, readMetadata(data))
        throw new Error('文件已有更新，请核对后重新删除。')
      }
      if (status === 404)
        await this.updateTreeFile(siteId, entry, null)
      if (status !== 200 || readMetadata(data).id !== entry.id)
        throw responseError(status)
      await this.updateTreeFile(siteId, entry, null)
      const current = this.drafts.get(key)
      if (current?.dirty) {
        void new Notice('文章已移入回收站。删除期间输入的文字仍在编辑稿中，请先复制或在网页后台恢复文章。')
      }
      else {
        for (const leaf of this.app.workspace.getLeavesOfType(NOTE)) {
          const state = leaf.getViewState().state
          if (state?.siteId === siteId && state.remoteId === entry.id)
            leaf.detach()
        }
        this.drafts.delete(key)
        void new Notice(`已移入博客回收站 · ${entry.path}`)
      }
    }
    finally {
      this.deleting.delete(key)
    }
  }

  onunload() {
    this.unloading = true
    const client = this.client
    if (client)
      void client.then(connection => connection.close()).catch(() => {})
  }
}
