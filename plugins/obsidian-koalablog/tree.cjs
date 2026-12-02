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

class FileTree extends ItemView {
  constructor(leaf, plugin) {
    super(leaf)
    this.plugin = plugin
    this.expanded = new Set()
    this.loadId = 0
    this.files = new WeakMap()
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
    this.dropOn(tools, '/')
    this.list = this.contentEl.createDiv({
      cls: 'nav-files-container',
      attr: { 'role': 'tree', 'aria-label': '博客文件' },
    })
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

  async refresh() {
    if (!this.list)
      return
    const load = ++this.loadId
    this.dragged = null
    this.list.empty()
    const progress = this.list.createDiv({ cls: 'koala-tree-progress', attr: { 'role': 'status', 'aria-label': '正在连接博客' } })
    spin(progress, true)
    try {
      const { siteId } = await this.plugin.connection()
      if (load !== this.loadId)
        return
      if (this.siteId !== siteId)
        this.expanded.clear()
      this.siteId = siteId
      this.list.empty()
      await this.page(this.list, '/', load)
    }
    catch (error) {
      if (load === this.loadId) {
        this.siteId = null
        this.list.setText(error.message)
      }
    }
  }

  async onClose() {
    ++this.loadId
    this.siteId = null
  }

  async page(container, prefix, load, cursor = '', arrow) {
    const status = container.createDiv({ attr: { role: 'status' } })
    if (arrow) {
      spin(arrow, true)
      arrow.parentElement.setAttribute('aria-busy', 'true')
    }
    else {
      status.setAttribute('aria-label', '正在读取目录')
      spin(status, true)
    }
    const next = (text, cursorToLoad) => {
      status.empty()
      status.removeClass('koala-loading')
      status.removeAttribute('aria-label')
      status.createEl('button', { text }).onclick = () => {
        status.remove()
        void this.page(container, prefix, load, cursorToLoad, arrow)
      }
    }
    try {
      const params = new URLSearchParams({ prefix, order: 'folders-first' })
      if (cursor)
        params.set('cursor', cursor)
      const { status: http, data } = await this.plugin.requestFor(this.siteId, `/api/sync/files?${params}`)
      if (load !== this.loadId)
        return
      if (http !== 200 || !Array.isArray(data?.entries))
        throw new Error(`目录读取失败（${http}）`)
      for (const entry of data.entries) this.row(container, entry, load)
      if (data.nextCursor) {
        container.append(status)
        next('加载更多', data.nextCursor)
      }
      else if (!data.entries.length && !cursor) {
        status.removeClass('koala-loading')
        status.removeAttribute('aria-label')
        status.setText('此目录为空')
      }
      else {
        status.remove()
      }
    }
    catch (error) {
      if (load === this.loadId)
        next(`${error.message} · 重试`, cursor)
    }
    finally {
      if (arrow) {
        spin(arrow, false)
        arrow.parentElement.removeAttribute('aria-busy')
      }
    }
  }

  row(parent, entry, load) {
    const directory = entry.kind === 'directory'
    const item = parent.createDiv({ cls: directory ? 'tree-item nav-folder' : 'tree-item nav-file' })
    if (directory) {
      const firstFile = parent.querySelector(':scope > .nav-file')
      if (firstFile)
        parent.insertBefore(item, firstFile)
    }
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
      row.toggleClass('is-active', entry.id === this.activeFile)
      const type = entry.renderer === 'svelte' ? 'Svelte' : 'Markdown'
      row.title = `${entry.path} · ${type} · ${entry.private ? '私密' : '公开'}`
      row.setAttribute('aria-label', row.title)
      if (entry.renderer === 'svelte') {
        row.removeClass('is-clickable', 'tappable')
        row.setAttribute('aria-disabled', 'true')
        row.title += ' · 请在网页编辑器中打开'
        row.setAttribute('aria-label', row.title)
        setIcon(row.createDiv({ cls: 'tree-item-icon' }), 'braces')
      }
      else {
        this.files.set(row, entry)
      }
    }
    const title = row.createDiv({ cls: directory ? 'tree-item-inner nav-folder-title-content' : 'tree-item-inner nav-file-title-content', text: nameOf(entry.path) })
    if (row.hasAttribute('aria-disabled'))
      return
    row.onfocus = () => {
      const old = this.list.querySelector('[role=treeitem][tabindex="0"]')
      if (old && old !== row)
        old.tabIndex = -1
      row.tabIndex = 0
    }
    const siteId = this.siteId
    const open = destination => this.plugin.openFile(siteId, entry.id, destination).catch(error => void new Notice(error.message))
    let toggle
    if (directory) {
      const group = item.createDiv({ cls: 'tree-item-children nav-folder-children', attr: { role: 'group' } })
      group.hidden = true
      row.setAttribute('aria-expanded', 'false')
      let loaded = false
      toggle = () => {
        group.hidden = !group.hidden
        row.setAttribute('aria-expanded', String(!group.hidden))
        icon.toggleClass('is-collapsed', group.hidden)
        if (group.hidden) {
          this.expanded.delete(entry.path)
        }
        else {
          this.expanded.add(entry.path)
          if (!loaded) {
            loaded = true
            void this.page(group, entry.path, load, '', icon)
          }
        }
      }
      this.dropOn(row, entry.path)
      if (this.expanded.has(entry.path))
        toggle()
    }
    else {
      row.draggable = true
      row.ondragstart = (event) => {
        this.dragged = { siteId, entry, load }
        event.dataTransfer.setData(DROP_TYPE, String(entry.id))
        event.dataTransfer.effectAllowed = 'move'
      }
      row.ondragend = () => {
        this.dragged = null
      }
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
              if (load === this.loadId)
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

  updateRevision(file) {
    const row = this.list?.querySelector(`[data-id="${file.id}"]`)
    const entry = this.files.get(row)
    if (entry?.path === file.path)
      entry.revision = Math.max(entry.revision, file.revision)
  }

  renameInTree(row, entry) {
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
    target.ondragover = (event) => {
      if (!accepts(event))
        return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
    }
    target.ondrop = (event) => {
      if (!accepts(event))
        return
      event.preventDefault()
      event.stopPropagation()
      const { entry } = this.dragged
      this.dragged = null
      if (directoryOf(entry.path) !== prefix)
        void this.plugin.renameFile(this.siteId, entry, prefix + nameOf(entry.path)).catch(error => void new Notice(error.message))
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
