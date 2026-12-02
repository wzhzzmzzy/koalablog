const { Buffer } = require('node:buffer')
const { ItemView, Menu, Modal, Notice, setIcon } = require('obsidian')

const { creationCandidates, readTemplates, selectTemplateByPrefix, TemplatePicker } = require('./templates.cjs')

const TREE = 'koalablog-tree'
const DROP_TYPE = 'application/x-koalablog-file'
const nameOf = path => path.split('/').filter(Boolean).at(-1)
const directoryOf = path => path.slice(0, path.lastIndexOf('/') + 1)

function spin(icon, loading) {
  icon.toggleClass('koala-loading', loading)
  setIcon(icon, loading ? 'loader-circle' : 'right-triangle')
}

// SQLite orders directories first, then paths by UTF-8 bytes.
function comparePaths(a, b) {
  return Number(b.endsWith('/')) - Number(a.endsWith('/')) || Buffer.compare(Buffer.from(a), Buffer.from(b))
}

class FileTree extends ItemView {
  constructor(leaf, plugin) {
    super(leaf)
    this.plugin = plugin
    this.expanded = new Set()
    this.loadId = 0
    this.files = new WeakMap()
    this.branches = new Map()
  }

  getViewType() {
    return TREE
  }

  getDisplayText() {
    return 'koalablog'
  }

  getIcon() {
    return 'cloud'
  }

  async onOpen() {
    this.contentEl.addClass('koala-tree')
    const tools = this.contentEl.createDiv({ cls: 'nav-header' }).createDiv({ cls: 'nav-buttons-container' })
    const action = (icon, title, run) => {
      const button = tools.createEl('button', { cls: 'clickable-icon nav-action-button', attr: { 'aria-label': title, title } })
      setIcon(button, icon)
      button.onclick = run
    }
    action('edit', '新建文章', () => this.create('/'))
    action('layout-template', '从模板新建', () => this.chooseTemplate())
    action('refresh-cw', '刷新目录', () => this.refresh())
    this.dropOn(tools, () => '/')
    this.progress = this.contentEl.createDiv({
      cls: 'koala-tree-progress',
      attr: { 'role': 'progressbar', 'aria-label': '正在刷新博客目录', 'hidden': '' },
    })
    this.list = this.contentEl.createDiv({
      cls: 'nav-files-container',
      attr: { 'role': 'tree', 'aria-label': '博客文件' },
    })
    this.dropOn(this.list, () => '/')
    this.registerEvent(this.app.workspace.on('active-leaf-change', (leaf) => {
      if (leaf?.getRoot() === this.app.workspace.rootSplit)
        this.activeFile = leaf.view.plugin === this.plugin ? leaf.view.remoteId : null
      for (const row of this.list.querySelectorAll('[data-id]'))
        row.toggleClass('is-active', Number(row.dataset.id) === this.activeFile)
    }))
    this.registerDomEvent(this.list.ownerDocument.defaultView, 'keydown', (event) => {
      const row = event.target
      const entry = this.files.get(row)
      if (event.key !== 'F2' || event.isComposing || !entry || !this.list.contains(row))
        return
      event.preventDefault()
      event.stopImmediatePropagation()
      this.renameInTree(row, entry)
    }, true)
    this.list.onkeydown = event => this.navigate(event)
    await this.refresh()
  }

  branch(prefix, container, arrow) {
    const footer = container.createDiv({ attr: { role: 'status' } })
    const branch = { prefix, container, arrow, footer, items: new Map(), pages: 0, cursor: '', version: 0 }
    this.branches.set(prefix, branch)
    return branch
  }

  async refresh() {
    if (!this.list)
      return
    this.plugin.linkSuggest.invalidate()
    const refresh = this.refreshToken = Symbol('tree refresh')
    this.progress.hidden = false
    this.list.setAttribute('aria-busy', 'true')
    try {
      const { siteId } = await this.plugin.connection()
      if (refresh !== this.refreshToken)
        return
      if (this.siteId !== siteId) {
        ++this.loadId
        this.siteId = siteId
        this.dragged = null
        this.expanded.clear()
        this.branches.clear()
        this.list.empty()
        this.branch('/', this.list)
      }
      // Keep every loaded page in place until its replacement is ready.
      const branches = [...this.branches.values()].filter(b => b.prefix === '/' || b.pages || b.reading)
      for (const branch of branches) {
        if (refresh !== this.refreshToken)
          return
        if (this.branches.get(branch.prefix) === branch)
          await this.read(branch)
      }
    }
    catch (error) {
      if (refresh === this.refreshToken)
        void new Notice(error.message)
    }
    finally {
      if (refresh === this.refreshToken) {
        this.progress.hidden = true
        this.list.removeAttribute('aria-busy')
      }
    }
  }

  async onClose() {
    ++this.loadId
    this.refreshToken = null
    this.branches.clear()
    this.siteId = null
  }

  async read(branch, more = false) {
    const token = branch.reading = Symbol('directory request')
    const current = () => branch.reading === token && this.branches.get(branch.prefix) === branch
    const count = more ? 1 : Math.max(1, branch.pages)
    if (branch.arrow && !branch.pages)
      spin(branch.arrow, true)
    try {
      // A write can finish while a listing is travelling back from the server.
      // Re-read only this directory if that snapshot predates a local change.
      while (current()) {
        const version = branch.version
        const entries = []
        let pages = 0
        let cursor = more ? branch.cursor : ''
        do {
          const params = new URLSearchParams({ prefix: branch.prefix, order: 'folders-first' })
          if (cursor)
            params.set('cursor', cursor)
          const { status, data } = await this.plugin.requestFor(this.siteId, `/api/sync/files?${params}`)
          if (!current())
            return
          if (status !== 200 || !Array.isArray(data?.entries))
            throw new Error(`目录读取失败（${status}）`)
          entries.push(...data.entries)
          cursor = data.nextCursor || ''
          pages++
        } while (cursor && pages < count && version === branch.version)
        if (version !== branch.version)
          continue
        if (!more) {
          const paths = new Set(entries.map(entry => entry.path))
          for (const path of branch.items.keys()) {
            if (!paths.has(path))
              this.remove(branch, path)
          }
        }
        for (const entry of entries)
          this.put(branch, entry)
        branch.cursor = cursor
        branch.pages = more ? branch.pages + pages : pages
        branch.error = null
        this.footer(branch)
        this.ensureTabStop()
        break
      }
    }
    catch (error) {
      if (current()) {
        branch.error = { message: error.message, more }
        this.footer(branch)
      }
    }
    finally {
      if (current()) {
        branch.reading = null
        if (branch.arrow)
          spin(branch.arrow, false)
      }
    }
  }

  footer(branch) {
    const { footer, error } = branch
    if (error || branch.cursor) {
      const label = error ? `${error.message} · 重试` : '加载更多'
      let button = footer.firstElementChild
      if (!button) {
        footer.empty()
        button = footer.createEl('button')
        button.onclick = () => {
          button.disabled = true
          void this.read(branch, branch.error?.more ?? true)
        }
      }
      if (button.textContent !== label)
        button.setText(label)
      button.disabled = false
    }
    else {
      const label = branch.pages && !branch.items.size ? '此目录为空' : ''
      if (footer.textContent !== label)
        footer.setText(label)
    }
  }

  ensureTabStop() {
    if (!this.list.querySelector('[tabindex="0"]'))
      this.list.querySelector('[role=treeitem]:not([aria-disabled=true])')?.setAttribute('tabindex', '0')
  }

  remove(branch, path) {
    const record = branch.items.get(path)
    if (!record)
      return
    const child = this.branches.get(path)
    if (child) {
      for (const nested of child.items.keys()) this.remove(child, nested)
      this.branches.delete(path)
      this.expanded.delete(path)
    }
    record.item.remove()
    branch.items.delete(path)
  }

  put(branch, entry) {
    let record = branch.items.get(entry.path)
    if (record && (record.entry.id !== entry.id || record.entry.renderer !== entry.renderer)) {
      this.remove(branch, entry.path)
      record = null
    }
    if (record) {
      if (entry.kind !== 'directory' && entry.revision >= record.entry.revision) {
        if (entry.private !== record.entry.private)
          this.fileTitle(record.item.firstElementChild, entry)
        Object.assign(record.entry, entry)
      }
      return
    }
    const item = this.row(branch.container, entry, this.loadId)
    branch.items.set(entry.path, { item, entry })
    this.position(branch, item, entry.path)
  }

  position(branch, item, path) {
    // Pages normally append in server order. Local changes can land anywhere.
    let next = branch.footer
    for (let prev = next.previousElementSibling; prev; prev = prev.previousElementSibling) {
      if (prev === item)
        continue
      if (comparePaths(prev.firstElementChild.dataset.path, path) <= 0)
        break
      next = prev
    }
    if (item.nextElementSibling !== next) {
      if (branch.container.moveBefore)
        branch.container.moveBefore(item, next)
      else branch.container.insertBefore(item, next)
    }
  }

  fileTitle(row, entry) {
    const svelte = entry.renderer === 'svelte'
    row.title = `${entry.path} · ${svelte ? 'Svelte' : 'Markdown'} · ${entry.private ? '私密' : '公开'}${svelte ? ' · 请在网页编辑器中打开' : ''}`
    row.setAttribute('aria-label', row.title)
  }

  row(parent, entry, load) {
    const directory = entry.kind === 'directory'
    const item = parent.createDiv({ cls: directory ? 'tree-item nav-folder' : 'tree-item nav-file' })
    const row = item.createDiv({
      cls: directory ? 'tree-item-self nav-folder-title is-clickable mod-collapsible' : 'tree-item-self nav-file-title tappable is-clickable',
      attr: {
        role: 'treeitem',
        tabindex: entry.renderer === 'svelte' || this.list.querySelector('[role=treeitem]:not([aria-disabled=true])') ? '-1' : '0',
        title: entry.path,
      },
    })
    row.dataset.path = entry.path
    const icon = directory ? row.createDiv({ cls: 'tree-item-icon collapse-icon is-collapsed' }) : null
    if (directory) {
      setIcon(icon, 'right-triangle')
    }
    else {
      row.dataset.id = String(entry.id)
      const draft = this.plugin.drafts.get(`${this.siteId}/${entry.id}`)
      if (draft?.unsaved) {
        row.addClass('koala-unsaved')
        row.setAttribute('aria-description', '未保存')
      }
      row.toggleClass('is-active', entry.id === this.activeFile)
      this.fileTitle(row, entry)
      if (entry.renderer === 'svelte') {
        row.removeClass('is-clickable', 'tappable')
        row.setAttribute('aria-disabled', 'true')
        setIcon(row.createDiv({ cls: 'tree-item-icon' }), 'braces')
      }
      else {
        this.files.set(row, entry)
      }
    }
    const siteId = this.siteId
    row.draggable = true
    row.ondragstart = (event) => {
      if (row.querySelector('[contenteditable=true], [contenteditable=plaintext-only]'))
        return event.preventDefault()
      this.dragged = { siteId, entry: { ...entry }, load }
      event.dataTransfer.setData(DROP_TYPE, entry.path)
      event.dataTransfer.effectAllowed = 'move'
    }
    row.ondragend = () => {
      this.dragged = null
      for (const el of this.contentEl.querySelectorAll('.koala-drop-target'))
        el.removeClass('koala-drop-target')
    }
    this.dropOn(row, () => directory ? entry.path : directoryOf(entry.path))
    const title = row.createDiv({ cls: directory ? 'tree-item-inner nav-folder-title-content' : 'tree-item-inner nav-file-title-content', text: nameOf(entry.path) })
    if (row.hasAttribute('aria-disabled'))
      return item
    row.onfocus = () => {
      const old = this.list.querySelector('[role=treeitem][tabindex="0"]')
      if (old && old !== row)
        old.tabIndex = -1
      row.tabIndex = 0
    }
    const open = destination => this.plugin.openFile(siteId, entry.id, destination, true).catch(error => void new Notice(error.message))
    let toggle
    if (directory) {
      const group = item.createDiv({ cls: 'tree-item-children nav-folder-children', attr: { role: 'group' } })
      group.hidden = true
      row.setAttribute('aria-expanded', 'false')
      const branch = this.branch(entry.path, group, icon)
      toggle = () => {
        group.hidden = !group.hidden
        row.setAttribute('aria-expanded', String(!group.hidden))
        icon.toggleClass('is-collapsed', group.hidden)
        if (group.hidden) {
          this.expanded.delete(entry.path)
        }
        else {
          this.expanded.add(entry.path)
          if (!branch.pages && !branch.reading)
            void this.read(branch)
        }
      }
      branch.expand = () => {
        if (group.hidden)
          toggle()
      }
      if (this.expanded.has(entry.path))
        toggle()
    }
    row.onclick = () => {
      if (title.isContentEditable || load !== this.loadId)
        return
      row.focus()
      if (directory)
        toggle()
      else void open()
    }
    row.oncontextmenu = (event) => {
      event.preventDefault()
      if (load !== this.loadId)
        return
      row.focus()
      const menu = new Menu()
      const add = (name, icon, fn) =>
        menu.addItem(item =>
          item
            .setTitle(name)
            .setIcon(icon)
            .onClick(() => {
              if (load === this.loadId && this.list.contains(row))
                fn()
            }),
        )
      if (directory) {
        add('在此新建文章', 'edit', () => this.create(entry.path))
      }
      else {
        add('打开', 'file', () => open())
        add('在新标签页中打开', 'file-plus', () => open('tab'))
        add('在新标签组中打开', 'separator-vertical', () => open('split'))
        add('在新窗口中打开', 'external-link', () => open('window'))
        menu.addSeparator()
        add('重命名', 'pencil', () => this.renameInTree(row, entry))
        add('删除', 'trash-2', () => this.confirmTrash(siteId, { ...entry }))
      }
      menu.showAtMouseEvent(event)
    }
    return item
  }

  markUnsaved(id, unsaved) {
    const row = this.list?.querySelector(`[data-id="${id}"]`)
    if (row) {
      row.toggleClass('koala-unsaved', unsaved)
      if (unsaved)
        row.setAttribute('aria-description', '未保存')
      else row.removeAttribute('aria-description')
    }
  }

  confirmTrash(siteId, entry) {
    const modal = new Modal(this.app)
    modal.setTitle('移入博客回收站？')
    modal.contentEl.createEl('p', { text: `${entry.path} 将从博客移除。可以在网页后台的回收站恢复。` })
    const buttons = modal.contentEl.createDiv({ cls: 'modal-button-container' })
    const cancel = buttons.createEl('button', { text: '取消' })
    cancel.onclick = () => modal.close()
    buttons.createEl('button', { cls: 'mod-warning', text: '移入回收站' }).onclick = async () => {
      modal.close()
      try {
        await this.plugin.trashFile(siteId, entry)
      }
      catch (error) {
        void new Notice(error.message)
      }
    }
    modal.open()
    cancel.focus()
  }

  parentBranch(path) {
    let branch = this.branches.get('/')
    for (const part of directoryOf(path).split('/').filter(Boolean)) {
      const prefix = `${branch.prefix}${part}/`
      ++branch.version
      if (!branch.items.has(prefix)) {
        this.put(branch, { kind: 'directory', path: prefix })
        this.footer(branch)
      }
      branch = this.branches.get(prefix)
      if (this.expanded.has(prefix))
        branch.expand()
    }
    return branch
  }

  async prune(prefix) {
    while (prefix !== '/') {
      const branch = this.branches.get(prefix)
      const parent = this.branches.get(directoryOf(prefix.slice(0, -1)))
      if (branch) {
        if (branch.items.size)
          return
        if (!branch.pages || branch.cursor || branch.reading) {
          // A collapsed or partially loaded folder may still contain remote files.
          await this.read(branch)
          if (this.branches.get(prefix) !== branch || !branch.pages || branch.cursor || branch.items.size || branch.error)
            return
        }
        this.remove(parent, prefix)
        ++parent.version
        this.footer(parent)
      }
      prefix = directoryOf(prefix.slice(0, -1))
    }
  }

  async changeFile(before, after) {
    const oldParent = before && this.branches.get(directoryOf(before.path))
    const old = oldParent?.items.get(before.path)
    if (old && old.entry.id === before.id && old.entry.revision > (after?.revision ?? before.revision))
      return
    if (before && before.path === after?.path) {
      if (oldParent) {
        ++oldParent.version
        if (old?.entry.id === before.id)
          this.put(oldParent, this.metadata(after))
      }
      return
    }
    const newParent = after && this.parentBranch(after.path)
    if (oldParent) {
      ++oldParent.version
      if (old?.entry.id === before.id) {
        if (newParent && old.entry.renderer === after.renderer && !newParent.items.has(after.path)) {
          oldParent.items.delete(before.path)
          Object.assign(old.entry, this.metadata(after))
          const row = old.item.firstElementChild
          row.dataset.path = after.path
          row.querySelector('.nav-file-title-content').setText(nameOf(after.path))
          this.fileTitle(row, old.entry)
          newParent.items.set(after.path, old)
          this.position(newParent, old.item, after.path)
        }
        else {
          this.remove(oldParent, before.path)
        }
      }
      this.footer(oldParent)
    }
    if (newParent) {
      ++newParent.version
      this.put(newParent, this.metadata(after))
      this.footer(newParent)
    }
    if (before && oldParent !== newParent)
      await this.prune(directoryOf(before.path))
    this.ensureTabStop()
  }

  async changeDirectory(from, to) {
    const oldParent = this.branches.get(directoryOf(from.slice(0, -1)))
    const expanded = [...this.expanded].filter(prefix => prefix.startsWith(from))
    if (oldParent) {
      ++oldParent.version
      this.remove(oldParent, from)
      this.footer(oldParent)
    }
    for (const prefix of expanded)
      this.expanded.add(to + prefix.slice(from.length))
    const parent = this.parentBranch(to.slice(0, -1))
    ++parent.version
    this.put(parent, { kind: 'directory', path: to })
    this.footer(parent)
    if (oldParent)
      await this.prune(oldParent.prefix)
    this.ensureTabStop()
  }

  metadata({ id, path, renderer, private: isPrivate, revision }) {
    return { kind: 'file', id, path, renderer, private: isPrivate, revision }
  }

  renameInTree(row, file) {
    const entry = { ...file }
    const siteId = this.siteId
    const load = this.loadId
    const title = row.querySelector('.nav-file-title-content')
    title.contentEditable = 'plaintext-only'
    title.focus()
    const range = title.ownerDocument.createRange()
    range.selectNodeContents(title)
    const selection = title.ownerDocument.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    title.onkeydown = (key) => {
      key.stopPropagation()
      if (key.isComposing || !['Enter', 'Escape'].includes(key.key))
        return
      key.preventDefault()
      if (key.key === 'Escape')
        title.setText(nameOf(entry.path))
      row.focus()
    }
    title.onblur = async () => {
      const name = title.textContent.trim()
      title.removeAttribute('contenteditable')
      title.onblur = title.onkeydown = null
      title.setText(nameOf(entry.path))
      if (!name || name === title.textContent || load !== this.loadId || !title.isConnected)
        return
      if (name.includes('/'))
        return void new Notice('文件名中不能包含 /。')
      try {
        await this.plugin.renameFile(siteId, entry, directoryOf(entry.path) + name)
      }
      catch (error) {
        void new Notice(error.message)
      }
    }
  }

  navigate(event) {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey)
      return
    const row = event.target
    if (row.getAttribute('role') !== 'treeitem')
      return
    const rows = [...this.list.querySelectorAll('[role=treeitem]:not([aria-disabled=true])')].filter(el => !el.closest('[hidden]'))
    const index = rows.indexOf(row)
    switch (event.key) {
      case 'ArrowDown':
        rows[index + 1]?.focus()
        break
      case 'ArrowUp':
        rows[index - 1]?.focus()
        break
      case 'ArrowRight':
        if (row.getAttribute('aria-expanded') === 'false')
          row.click()
        else if (row.getAttribute('aria-expanded') === 'true')
          row.nextElementSibling?.querySelector('[role=treeitem]:not([aria-disabled=true])')?.focus()
        break
      case 'ArrowLeft':
        if (row.getAttribute('aria-expanded') === 'true')
          row.click()
        else row.closest('[role=group]')?.previousElementSibling?.focus()
        break
      case 'Home':
        rows[0]?.focus()
        break
      case 'End':
        rows.at(-1)?.focus()
        break
      case 'Enter':
      case ' ':
        row.click()
        break
      default:
        return
    }
    event.preventDefault()
    event.stopPropagation()
  }

  dropOn(target, prefix) {
    const accepts = event =>
      this.dragged?.load === this.loadId
      && this.dragged.siteId === this.siteId
      && Array.from(event.dataTransfer.types).includes(DROP_TYPE)
    const allowed = (entry) => {
      const parent = directoryOf(entry.kind === 'directory' ? entry.path.slice(0, -1) : entry.path)
      return parent !== prefix() && !(entry.kind === 'directory' && prefix().startsWith(entry.path))
    }
    target.ondragover = (event) => {
      if (!accepts(event))
        return
      event.stopPropagation()
      event.preventDefault()
      const valid = allowed(this.dragged.entry)
      event.dataTransfer.dropEffect = valid ? 'move' : 'none'
      target.toggleClass('koala-drop-target', valid)
    }
    target.ondragleave = event => {
      if (!target.contains(event.relatedTarget))
        target.removeClass('koala-drop-target')
    }
    target.ondrop = async (event) => {
      if (!accepts(event))
        return
      event.preventDefault()
      event.stopPropagation()
      target.removeClass('koala-drop-target')
      const { entry } = this.dragged
      this.dragged = null
      if (!allowed(entry))
        return
      const path = prefix() + nameOf(entry.path)
      try {
        if (entry.kind === 'directory')
          await this.plugin.moveDirectory(this.siteId, entry.path, path + '/')
        else await this.plugin.renameFile(this.siteId, entry, path)
      }
      catch (error) {
        void new Notice(error.message)
      }
    }
  }

  async chooseTemplate() {
    const siteId = this.siteId
    if (!siteId)
      return
    try {
      const templates = (await readTemplates(this.plugin, siteId)).filter(template => template.renderer === 'markdown')
      if (this.siteId !== siteId)
        return
      if (!templates.length) {
        void new Notice('博客还没有 Markdown 模板。')
        return
      }
      new TemplatePicker(this.app, templates, (template) => {
        if (this.siteId === siteId)
          void this.create(template.prefix, template)
      }).open()
    }
    catch (error) {
      void new Notice(error.message)
    }
  }

  async create(prefix, selected) {
    const siteId = this.siteId
    if (!siteId || this.creating)
      return
    this.creating = true
    try {
      const template = selected || selectTemplateByPrefix(await readTemplates(this.plugin, siteId), prefix)
      if (template?.renderer === 'svelte')
        throw new Error('这个目录使用 Svelte 模板，请在网页编辑器中新建。')
      const known = new Set(Array.from(this.list.querySelectorAll('[data-id]'), row => row.dataset.path))
      for (const candidate of creationCandidates(prefix, template)) {
        if (known.has(candidate.path) && !this.plugin.creates.has(`${siteId}:${prefix}`))
          continue
        try {
          for (let parent = directoryOf(candidate.path); parent !== '/'; parent = directoryOf(parent.slice(0, -1)))
            this.expanded.add(parent)
          const leaf = await this.plugin.createFile(siteId, prefix, candidate)
          leaf.view.editPath(leaf.view.inlineTitleEl?.getClientRects().length ? leaf.view.inlineTitleEl : leaf.view.titleEl)
          return
        }
        catch (error) {
          if (error.code !== 'PATH_CONFLICT')
            throw error
        }
      }
      throw new Error('生成的路径已被占用。可在博客模板的名称中使用 {{uniqueSuffix}} 自动编号。')
    }
    catch (error) {
      void new Notice(error.message)
    }
    finally {
      this.creating = false
    }
  }
}

module.exports = { TREE, FileTree }
