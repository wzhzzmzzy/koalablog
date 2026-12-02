const { ItemView, MarkdownView, Modal, Notice, Scope, setIcon } = require('obsidian')
const { installAttachments } = require('./attachments.cjs')
const { RemoteDraft } = require('./draft.cjs')

const NOTE = 'koalablog-file'
const COMPARE = 'koalablog-compare'
function button(parent, text, action) {
  const element = parent.createEl('button', { text })
  element.onclick = action
  return element
}

function syncViews(draft, { content = false, title = false } = {}) {
  for (const view of draft.views) {
    if (content && view.getViewData() !== draft.text)
      view.setViewData(draft.text, false)
    if (title)
      view.refreshTitle()
    view.update()
  }
}

// editor-change can arrive after a click or a server acknowledgement.
function capturePendingEdit(draft, previousText = draft?.text) {
  if (!draft)
    return
  for (const view of draft.views) {
    const text = view.getViewData()
    if (text !== previousText && text !== draft.text) {
      view.capture()
      break
    }
  }
}

class RemoteNote extends MarkdownView {
  constructor(leaf, plugin) {
    super(leaf)
    this.plugin = plugin
    this.allowNoFile = true
    this.scope = this.scope || new Scope(this.app.scope)
    this.scope.register(['Mod'], 's', () => {
      if (!this.containerEl.contains(this.containerEl.ownerDocument.activeElement))
        return
      void this.submit()
      return false
    })
    this.registerDomEvent(
      this.contentEl.ownerDocument.defaultView,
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
    // Native link following would address the local Vault.
    for (const name of ['click', 'auxclick']) {
      this.registerDomEvent(
        this.contentEl,
        name,
        (event) => {
          if (
            event.target.closest?.('a, .cm-hmd-internal-link, .cm-url')
            && (event.metaKey || event.ctrlKey || name === 'auxclick')
          ) {
            event.preventDefault()
            event.stopImmediatePropagation()
            void new Notice('请从博客目录打开目标文章。')
          }
        },
        true,
      )
    }
  }

  getViewType() {
    return NOTE
  }

  getDisplayText() {
    return this.draft?.file.path.split('/').pop() || 'Koalablog'
  }

  getState() {
    return { siteId: this.siteId, remoteId: this.remoteId }
  }

  // The host saves on blur and teardown. Only the explicit site command may publish.
  async save() {}
  async onOpen() {
    await super.onOpen()
    this.saveEl = this.addAction('save', '保存到博客', () => this.submit())
    this.attachments = installAttachments(this, message => void new Notice(message))
    for (const el of [this.titleEl, this.inlineTitleEl]) {
      if (el)
        this.bindPath(el)
    }
    this.update()
  }

  async setState(state, result) {
    const siteId = state.siteId ?? this.siteId
    const id = state.remoteId ?? this.remoteId
    if (!siteId || !Number.isSafeInteger(id) || id < 1)
      return
    // Use the native source editor. Live Preview may load a Vault embed before the proxy sees it.
    await super.setState({ mode: 'source', source: true }, result)
    if (siteId === this.siteId && id === this.remoteId && this.draft)
      return
    this.attachments?.close()
    this.closeComparison()
    this.draft?.views.delete(this)
    this.siteId = siteId
    this.remoteId = id
    this.key = `${siteId}/${id}`
    this.draft = null
    this.setViewData('', true)
    this.message = '正在读取…'
    this.update()
    try {
      const client = await this.plugin.connection()
      if (client.siteId !== siteId)
        throw new Error('当前连接的站点与此标签不符。')
      this.request = (route, options) => this.plugin.requestFor(siteId, route, options)
      let draft = this.plugin.drafts.get(this.key)
      if (!draft) {
        const file = await this.plugin.readFile(siteId, id)
        if (this.siteId !== siteId || this.remoteId !== id)
          return
        if (file.renderer !== 'markdown')
          throw new Error('当前编辑器仅支持 Markdown。')
        draft = this.plugin.drafts.get(this.key) || new RemoteDraft(file)
        this.plugin.drafts.set(this.key, draft)
      }
      draft.views.add(this)
      this.draft = draft
      this.message = ''
      this.setViewData(draft.text, true)
      this.refreshTitle()
    }
    catch (e) {
      this.message = e.message
    }
    this.update()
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

  capture() {
    const draft = this.draft
    if (!draft || !this.editor)
      return
    const text = this.getViewData()
    if (draft.text !== text) {
      draft.text = text
      syncViews(draft, { content: true })
    }
    else {
      this.update()
    }
  }

  update() {
    if (!this.saveEl)
      return
    const d = this.draft
    const busy = Boolean(d?.busy)
    if (this.saveEl.hasClass('koala-loading') !== busy) {
      this.saveEl.toggleClass('koala-loading', busy)
      setIcon(this.saveEl, busy ? 'loader-circle' : 'save')
    }
    this.saveEl.disabled = !d || busy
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
    if (this.app.workspace.activeLeaf === this.leaf)
      this.plugin.statusEl.setText(label || '')
  }

  async submit(newPath) {
    if (newPath === undefined && this.pathCommit && !(await this.pathCommit))
      return false
    const d = this.draft
    if (!d || d.busy || this.plugin.deleting.has(this.key))
      return false
    this.capture()
    this.message = ''
    const siteId = this.siteId
    const before = d.file
    const sent = d.text
    try {
      if (d.conflict)
        throw new Error('请先对照远端版本。')
      const result = d.save(this.request, newPath)
      syncViews(d)
      const submitted = await result
      capturePendingEdit(d, sent)
      syncViews(d, { content: true, title: before.path !== d.file.path })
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
      this.message = e.message
      void new Notice(e.message)
      if (d.conflict && d.views.has(this))
        void this.compare()
      return false
    }
    finally {
      syncViews(d)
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

  selectName(el) {
    const text = el.firstChild
    if (!text || text.nodeType !== 3)
      return
    const range = el.ownerDocument.createRange()
    range.setStart(text, text.textContent.lastIndexOf('/') + 1)
    range.setEnd(text, text.length)
    const selection = el.ownerDocument.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
  }

  bindPath(el) {
    el.contentEditable = 'plaintext-only'
    el.setAttribute('aria-label', '编辑博客路径')
    this.registerDomEvent(el, 'focus', (event) => {
      event.stopImmediatePropagation()
      const draft = this.draft
      if (!draft || draft.busy || draft.pending || draft.conflict) {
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
    for (const type of ['input', 'paste'])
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
        selection.removeAllRanges()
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

  onPaneMenu(menu, source) {
    super.onPaneMenu(menu, source)
    for (const [title, icon, action] of [
      ['对照远端', 'columns-2', () => this.compare()],
      ['插入私密附件', 'paperclip', () => this.attachments.insert()],
      ['查看附件', 'image', () => this.attachments.show()],
    ])
      menu.addItem(item => item.setTitle(title).setIcon(icon).onClick(action))
  }

  closeComparison() {
    for (const leaf of this.app.workspace.getLeavesOfType(COMPARE)) {
      if (leaf.view.note === this)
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
    let sequence
    try {
      if (leaf.view.getViewType() !== COMPARE)
        await leaf.setViewState({ type: COMPARE })
      const panel = leaf.view
      sequence = ++panel.sequence
      panel.note = this
      const detail = panel.body
      detail.empty()
      setIcon(detail.createSpan({ cls: 'koala-loading', attr: { 'aria-label': '正在读取远端版本' } }), 'loader-circle')
      await workspace.revealLeaf(leaf)
      const baseline = d.file
      const attempt = d.pending
      const remote = await this.plugin.readFile(this.siteId, this.remoteId)
      if (sequence !== panel.sequence || d !== this.draft)
        return
      if (d.busy || baseline !== d.file || attempt !== d.pending) {
        detail.setText('提交状态已变化，请重新对照。')
        return
      }
      this.capture()
      detail.empty()
      detail.createEl('h4', { text: `${remote.path} · 远端版本 ${remote.revision}` })
      detail.createEl('pre', { text: remote.content })
      if (attempt) {
        detail.createEl('strong', { text: '提交待确认' })
        detail.createEl('pre', { text: attempt.json.content ?? attempt.json.path })
      }
      detail.createEl('strong', { text: '当前编辑稿' })
      detail.createEl('pre', { text: d.text })
      const reviewed = { text: d.text, file: d.file, pending: d.pending }
      const resolve = (keep) => {
        if (sequence !== panel.sequence || d !== this.draft || d.busy)
          return
        this.capture()
        if (d.text !== reviewed.text || d.file !== reviewed.file || d.pending !== reviewed.pending) {
          void new Notice('编辑稿或提交状态已有变化，请重新核对。')
          return this.compare()
        }
        void this.plugin.updateTreeFile(this.siteId, d.file, remote)
        d.file = remote
        d.pending = null
        d.conflict = false
        if (!keep)
          d.text = remote.content
        leaf.detach()
        syncViews(d, { content: true, title: true })
      }
      button(detail, '保留编辑稿，以所见版本为基准', () => resolve(true))
      button(detail, '采用所见远端版本', () => resolve(false))
    }
    catch (e) {
      if (leaf.view.note === this && leaf.view.sequence === sequence)
        leaf.view.body.setText(e.message)
      else if (sequence === undefined)
        void new Notice(e.message)
    }
  }

  async onClose() {
    this.closeComparison()
    this.capture()
    const d = this.draft
    d?.views.delete(this)
    this.draft = null
    await super.onClose()
    if (!d || d.views.size || this.plugin.drafts.get(this.key) !== d)
      return
    if (!d.dirty && !d.pending && !d.conflict && !d.busy) {
      this.plugin.drafts.delete(this.key)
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
    if (!d.pending && !d.busy && !d.conflict) {
      button(modal.contentEl, '保存到博客', async () => {
        modal.close()
        const leaf = await this.plugin.openFile(this.siteId, this.remoteId)
        await leaf.view.submit()
      })
    }
    if (!d.busy) {
      button(modal.contentEl, '放弃编辑稿', () => {
        if (!d.views.size && this.plugin.drafts.get(this.key) === d)
          this.plugin.drafts.delete(this.key)
        modal.close()
      })
    }
    modal.open()
  }
}
class ComparisonView extends ItemView {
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
module.exports = { capturePendingEdit, NOTE, COMPARE, ComparisonView, RemoteNote }
