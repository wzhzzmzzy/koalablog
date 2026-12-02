const { Notice, Plugin, PluginSettingTab, Setting } = require('obsidian')
const { NOTE, COMPARE, ComparisonView, RemoteNote, capturePendingEdit } = require('./note.cjs')
const { createTransport, DEFAULT_PROXY_URL } = require('./transport.cjs')
const { BlogLinkSuggest } = require('./suggest.cjs')
const { TREE, FileTree } = require('./tree.cjs')

const defaults = {
  siteUrl: '',
  siteId: '',
  proxyUrl: DEFAULT_PROXY_URL,
  proxyUsername: '',
  tokenSecret: '',
  proxySecret: '',
}

function responseError(status) {
  if (status === 401 || status === 403)
    return new Error('站点凭据无效或没有站主权限。')
  if (status === 404)
    return new Error('远端文件或接口不存在。')
  return new Error(`站点返回 HTTP ${status}`)
}

class BlogSettings extends PluginSettingTab {
  constructor(plugin) {
    super(plugin.app, plugin)
    this.plugin = plugin
  }

  display() {
    const root = this.containerEl
    root.empty()
    const values = { ...this.plugin.config }
    const field = (key, title, description, placeholder = '') => {
      const setting = new Setting(root).setName(title)
      if (description)
        setting.setDesc(description)
      setting.addText(input =>
        input
          .setValue(values[key])
          .setPlaceholder(placeholder)
          .onChange((value) => {
            values[key] = value.trim()
          }),
      )
    }
    field('siteUrl', '博客地址', '填写站点的 HTTPS 根地址。', 'https://blog.example.com')
    field('tokenSecret', '站主令牌的密钥名称', '先在 Obsidian 设置的密钥库中添加设备令牌，在这里填它的名称。')
    field('proxyUrl', '代理地址', '支持 HTTP、HTTPS 和 SOCKS5。', DEFAULT_PROXY_URL)
    field('proxyUsername', '代理用户名', '需要认证时填写。')
    field('proxySecret', '代理密码的密钥名称', '需要密码时填写其在密钥库中的名称。')
    new Setting(root).addButton(button =>
      button
        .setButtonText('测试并保存连接')
        .setCta()
        .onClick(async () => {
          button.setDisabled(true)
          try {
            await this.plugin.configure(values)
            void new Notice('站主连接已验证。')
          }
          catch (error) {
            void new Notice(error.message)
          }
          finally {
            button.setDisabled(false)
          }
        }),
    )
  }
}

module.exports = class Koalablog extends Plugin {
  async onload() {
    this.config = { ...defaults, ...(await this.loadData()) }
    this.drafts = new Map()
    this.creates = new Map()
    this.opening = new Map()
    this.deleting = new Set()
    this.statusEl = this.addStatusBarItem()
    this.statusEl.setAttribute('role', 'status')
    this.linkSuggest = new BlogLinkSuggest(this)
    this.registerEditorSuggest(this.linkSuggest)
    // Obsidian tries built-in providers first. This provider declines all Vault editors.
    const providers = this.app.workspace.editorSuggest.suggests
    providers.splice(providers.indexOf(this.linkSuggest), 1)
    providers.unshift(this.linkSuggest)
    this.registerView(COMPARE, leaf => new ComparisonView(leaf))
    this.registerEvent(this.app.workspace.on('active-leaf-change', (leaf) => {
      if (leaf?.view instanceof RemoteNote)
        leaf.view.update()
      else this.statusEl.empty()
    }))
    this.registerView(TREE, leaf => new FileTree(leaf, this))
    this.registerView(NOTE, leaf => new RemoteNote(leaf, this))
    this.registerEvent(
      this.app.workspace.on('editor-change', (_editor, info) => {
        if (info instanceof RemoteNote && info.draft)
          info.capture()
      }),
    )
    this.addSettingTab(new BlogSettings(this))
    this.addRibbonIcon('cloud', '打开 koalablog', () => this.showTree())
    this.addCommand({ id: 'open-tree', name: '打开 koalablog 目录', callback: () => this.showTree() })
  }

  async connect(config) {
    if (!config.siteUrl || !config.tokenSecret)
      throw new Error('请先在 Koalablog 插件设置中连接站点。')
    const secrets = this.app.secretStorage
    const token = secrets?.getSecret(config.tokenSecret)
    const proxyPassword = config.proxySecret && secrets?.getSecret(config.proxySecret)
    if (!token || (config.proxySecret && !proxyPassword))
      throw new Error('找不到指定的密钥，请检查 Obsidian 密钥库。')
    const client = createTransport({ ...config, token, proxyPassword })
    try {
      const { status, data } = await client.request('/api/sync/site')
      if (status !== 200)
        throw responseError(status)
      if (
        data?.protocolVersion !== 1
        || !data.siteId
        || !data.capabilities?.includes('files')
        || !data.capabilities.includes('site-bound-writes')
      ) {
        throw new Error('站点尚未支持 koalablog 文件接口。')
      }
      if (config.siteId && data.siteId !== config.siteId)
        throw new Error('站点标识已改变，请重新核对连接设置。')
      return Object.assign(client, { siteId: data.siteId, capabilities: data.capabilities })
    }
    catch (error) {
      await client.close()
      throw error
    }
  }

  connection() {
    if (!this.client) {
      const pending = this.connect(this.config)
      this.client = pending
      pending.catch(() => {
        if (this.client === pending)
          this.client = null
      })
    }
    return this.client
  }

  async configure(values) {
    const config = { ...values }
    config.siteId = ''
    const client = await this.connect(config)
    const switching = this.config.siteId !== client.siteId || config.tokenSecret !== this.config.tokenSecret
    try {
      if (
        switching
        && (this.moving || this.deleting.size || [...this.creates.values()].includes('sending')
          || [...this.drafts.values()].some(d => d.dirty || d.pending || d.busy || d.conflict))
      ) {
        throw new Error('当前站点仍有编辑稿或待确认提交，请先保存或对账。')
      }
      config.siteId = client.siteId
      await this.saveData(config)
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

  async requestFor(siteId, route, options) {
    const client = await this.connection()
    if (client.siteId !== siteId)
      throw new Error('当前站点已切换，请重新打开目录。')
    const result = await client.request(route, { ...options, siteId })
    if (result.status === 409 && result.data?.error === 'site_mismatch')
      throw Object.assign(new Error('站点标识已改变，请重新测试并保存连接。'), { code: 'SITE_MISMATCH' })
    return result
  }

  async readFile(siteId, id) {
    const { status, data } = await this.requestFor(siteId, `/api/sync/files/${id}`)
    if (status !== 200)
      throw responseError(status)
    return data.file
  }

  openExternal(url) {
    return require('electron').shell.openExternal(url)
  }

  markUnsaved(siteId, id, unsaved) {
    for (const leaf of this.app.workspace.getLeavesOfType(TREE)) {
      if (leaf.view.siteId === siteId)
        leaf.view.markUnsaved(id, unsaved)
    }
  }

  async showTree() {
    let leaf = this.app.workspace.getLeavesOfType(TREE)[0]
    if (!leaf) {
      leaf = this.app.workspace.getLeftLeaf(false)
      if (!leaf)
        return
      await leaf.setViewState({ type: TREE })
    }
    await this.app.workspace.revealLeaf(leaf)
  }

  refreshTree() {
    return Promise.all(this.app.workspace.getLeavesOfType(TREE).map(leaf => leaf.view.refresh?.()))
  }

  updateTreeFile(siteId, before, after) {
    if (before?.path !== after?.path)
      this.linkSuggest.invalidate()
    const previous = before && { ...before }
    return Promise.all(this.app.workspace.getLeavesOfType(TREE)
      .filter(leaf => leaf.view.siteId === siteId)
      .map(leaf => leaf.view.changeFile(previous, after)))
  }

  findNote(key) {
    return this.app.workspace.getLeavesOfType(NOTE).find((leaf) => {
      const { state } = leaf.getViewState()
      return `${state?.siteId}/${state?.remoteId}` === key
    })
  }

  async openFile(siteId, id, destination, fromTree = false) {
    const key = `${siteId}/${id}`
    const workspace = this.app.workspace
    const open = async (existing) => {
      let reuse
      if (fromTree && !destination && !existing) {
        const leaf = workspace.getMostRecentLeaf()
        const view = leaf?.view
        if (!leaf?.pinned && !leaf?.working && view instanceof RemoteNote && view.siteId === siteId && view.draft) {
          view.capture()
          if (!view.edited && !view.draft.unsaved && !view.draft.busy && !view.editingTitle && !view.pathCommit)
            reuse = leaf
        }
      }
      const leaf = existing || reuse || workspace.getLeaf(destination || 'tab')
      if (!existing)
        await leaf.setViewState({ type: NOTE, active: true, state: { siteId, remoteId: id } })
      await workspace.revealLeaf(leaf)
      workspace.setActiveLeaf(leaf, { focus: true })
      if (leaf.view.getMode?.() === 'source')
        leaf.view.editor?.focus()
      return leaf
    }
    if (destination)
      return open()
    if (this.opening.has(key))
      return this.opening.get(key)
    this.opening.set(key, open(this.findNote(key)))
    try {
      return await this.opening.get(key)
    }
    finally {
      this.opening.delete(key)
    }
  }

  async createFile(siteId, prefix, candidate) {
    const key = `${siteId}:${prefix}`
    const route = '/api/sync/files'
    const state = this.creates.get(key)
    if (state === 'sending')
      throw new Error('同一路径正在提交。')
    if (state) {
      const { status, data } = await this.requestFor(siteId, `${route}?${new URLSearchParams({ path: state.path })}`)
      if (status === 200) {
        this.creates.delete(key)
        await this.updateTreeFile(siteId, null, data.file)
        throw new Error('原路径已有文章。请从目录打开核对。')
      }
      if (status === 404) {
        this.creates.delete(key)
        throw new Error('原路径当前没有文章。如果仍要新建，请再次确认。')
      }
      throw responseError(status)
    }

    this.creates.set(key, 'sending')
    try {
      const { status, data } = await this.requestFor(siteId, route, {
        method: 'POST',
        json: candidate,
      })
      if (status === 201 && data?.file?.id) {
        this.creates.delete(key)
        await this.updateTreeFile(siteId, null, data.file)
        return this.openFile(siteId, data.file.id)
      }
      if (status >= 500 || [408, 429].includes(status) || status === 201) {
        this.creates.set(key, { path: candidate.path })
        throw new Error('新建结果待确认。再次确认会先检查原路径。')
      }
      if (status === 409 && data?.error === 'path_conflict')
        throw Object.assign(new Error('目标路径已占用。'), { code: 'PATH_CONFLICT' })
      throw responseError(status)
    }
    catch (error) {
      if (this.creates.get(key) === 'sending' && ['CONNECTION_FAILED', 'TIMEOUT', 'ABORTED', 'INVALID_RESPONSE', 'UNSAFE_REDIRECT'].includes(error.code))
        this.creates.set(key, { path: candidate.path })
      throw error
    }
    finally {
      if (this.creates.get(key) === 'sending')
        this.creates.delete(key)
    }
  }

  async moveDirectory(siteId, from, to) {
    if (to.startsWith(from))
      throw new Error('不能将目录移入自身或子目录。')
    const client = await this.connection()
    if (!client.capabilities.includes('move-directory'))
      throw new Error('请先更新博客服务端，以支持整目录移动。')
    if (this.moving)
      throw new Error('正在移动目录，请稍后再试。')
    for (const draft of this.drafts.values()) {
      if (draft.file.path.startsWith(from) && (draft.busy || draft.pending || draft.conflict))
        throw new Error('目录中有待确认的提交，请先处理。')
    }
    this.moving = from
    try {
      const { status, data } = await this.requestFor(siteId, '/api/sync/directory', { method: 'PATCH', json: { from, to } })
      if (status === 409 && data?.error === 'path_conflict')
        throw new Error('目标已有同名文件或目录，整目录保留在原位。')
      if (status !== 200 || !Array.isArray(data?.files))
        throw responseError(status)
      for (const file of data.files) {
        const draft = this.drafts.get(`${siteId}/${file.id}`)
        if (!draft || draft.file.revision >= file.revision)
          continue
        if (draft.file.revision + 1 === file.revision && draft.file.path === from + file.path.slice(to.length)) {
          draft.file = { ...draft.file, ...file }
        }
        else {
          draft.conflict = true
        }
        for (const view of draft.views) {
          view.refreshTitle()
          view.update()
        }
      }
      this.linkSuggest.invalidate()
      for (const leaf of this.app.workspace.getLeavesOfType(TREE)) {
        if (leaf.view.siteId === siteId)
          await leaf.view.changeDirectory(from, to)
      }
      void new Notice(`已移动 ${data.files.length} 篇文章 · ${to}`)
    }
    catch (error) {
      if (['TIMEOUT', 'CONNECTION_FAILED', 'INVALID_RESPONSE', 'ABORTED'].includes(error.code)) {
        await this.refreshTree()
        throw new Error('移动结果待确认，请在目录中核对原路径和目标路径。')
      }
      throw error
    }
    finally {
      this.moving = null
    }
  }

  async renameFile(siteId, entry, path) {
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
      if (!(await draft.save((route, options) => this.requestFor(siteId, route, options), path)))
        throw new Error('路径未提交，请核对当前编辑状态。')
      await this.updateTreeFile(siteId, entry, draft.file)
      return
    }
    const { status, data } = await this.requestFor(siteId, `/api/sync/files/${entry.id}`, {
      method: 'PATCH',
      json: { path, baseRevision: entry.revision },
    })
    if (status === 200 && data?.file?.id === entry.id) {
      const draft = this.drafts.get(key)
      if (draft?.file.revision === entry.revision && !draft.busy && !draft.pending) {
        draft.file = { ...draft.file, ...data.file }
        for (const view of draft.views) {
          view.refreshTitle()
          view.update()
        }
      }
      await this.updateTreeFile(siteId, entry, data.file)
      return
    }
    if (status === 409 && data?.error === 'source_conflict') {
      await this.updateTreeFile(siteId, entry, data.file)
      throw new Error('文件已更新，请核对路径后重试。')
    }
    if (status === 404)
      await this.updateTreeFile(siteId, entry, null)
    if (status === 409 && data?.error === 'path_conflict')
      throw new Error('目标路径已占用。')
    throw responseError(status)
  }

  async trashFile(siteId, entry) {
    const key = `${siteId}/${entry.id}`
    if (this.deleting.has(key))
      return
    const draft = this.drafts.get(key)
    capturePendingEdit(draft)
    if (draft?.dirty || draft?.pending || draft?.busy || draft?.conflict)
      throw new Error('这篇文章还有编辑稿或待确认的保存，请先处理后再删除。')

    this.deleting.add(key)
    try {
      const { status, data } = await this.requestFor(siteId, `/api/sync/files/${entry.id}`, {
        method: 'DELETE',
        json: { baseRevision: entry.revision },
      })
      if (status === 409 && data?.error === 'source_conflict') {
        await this.updateTreeFile(siteId, entry, data.file)
        throw new Error('文件已有更新，请核对后重新删除。')
      }
      if (status === 404)
        await this.updateTreeFile(siteId, entry, null)
      if (status !== 200 || data?.file?.id !== entry.id)
        throw responseError(status)
      await this.updateTreeFile(siteId, entry, null)
      const current = this.drafts.get(key)
      capturePendingEdit(current)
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
