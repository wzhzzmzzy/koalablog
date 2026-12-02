const { Buffer } = require('node:buffer')
const { randomUUID } = require('node:crypto')

const privatePrefix = '/api/sync/attachments/'
const imageExtensions = new Map([
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/gif', '.gif'],
  ['image/webp', '.webp'],
  ['image/avif', '.avif'],
  ['image/bmp', '.bmp'],
])

async function uploadAttachment(request, file) {
  const imageExtension = imageExtensions.get(file.type)
  const extension = imageExtension || file.name.match(/\.[a-z0-9]{1,12}$/i)?.[0] || ''
  const key = `obsidian/${randomUUID()}${extension}`
  const route = privatePrefix + key
  const { status, data } = await request(route, {
    method: 'PUT',
    contentType: file.type || 'application/octet-stream',
    body: Buffer.from(await file.arrayBuffer()),
  })
  if (status !== 201 || data?.path !== key || data.size !== file.size)
    throw new Error('未取得附件上传回执，未插入链接。')
  const label = (file.name || '附件').replace(/[\r\n]+/g, ' ').replace(/[\\[\]]/g, '\\$&')
  return `${imageExtension ? '!' : ''}[${label}](${route})`
}

function attachmentRoute(value, siteUrl) {
  try {
    const url = new URL(value, siteUrl)
    if (url.origin !== new URL(siteUrl).origin || url.username || url.password)
      return null
    if (
      ![privatePrefix, '/attachments/', '/api/oss/attachments_'].some(
        prefix => url.pathname.startsWith(prefix) && url.pathname.length > prefix.length,
      )
    ) {
      return null
    }
    return url.pathname + url.search
  }
  catch {
    return null
  }
}

function listAttachments(text, siteUrl) {
  const paths = new Map()
  // Recognize standard Markdown attachment links. Unresolved embeds stay as source text.
  for (const match of text.matchAll(
    /!?\[((?:\\.|[^\]\\\n])*)\]\((?:<([^>\n]+)>|([^\s)]+))(?:\s+["'][^\n]*?["'])?\)/g,
  )) {
    const route = attachmentRoute(match[2] || match[3], siteUrl)
    if (route && !paths.has(route))
      paths.set(route, match[1].replace(/\\([\\[\]])/g, '$1') || route)
  }
  return paths
}

async function readImage(request, route, signal) {
  const { status, data, contentType } = await request(route, { responseType: 'bytes', signal })
  if (status !== 200)
    throw new Error(`无法读取附件，站点返回 HTTP ${status}`)
  const type = (contentType || '').split(';')[0].trim().toLowerCase()
  if (!imageExtensions.has(type))
    throw new Error('此格式暂不支持图片预览。')
  return { data, type }
}

function installAttachments(view, notify) {
  const { Modal } = require('obsidian')
  let openModal
  const fileInput = view.containerEl.createEl('input', { type: 'file' })
  fileInput.hidden = true
  fileInput.multiple = true
  async function upload(files) {
    const draft = view.draft
    const request = view.request
    if (!draft || !request)
      return notify('请先打开博客文章。')
    if (view.getMode() === 'preview')
      return notify('请切到编辑视图插入附件。')
    for (const file of files) {
      try {
        const before = view.getViewData()
        const from = view.editor.getCursor('from')
        const to = view.editor.getCursor('to')
        const markdown = await uploadAttachment(request, file)
        if (view.draft !== draft)
          return notify('附件已上传，原文章已关闭。')
        if (view.getMode() === 'preview')
          await view.leaf.setViewState({ type: view.getViewType(), state: { ...view.getState(), mode: 'source' } })
        if (view.draft !== draft)
          return
        if (view.getViewData() === before)
          view.editor.replaceRange(markdown, from, to)
        else view.editor.replaceRange(markdown, view.editor.getCursor('to'))
        view.capture()
      }
      catch (error) {
        notify(error.message)
        return
      }
    }
    notify('已插入工作区附件，只有站主可以查看。')
  }

  fileInput.onchange = () => {
    const files = Array.from(fileInput.files)
    fileInput.value = ''
    if (files.length)
      void upload(files)
  }
  for (const name of ['paste', 'dragover', 'drop']) {
    view.registerDomEvent(
      view.contentEl,
      name,
      (event) => {
        const transfer = event.clipboardData || event.dataTransfer
        if (!transfer || (name === 'paste' && !Array.from(transfer.types).includes('Files')))
          return
        event.preventDefault()
        event.stopImmediatePropagation()
        if (name === 'dragover')
          return
        const files = Array.from(transfer.files)
        if (files.length)
          void upload(files)
        else notify('请从设备选择附件，或粘贴图片。')
      },
      true,
    )
  }

  function show() {
    if (!view.draft)
      return
    openModal?.close()
    const request = view.request
    const paths = listAttachments(view.getViewData(), view.plugin.config.siteUrl)
    const modal = new Modal(view.app)
    openModal = modal
    const win = view.contentEl.ownerDocument.defaultView
    let pending
    let objectUrl
    function clearPreview() {
      pending?.abort()
      pending = null
      if (objectUrl)
        win.URL.revokeObjectURL(objectUrl)
      objectUrl = null
    }
    modal.onClose = () => {
      clearPreview()
      openModal = null
    }
    modal.setTitle('文章附件')
    const list = modal.contentEl.createDiv()
    modal.contentEl.createEl('p', {
      text: paths.size
        ? '选择附件后通过站点代理读取。其他嵌入保留原文。'
        : '这篇文章没有可查看的本站附件链接。Wiki 嵌入和外站资源保留原文。',
    })
    const preview = modal.contentEl.createDiv()
    for (const [route, label] of paths) {
      const row = list.createEl('button', { text: label })
      row.onclick = async () => {
        clearPreview()
        const controller = new AbortController()
        pending = controller
        preview.setText('正在读取…')
        try {
          const { data, type } = await readImage(request, route, controller.signal)
          if (controller.signal.aborted)
            return
          objectUrl = win.URL.createObjectURL(new win.Blob([data], { type }))
          preview.empty()
          const image = preview.createEl('img', { attr: { alt: label, src: objectUrl } })
          image.style.maxWidth = '100%'
        }
        catch (error) {
          if (!controller.signal.aborted)
            preview.setText(error.message)
        }
      }
    }
    modal.open()
  }
  view.registerEvent(
    view.app.workspace.on('active-leaf-change', (leaf) => {
      if (leaf && leaf !== view.leaf)
        openModal?.close()
    }),
  )
  view.register(() => openModal?.close())
  return { insert: () => fileInput.click(), show, close: () => openModal?.close() }
}

module.exports = { installAttachments, uploadAttachment, listAttachments, attachmentRoute, readImage }
