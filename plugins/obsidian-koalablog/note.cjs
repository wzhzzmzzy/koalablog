const { MarkdownView, Modal, Notice, Scope } = require('obsidian')
const { installAttachments } = require('./attachments.cjs')
const { RemoteDraft } = require('./draft.cjs')

const NOTE = 'koalablog-file'
function button(parent, text, action) {
  const element = parent.createEl('button', { text })
  element.onclick = action
  return element
}

class RemoteNote extends MarkdownView {
  constructor(leaf, plugin) {
    super(leaf)
    this.plugin = plugin
    this.allowNoFile = true
    this.scope = this.scope || new Scope(this.app.scope)
    this.scope.register(['Mod'], 's', () => {
      void this.submit()
      return false
    })
    this.scope.register([], 'F2', () => {
      this.editPath(false)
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
        else this.editPath(false)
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
    const bar = this.containerEl.createDiv({ cls: 'koala-controls' })
    this.contentEl.before(bar)
    this.statusEl = bar.createSpan({ attr: { role: 'status' } })
    button(bar, '保存到博客', () => this.submit())
    button(bar, '重命名', () => this.editPath(false))
    button(bar, '编辑路径', () => this.editPath(true))
    this.closeAttachmentPreview = installAttachments(this, bar, message => void new Notice(message))
    button(bar, '对照远端', () => this.compare())
    this.detail = bar.createDiv({ cls: 'koala-detail' })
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
    this.closeAttachmentPreview?.()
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
    for (const el of [
      this.leaf.tabHeaderEl?.querySelector('.workspace-tab-header-inner-title'),
      this.titleEl || this.containerEl.querySelector('.view-header-title'),
    ]) {
      if (el)
        el.textContent = this.getDisplayText()
    }
  }

  capture() {
    if (this.draft && this.editor)
      this.draft.text = this.getViewData()
    this.update()
  }

  update() {
    if (!this.statusEl)
      return
    const d = this.draft
    const status = d?.busy
      ? '提交中'
      : d?.pending
        ? '保存待确认'
        : d?.conflict
          ? '版本冲突'
          : d?.dirty
            ? '未保存'
            : '已保存'
    this.statusEl.setText(
      d
        ? [d.file.path, d.file.private ? '私密' : '公开 · 保存后读者可见', status, this.message]
            .filter(Boolean)
            .join(' · ')
        : this.message || '正在读取…',
    )
  }

  async run(operation) {
    const d = this.draft
    if (!d || d.busy)
      return false
    this.capture()
    this.message = ''
    const key = this.key
    const revision = d.file.revision
    const sent = d.text
    try {
      const result = operation(d)
      this.update()
      await result
      const live = this.plugin.findNote(key)?.view
      if (live?.draft === d) {
        const text = live.getViewData()
        if (text === sent && text !== d.text)
          live.setViewData(d.text, false)
        else d.text = text
        live.refreshTitle()
      }
      if (d.file.revision !== revision)
        await this.plugin.refreshTree()
      return true
    }
    catch (e) {
      this.message = e.message
      void new Notice(e.message)
      return false
    }
    finally {
      this.plugin.findNote(key)?.view.update()
    }
  }

  submit(newPath) {
    return this.run((d) => {
      if (d.conflict)
        throw new Error('请先对照远端版本。')
      return d.save(this.request, newPath)
    })
  }

  editPath(full) {
    if (!this.draft || this.draft.busy || this.draft.pending || this.draft.conflict)
      return
    const path = this.draft.file.path
    this.detail.empty()
    const label = this.detail.createEl('label', { text: full ? '完整路径' : '新文件名' })
    const input = label.createEl('input', { type: 'text' })
    input.value = full ? path : path.split('/').pop()
    this.detail.createEl('small', { text: '改名会改变网址，其他文章中的链接保留原文。' })
    const confirm = async () => {
      const name = input.value.trim()
      if (!name || (!full && name.includes('/')) || (full && !name.startsWith('/')))
        return void new Notice('请输入有效路径。')
      const saved = await this.submit(full ? name : path.slice(0, path.lastIndexOf('/') + 1) + name)
      if (saved)
        this.detail.empty()
    }
    button(this.detail, '确认', confirm)
    button(this.detail, '取消', () => this.detail.empty())
    input.onkeydown = (e) => {
      if (e.isComposing)
        return
      if (e.key === 'Enter')
        confirm()
      if (e.key === 'Escape')
        this.detail.empty()
    }
    input.select()
    input.focus()
  }

  async compare() {
    const d = this.draft
    if (!d || d.busy)
      return
    try {
      const baseline = d.file
      const attempt = d.pending
      const remote = await this.plugin.readFile(this.siteId, this.remoteId)
      if (d !== this.draft || d.busy || baseline !== d.file || attempt !== d.pending)
        return
      this.capture()
      this.detail.empty()
      this.detail.createEl('strong', { text: `远端版本 ${remote.revision}` })
      this.detail.createEl('pre', { text: remote.content })
      if (attempt) {
        this.detail.createEl('strong', { text: '提交待确认' })
        this.detail.createEl('pre', { text: attempt.json.content ?? attempt.json.path })
      }
      this.detail.createEl('strong', { text: '当前编辑稿' })
      this.detail.createEl('pre', { text: d.text })
      const reviewed = { text: d.text, file: d.file, pending: d.pending }
      const resolve = (keep) => {
        if (d !== this.draft || d.busy)
          return
        this.capture()
        if (d.text !== reviewed.text || d.file !== reviewed.file || d.pending !== reviewed.pending) {
          void new Notice('编辑稿或提交状态已有变化，请重新核对。')
          return this.compare()
        }
        d.file = remote
        d.pending = null
        d.conflict = false
        if (!keep) {
          d.text = remote.content
          this.setViewData(d.text, true)
        }
        this.detail.empty()
        this.refreshTitle()
        this.update()
      }
      button(this.detail, '保留编辑稿，以所见版本为基准', () => resolve(true))
      button(this.detail, '采用所见远端版本', () => resolve(false))
    }
    catch (e) {
      void new Notice(e.message)
    }
  }

  async onClose() {
    this.capture()
    const d = this.draft
    this.draft = null
    await super.onClose()
    if (!d)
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
        if (this.plugin.drafts.get(this.key) === d)
          this.plugin.drafts.delete(this.key)
        modal.close()
      })
    }
    modal.open()
  }
}
module.exports = { NOTE, RemoteNote, button }
