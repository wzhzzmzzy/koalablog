import type { ViewUpdate } from '@codemirror/view'
import type { Menu, ViewStateResult, WorkspaceLeaf } from 'obsidian'
import type Koalablog from './main'
import type { Request } from './protocol'
import { ItemView, MarkdownView, Modal, Notice, Platform, Scope, setIcon } from 'obsidian'
import { installAttachments } from './attachments'
import { editorText, RemoteDraft } from './draft'
import { followLink } from './links'
import { installPreview } from './preview'
import { message } from './protocol'
import { articleUrl } from './urls'

const NOTE = 'koalablog-file'
const COMPARE = 'koalablog-compare'
function button(parent: HTMLElement, text: string, action: () => void | Promise<void>) {
  const element = parent.createEl('button', { text })
  element.onclick = () => {
    void Promise.resolve().then(action).catch(error => new Notice(message(error)))
  }
  return element
}

export class SharedDraft extends RemoteDraft {
  readonly views = new Set<RemoteNote>()

  syncViews({ content = false, title = false, origin }: { content?: boolean, title?: boolean, origin?: RemoteNote } = {}) {
    const text = content ? editorText(this.text) : undefined
    for (const view of this.views) {
      if (text !== undefined && view !== origin && view.getViewData() !== text)
        view.setViewData(text, false)
      if (title)
        view.refreshTitle()
      view.update()
    }
  }
}

class RemoteNote extends MarkdownView {
  draft: SharedDraft | null = null
  siteId = ''
  remoteId = 0
  key = ''
  edited = false
  message = ''
  unsaved?: boolean
  pathCommit: Promise<boolean> | null = null
  editingTitle: HTMLElement | null = null
  originalPath = ''
  request!: Request
  preview: ReturnType<typeof installPreview>
  attachments!: ReturnType<typeof installAttachments>
  saveEl!: HTMLElement
  webEl!: HTMLElement
  webEditEl!: HTMLElement
  constructor(leaf: WorkspaceLeaf, readonly plugin: Koalablog) {
    super(leaf)
    this.allowNoFile = true
    this.scope = this.scope || new Scope(this.app.scope)
    this.scope.register(['Mod'], 's', () => {
      if (!this.containerEl.contains(this.containerEl.ownerDocument.activeElement))
        return
      void this.submit()
      return false
    })
    this.registerDomEvent(
      this.contentEl.win,
      'keydown',
      (event) => {
        if (event.isComposing || event.altKey || event.shiftKey || !event.composedPath().includes(this.contentEl))
          return
        const save = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's'
        const rename = !event.ctrlKey && !event.metaKey && event.key === 'F2'
        if (!save && !rename)
          return
        event.preventDefault()
        event.stopImmediatePropagation()
        if (save)
          void this.submit()
        else this.editPath()
      },
      true,
    )
    // Obsidian's own source-mode command hardcodes the markdown view type.
    // Only redirect a mode change bearing this remote note's identity.
    const original = leaf.setViewState.bind(leaf)
    const changeState: WorkspaceLeaf['setViewState'] = (next, ...rest) => {
      if (next.type === 'markdown' && !next.state?.file && next.state?.siteId && next.state.siteId === this.siteId && next.state.remoteId === this.remoteId)
        next = { ...next, type: NOTE }
      return original(next, ...rest)
    }
    leaf.setViewState = changeState
    this.register(() => {
      if (leaf.setViewState === changeState)
        leaf.setViewState = original
    })
    this.preview = installPreview(this)
    const trigger = this.editMode.triggerClickableToken.bind(this.editMode)
    this.editMode.triggerClickableToken = (token, destination) => {
      if (token.type === 'internal-link' || token.type.startsWith('external-')) {
        const href = token.type === 'external-ref-link'
          ? this.preview.referenceHref(token.text)
          : token.text
        // Native relative Markdown links and wikilinks are both called internal-link.
        const wiki = token.type === 'internal-link' && 'displayText' in token
        void followLink(this, href, destination === true ? 'tab' : destination, wiki)
      }
      else {
        trigger(token, destination)
      }
    }
    for (const name of ['click', 'auxclick'] as const) {
      this.registerDomEvent(this.contentEl, name, (event) => {
        const link = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-koala-link], .cm-embed-block a.internal-link, .cm-embed-block a.external-link')
        if (!link || event.button > 1)
          return
        event.preventDefault()
        event.stopImmediatePropagation()
        const href = link.dataset.koalaLink ?? link.dataset.href ?? link.getAttribute('href')
        const nativeWiki = link.classList.contains('internal-link') && !link.hasAttribute('data-koala-link') && href?.startsWith('/')
        void followLink(this, href, event.button === 1 || event.metaKey || event.ctrlKey ? 'tab' : false, link.hasAttribute('data-koala-wiki') || nativeWiki)
      }, true)
    }
  }

  // Vault files belong to their registered native view, even when this tab is active.
  canAcceptExtension() { return false }

  // Native quick preview broadcasts by Vault file. All remote notes have file === null.
  // Only RemoteDraft may propagate edits between views of the same blog article.
  onInternalDataChange() {
    const text = this.getViewData()
    if (this.data !== text) {
      this.data = text
      this.loadFrontmatter(text)
    }
  }

  onExternalDataChange() {}

  canShowProperties() { return false }

  get path() {
    return this.draft ? `${this.draft.file.path.slice(1)}.md` : ''
  }

  async onSwitchView(event: MouseEvent) {
    event.preventDefault()
    const state = { ...this.getState(), mode: this.getMode() === 'preview' ? 'source' : 'preview' }
    const leaf = event.metaKey || event.ctrlKey ? this.app.workspace.getLeaf('split') : this.leaf
    await leaf.setViewState({ type: NOTE, state, active: true }, { focus: true })
  }

  getViewType() {
    return NOTE
  }

  getDisplayText() {
    return this.draft?.file.path.split('/').pop() || 'Koalablog'
  }

  getState() {
    return { siteId: this.siteId, remoteId: this.remoteId, mode: this.getMode(), source: this.editMode.sourceMode }
  }

  // The host saves on blur and teardown. Only the explicit site command may publish.
  async save() {}
  async onOpen() {
    await super.onOpen()
    this.saveEl = this.addAction('save', '保存到博客', () => this.submit())
    this.webEl = this.addAction('external-link', '打开文章网页', () => this.openWeb(false))
    this.webEditEl = this.addAction('square-pen', '打开网页编辑器', () => this.openWeb(true))
    this.attachments = installAttachments(this, message => void new Notice(message))
    for (const el of [this.titleEl, this.inlineTitleEl]) {
      if (el)
        this.bindPath(el)
    }
    this.update()
  }

  async setState(state: { siteId?: string, remoteId?: number, mode?: string, source?: boolean }, result: ViewStateResult) {
    const siteId = state.siteId ?? this.siteId
    const id = state.remoteId ?? this.remoteId
    if (!siteId || !Number.isSafeInteger(id) || id < 1)
      return
    const same = siteId === this.siteId && id === this.remoteId ? this.draft : null
    if (same) {
      this.data = editorText(same.text)
    }
    await super.setState({ mode: state.mode ?? this.getMode(), source: state.source ?? this.editMode.sourceMode }, result)
    if (same) {
      this.setViewData(editorText(same.text), false)
      this.update()
      return
    }
    this.preview.reset()
    this.attachments?.close()
    this.closeComparison()
    const previous = this.draft
    previous?.views.delete(this)
    if (previous && !previous.views.size && !previous.unsaved)
      this.plugin.drafts.delete(this.key)
    this.edited = false
    this.siteId = siteId
    this.remoteId = id
    this.key = `${siteId}/${id}`
    this.unsaved = undefined
    this.draft = null
    this.setViewData('', true)
    const key = this.key
    this.message = '正在读取…'
    this.update()
    try {
      const client = await this.plugin.connection()
      if (this.key !== key)
        return
      if (client.siteId !== siteId)
        throw new Error('当前连接的站点与此标签不符。')
      this.request = (route, options) => this.plugin.site.request(siteId, route, options)
      let draft = this.plugin.drafts.get(this.key)
      if (!draft) {
        const file = await this.plugin.site.readFile(siteId, id)
        if (this.key !== key)
          return
        if (file.renderer !== 'markdown')
          throw new Error('当前编辑器仅支持 Markdown。')
        draft = this.plugin.drafts.get(this.key) || new SharedDraft(file)
        this.plugin.drafts.set(this.key, draft)
      }
      draft.views.add(this)
      this.draft = draft
      this.message = ''
      this.setViewData(editorText(draft.text), true)
      this.refreshTitle()
    }
    catch (e) {
      if (this.key === key)
        this.message = message(e)
    }
    this.update()
  }

  async openWeb(editor: boolean) {
    if (!this.draft)
      return
    try {
      const { siteId } = await this.plugin.connection()
      if (!this.draft || siteId !== this.siteId)
        return
      this.plugin.openExternal(articleUrl(this.plugin.config.siteUrl, this.draft.file, editor))
    }
    catch (error) {
      void new Notice(message(error))
    }
  }

  refreshTitle() {
    this.leaf.updateHeader?.()
    const name = this.getDisplayText()
    for (const el of [this.titleEl, this.inlineTitleEl]) {
      if (el && el !== this.editingTitle)
        el.setText(name)
    }
    if (this.titleParentEl) {
      this.titleParentEl.empty()
      if (this.editingTitle !== this.titleEl) {
        for (const part of (this.draft?.file.path || '').split('/').filter(Boolean).slice(0, -1)) {
          this.titleParentEl.createSpan({ cls: 'view-header-breadcrumb', text: part })
          this.titleParentEl.createSpan({ cls: 'view-header-breadcrumb-separator', text: '/' })
        }
      }
      this.titleParentEl.onclick = () => this.editPath(this.titleEl)
    }
  }

  recordEdit(update: ViewUpdate) {
    const draft = this.draft
    if (!draft || this.currentMode !== this.editMode)
      return
    const text = draft.textAfterEdit(update)
    if (text !== draft.text) {
      this.edited = true
      draft.text = text
      draft.syncViews({ content: true, origin: this })
    }
  }

  update() {
    if (!this.saveEl)
      return
    const d = this.draft
    // A tap in the empty editor would start the keyboard and lose input when the read finishes.
    if (Platform.isMobile)
      this.contentEl.inert = !d
    const busy = Boolean(d?.busy)
    if (this.saveEl.hasClass('koala-loading') !== busy) {
      this.saveEl.toggleClass('koala-loading', busy)
      setIcon(this.saveEl, busy ? 'loader-circle' : 'save')
    }
    const unsaved = Boolean(d?.unsaved)
    this.saveEl.toggleClass('koala-unsaved', unsaved)
    if (d && this.unsaved !== unsaved) {
      this.unsaved = unsaved
      this.plugin.markUnsaved(this.siteId, d.file.id, unsaved)
    }
    this.webEl.toggleAttribute('disabled', !d)
    this.webEditEl.toggleAttribute('disabled', !d)
    this.saveEl.toggleAttribute('disabled', !d || busy)
    this.saveEl.setAttribute('aria-busy', String(busy))
    const status = d?.busy
      ? '提交中'
      : d?.pending
        ? '保存待确认'
        : d?.conflict
          ? '版本冲突'
          : d?.dirty
            ? '未保存'
            : '已保存'
    const label = d ? [d.file.private ? '私密' : '公开 · 保存后读者可见', status, this.message].filter(Boolean).join(' · ') : this.message
    this.saveEl.setAttribute('aria-label', ['保存到博客', label].filter(Boolean).join(' · '))
    if (this.app.workspace.getActiveViewOfType(RemoteNote) === this)
      this.plugin.statusEl?.setText(label || '')
  }

  async submit(newPath?: string): Promise<boolean> {
    if (newPath === undefined && this.pathCommit && !(await this.pathCommit))
      return false
    const d = this.draft
    if (!d || d.busy || this.plugin.deleting.has(this.key))
      return false
    if (this.plugin.moving && d.file.path.startsWith(this.plugin.moving)) {
      void new Notice('目录正在移动，完成后可以保存。')
      return false
    }
    this.message = ''
    const siteId = this.siteId
    const key = this.key
    const before = d.file
    try {
      if (d.conflict)
        throw new Error('请先对照远端版本。')
      const result = d.save(this.request, newPath)
      d.syncViews()
      const submitted = await result
      d.syncViews({ content: true, title: before.path !== d.file.path })
      if (submitted) {
        if (newPath !== undefined)
          void new Notice(`路径已保存 · ${d.file.path}`)
        else
          void new Notice(d.dirty ? '已保存到远端，后续编辑仍未保存。' : `已保存到远端 · ${d.file.path}`)
        await this.plugin.updateTreeFile(siteId, before, d.file)
      }
      else if (newPath === undefined) {
        void new Notice('没有需要保存的修改。')
      }
      return true
    }
    catch (e) {
      this.message = message(e)
      void new Notice(message(e))
      if (d.conflict && d.views.has(this))
        void this.compare()
      return false
    }
    finally {
      d.syncViews()
      if (!d.views.size && this.plugin.drafts.get(key) === d) {
        this.plugin.markUnsaved(siteId, d.file.id, d.unsaved)
        if (!d.unsaved)
          this.plugin.drafts.delete(key)
      }
    }
  }

  editPath(el = this.titleEl) {
    if (!this.draft)
      return
    if (!el?.getClientRects().length)
      el = this.inlineTitleEl
    el?.focus()
    if (el && this.editingTitle === el)
      this.selectName(el)
  }

  selectName(el: HTMLElement) {
    const text = el.firstChild
    if (!text || text.nodeType !== 3)
      return
    const range = el.ownerDocument.createRange()
    range.setStart(text, (text.textContent ?? '').lastIndexOf('/') + 1)
    range.setEnd(text, text.textContent?.length ?? 0)
    const selection = el.ownerDocument.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }

  bindPath(el: HTMLElement) {
    el.contentEditable = 'plaintext-only'
    el.setAttribute('aria-label', '编辑博客路径')
    this.registerDomEvent(el, 'focus', (event) => {
      event.stopImmediatePropagation()
      const draft = this.draft
      if (!draft?.canSubmit) {
        el.blur()
        return
      }
      this.editingTitle = el
      this.originalPath = draft.file.path
      if (el === this.titleEl) {
        this.titleParentEl?.empty()
        el.setText(this.originalPath)
      }
      this.selectName(el)
    }, true)
    // Obsidian's built-in title listeners rename a Vault file.
    for (const type of ['input', 'paste'] as const)
      this.registerDomEvent(el, type, event => event.stopImmediatePropagation(), true)
    this.registerDomEvent(el, 'keydown', (event) => {
      event.stopImmediatePropagation()
      if (event.isComposing || !['Escape', 'Enter'].includes(event.key))
        return
      event.preventDefault()
      if (event.key === 'Escape')
        this.editingTitle = null
      this.editor.focus()
    }, true)
    this.registerDomEvent(el, 'blur', (event) => {
      event.stopImmediatePropagation()
      const selection = el.ownerDocument.getSelection()
      if (selection?.anchorNode && el.contains(selection.anchorNode))
        selection?.removeAllRanges()
      const value = el.textContent.trim()
      const original = this.originalPath
      const edited = this.editingTitle === el
      this.editingTitle = null
      this.refreshTitle()
      if (!edited || !this.draft || !original || value === original)
        return
      const path = value.startsWith('/') ? value : original.slice(0, original.lastIndexOf('/') + 1) + value
      if (!value || path.endsWith('/') || /[\r\n]/.test(path)) {
        void new Notice('请输入有效的博客文件路径。')
        return
      }
      if (path !== original)
        this.pathCommit = this.submit(path).finally(() => { this.pathCommit = null })
    }, true)
  }

  onPaneMenu(menu: Menu, source: string) {
    super.onPaneMenu(menu, source)
    for (const [title, icon, action] of [
      ['保存到博客', 'save', () => { void this.submit() }],
      ['对照远端', 'columns-2', () => this.compare()],
      ['插入私密附件', 'paperclip', () => this.attachments.insert()],
      ['查看附件', 'image', () => this.attachments.show()],
    ] as const)
      menu.addItem(item => item.setTitle(title).setIcon(icon).onClick(action))
  }

  closeComparison() {
    for (const leaf of this.app.workspace.getLeavesOfType(COMPARE)) {
      if (leaf.view instanceof ComparisonView && leaf.view.note === this)
        leaf.detach()
    }
  }

  async compare() {
    const d = this.draft
    if (!d || d.busy)
      return
    const workspace = this.app.workspace
    const leaf = workspace.getLeavesOfType(COMPARE)[0] || workspace.getRightLeaf(false)
    if (!leaf)
      return
    let sequence: number | undefined
    try {
      if (leaf.view.getViewType() !== COMPARE)
        await leaf.setViewState({ type: COMPARE })
      const panel = leaf.view
      if (!(panel instanceof ComparisonView))
        return
      sequence = ++panel.sequence
      panel.note = this
      const detail = panel.body
      detail.empty()
      setIcon(detail.createSpan({ cls: 'koala-loading', attr: { 'aria-label': '正在读取远端版本' } }), 'loader-circle')
      await workspace.revealLeaf(leaf)
      const baseline = d.file
      const attempt = d.pending
      const remote = await this.plugin.site.readFile(this.siteId, this.remoteId)
      if (sequence !== panel.sequence || d !== this.draft)
        return
      if (d.busy || baseline !== d.file || attempt !== d.pending) {
        detail.setText('提交状态已变化，请重新对照。')
        return
      }
      detail.empty()
      detail.createEl('h4', { text: `${remote.path} · 远端版本 ${remote.revision}` })
      detail.createEl('pre', { text: remote.content })
      if (attempt) {
        detail.createEl('strong', { text: '提交待确认' })
        detail.createEl('pre', { text: attempt.method === 'PUT' ? attempt.json.content : attempt.json.path })
      }
      detail.createEl('strong', { text: '当前编辑稿' })
      detail.createEl('pre', { text: d.text })
      const reviewed = { text: d.text, file: d.file, pending: d.pending }
      const resolve = (keep: boolean) => {
        if (sequence !== panel.sequence || d !== this.draft || d.busy)
          return
        if (d.text !== reviewed.text || d.file !== reviewed.file || d.pending !== reviewed.pending) {
          void new Notice('编辑稿或提交状态已有变化，请重新核对。')
          return void this.compare()
        }
        void this.plugin.updateTreeFile(this.siteId, d.file, remote)
        d.reconcile(remote, keep)
        leaf.detach()
        d.syncViews({ content: true, title: true })
      }
      button(detail, '保留编辑稿，以所见版本为基准', () => resolve(true))
      button(detail, '采用所见远端版本', () => resolve(false))
    }
    catch (e) {
      if (leaf.view instanceof ComparisonView && leaf.view.note === this && leaf.view.sequence === sequence)
        leaf.view.body.setText(message(e))
      else if (sequence === undefined)
        void new Notice(message(e))
    }
  }

  async onClose() {
    this.closeComparison()
    const d = this.draft
    d?.views.delete(this)
    this.draft = null
    this.preview.clear()
    const key = this.key
    this.key = ''
    await super.onClose()
    if (!d || d.views.size || this.plugin.drafts.get(key) !== d)
      return
    if (!d.unsaved) {
      this.plugin.drafts.delete(key)
      return
    }
    if (this.plugin.unloading)
      return
    const modal = new Modal(this.app)
    modal.setTitle('这篇文章还在内存里')
    modal.contentEl.createEl('p', { text: `${d.file.path} · 退出 Obsidian 会丢失未提交的文字。` })
    button(modal.contentEl, '继续编辑', () => {
      modal.close()
      void this.plugin.openFile(this.siteId, this.remoteId)
    })
    if (d.canSubmit) {
      button(modal.contentEl, '保存到博客', async () => {
        modal.close()
        const leaf = await this.plugin.openFile(this.siteId, this.remoteId)
        if (leaf.view instanceof RemoteNote)
          await leaf.view.submit()
      })
    }
    if (!d.busy) {
      button(modal.contentEl, '放弃编辑稿', () => {
        if (!d.views.size && this.plugin.drafts.get(key) === d) {
          this.plugin.drafts.delete(key)
          this.plugin.markUnsaved(this.siteId, d.file.id, false)
        }
        modal.close()
      })
    }
    modal.open()
  }
}
class ComparisonView extends ItemView {
  body!: HTMLElement
  note: RemoteNote | null = null
  sequence = 0
  getViewType() { return COMPARE }
  getDisplayText() { return '对照远端' }
  getIcon() { return 'columns-2' }

  async onOpen() {
    this.contentEl.addClass('koala-comparison')
    const header = this.contentEl.createDiv({ cls: 'koala-comparison-heading' })
    header.createEl('strong', { text: '对照远端' })
    const close = header.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': '关闭对照' } })
    setIcon(close, 'x')
    close.onclick = () => this.leaf.detach()
    this.body = this.contentEl.createDiv({ text: '在文章的更多选项中选择「对照远端」。' })
  }

  async onClose() {
    ++this.sequence
    this.note = null
  }
}
export { COMPARE, ComparisonView, NOTE, RemoteNote }
