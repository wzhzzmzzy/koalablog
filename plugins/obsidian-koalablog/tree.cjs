const { ItemView, Menu, Modal, Notice, setIcon } = require('obsidian')

const TREE = 'koalablog-tree'
const DROP_TYPE = 'application/x-koalablog-file'
const nameOf = path => path.split('/').filter(Boolean).at(-1)
const directoryOf = path => path.slice(0, path.lastIndexOf('/') + 1)

function form(parent, label, initial, pathFor, apply, cancel, previousPath) {
  const box = parent.createEl('form', { cls: 'koala-path-form' })
  const input = box.createEl('label', { text: label }).createEl('input', { type: 'text' })
  input.value = initial
  input.required = true
  const preview = box.createDiv({ cls: 'setting-item-description' })
  input.oninput = () => {
    const path = pathFor(input.value.trim())
    preview.setText(previousPath ? `${previousPath} → ${path}。改名会改变网址，已有引用保留原文。` : path)
  }
  input.oninput()
  const ok = box.createEl('button', { text: '确认', type: 'submit' })
  const back = box.createEl('button', { text: '取消', type: 'button' })
  back.onclick = cancel
  box.onkeydown = (event) => {
    event.stopPropagation()
    if (event.key === 'Escape' && !event.isComposing && !ok.disabled) {
      event.preventDefault()
      cancel()
    }
    if (event.key === 'Enter' && event.isComposing)
      event.preventDefault()
  }
  box.onsubmit = async (event) => {
    event.preventDefault()
    if (ok.disabled)
      return
    ok.disabled = back.disabled = input.disabled = true
    try {
      await apply(input.value.trim())
      cancel()
    }
    catch (error) {
      preview.setText(error.message)
      ok.disabled = back.disabled = input.disabled = false
      input.focus()
    }
  }
  input.select()
  input.focus()
  return input
}

class FileTree extends ItemView {
  constructor(leaf, plugin) {
    super(leaf)
    this.plugin = plugin
    this.expanded = new Set()
    this.loadId = 0
  }

  getViewType() {
    return TREE
  }

  getDisplayText() {
    return '影子博客'
  }

  getIcon() {
    return 'cloud'
  }

  async onOpen() {
    const tools = this.contentEl.createDiv({ cls: 'nav-header' }).createDiv({ cls: 'nav-buttons-container' })
    const action = (icon, title, run) => {
      const button = tools.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': title, title } })
      setIcon(button, icon)
      button.onclick = run
    }
    action('file-plus', '在根目录新建文章', () => this.edit('create', '/'))
    action('refresh-cw', '刷新目录', () => this.refresh())
    this.dropOn(tools, '/')
    this.list = this.contentEl.createDiv({
      cls: 'nav-files-container',
      attr: { 'role': 'tree', 'aria-label': '博客文件' },
    })
    this.list.onkeydown = event => this.navigate(event)
    await this.refresh()
  }

  async refresh() {
    if (!this.list)
      return
    const load = ++this.loadId
    this.dragged = null
    this.list.setText('正在连接…')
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

  async page(container, prefix, load, cursor = '') {
    const status = container.createDiv({ attr: { role: 'status' } })
    status.setText('正在读取…')
    const next = (text, cursorToLoad) => {
      status.empty()
      status.createEl('button', { text }).onclick = () => {
        status.remove()
        void this.page(container, prefix, load, cursorToLoad)
      }
    }
    try {
      const params = new URLSearchParams({ prefix })
      if (cursor)
        params.set('cursor', cursor)
      const { status: http, data } = await this.plugin.requestFor(this.siteId, `/api/v1/admin/files?${params}`)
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
  }

  row(parent, entry, load) {
    const directory = entry.kind === 'directory'
    const item = parent.createDiv({ cls: directory ? 'nav-folder' : 'nav-file' })
    const row = item.createDiv({
      cls: directory ? 'nav-folder-title tree-item-self' : 'nav-file-title tree-item-self',
      attr: {
        role: 'treeitem',
        tabindex: this.list.querySelector('[role=treeitem]') ? '-1' : '0',
        title: entry.path,
      },
    })
    row.dataset.path = entry.path
    const icon = row.createSpan({ cls: 'tree-item-icon' })
    setIcon(icon, directory ? 'chevron-right' : entry.private ? 'lock-keyhole' : 'file')
    row.createSpan({ cls: 'tree-item-inner', text: nameOf(entry.path) })
    row.onfocus = () => {
      const old = this.list.querySelector('[role=treeitem][tabindex="0"]')
      if (old && old !== row)
        old.tabIndex = -1
      row.tabIndex = 0
    }
    const siteId = this.siteId
    const open = () => this.plugin.openFile(siteId, entry.id).catch(error => void new Notice(error.message))
    let toggle
    if (directory) {
      const group = item.createDiv({ cls: 'nav-folder-children', attr: { role: 'group' } })
      group.hidden = true
      row.setAttribute('aria-expanded', 'false')
      let loaded = false
      toggle = () => {
        group.hidden = !group.hidden
        row.setAttribute('aria-expanded', String(!group.hidden))
        setIcon(icon, group.hidden ? 'chevron-right' : 'chevron-down')
        if (group.hidden) {
          this.expanded.delete(entry.path)
        }
        else {
          this.expanded.add(entry.path)
          if (!loaded) {
            loaded = true
            void this.page(group, entry.path, load)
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
      if (load !== this.loadId)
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
        add('在此新建文章', 'file-plus', () => this.edit('create', entry.path))
      }
      else {
        add('打开', 'file', open)
        add('重命名', 'pencil', () => this.edit('rename', entry, row))
        add('移动到…', 'folder-input', () => this.edit('move', entry))
        add('编辑完整路径', 'pencil-line', () => this.edit('path', entry))
      }
      menu.showAtMouseEvent(event)
    }
    row.onkeydown = (event) => {
      if (event.key !== 'F2' || directory || event.isComposing)
        return
      event.preventDefault()
      event.stopPropagation()
      this.edit('rename', entry, row)
    }
  }

  navigate(event) {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey)
      return
    const row = event.target
    if (row.getAttribute('role') !== 'treeitem')
      return
    const rows = [...this.list.querySelectorAll('[role=treeitem]')].filter(el => !el.closest('[hidden]'))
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
          row.nextElementSibling?.querySelector('[role=treeitem]')?.focus()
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
        this.edit('move', entry, undefined, prefix)
    }
  }

  edit(mode, entry, row, targetDirectory) {
    const siteId = this.siteId
    const load = this.loadId
    if (!siteId)
      return void new Notice('请先连接博客。')
    const create = mode === 'create'
    const move = mode === 'move'
    const rename = mode === 'rename'
    const prefix = create ? entry : directoryOf(entry.path)
    const initial = create ? '' : rename ? nameOf(entry.path) : move ? targetDirectory || prefix : entry.path
    const pathFor = value =>
      move ? `${value.replace(/\/+$/, '')}/${nameOf(entry.path)}` : create || rename ? prefix + value : value
    const apply = async (value) => {
      if (this.loadId !== load || this.siteId !== siteId)
        throw new Error('目录已刷新，请再次选择文章。')
      if (!value || (create || rename ? value.includes('/') : !value.startsWith('/')))
        throw new Error(create || rename ? '请输入不含斜线的名称。' : '请输入以 / 开头的路径。')
      const path = pathFor(value)
      if (create)
        await this.plugin.createFile(siteId, path)
      else if (path !== entry.path)
        await this.plugin.renameFile(siteId, entry, path)
    }
    if (rename) {
      if (row.nextElementSibling?.matches('form'))
        return
      row.hidden = true
      form(
        row.parentElement,
        '新文件名',
        initial,
        pathFor,
        apply,
        () => {
          row.nextElementSibling?.remove()
          row.hidden = false
          row.focus()
        },
        entry.path,
      )
      return
    }
    const modal = new Modal(this.app)
    modal.setTitle(create ? '新建私密文章' : move ? '移动到…' : '编辑完整路径')
    modal.open()
    const input = form(
      modal.contentEl,
      create ? '文件名' : move ? '目标目录' : '完整路径',
      initial,
      pathFor,
      apply,
      () => modal.close(),
      create ? null : entry.path,
    )
    if (move) {
      const list = modal.contentEl.createEl('datalist')
      list.id = `koalablog-dirs-${this.leaf.id}`
      input.setAttribute('list', list.id)
      list.createEl('option', { value: '/' })
      for (const el of this.list.querySelectorAll('[aria-expanded]'))
        list.createEl('option', { value: el.dataset.path })
    }
  }
}

module.exports = { TREE, FileTree }
