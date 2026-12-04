import type { RemoteNote } from './note'
import { Modal } from 'obsidian'
import { listAttachments, readImage, uploadAttachment } from './attachment-data'
import { message } from './protocol'

function installAttachments(view: RemoteNote, notify: (text: string) => void) {
  let openModal: import('obsidian').Modal | null = null
  const fileInput = view.containerEl.createEl('input', { type: 'file' })
  fileInput.hidden = true
  fileInput.multiple = true
  async function upload(files: File[]) {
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
      }
      catch (error) {
        notify(message(error))
        return
      }
    }
    notify('已插入工作区附件，只有站主可以查看。')
  }

  fileInput.onchange = () => {
    const files = Array.from(fileInput.files ?? [])
    fileInput.value = ''
    if (files.length)
      void upload(files)
  }
  for (const name of ['paste', 'dragover', 'drop'] as const) {
    view.registerDomEvent(
      view.contentEl,
      name,
      (event) => {
        const transfer = 'clipboardData' in event ? event.clipboardData : event.dataTransfer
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
    const win = view.contentEl.win as Window & typeof globalThis
    let pending: AbortController | null = null
    let objectUrl: string | null = null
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
        ? '选择附件后通过博客连接读取。其他嵌入保留原文。'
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
            preview.setText(message(error))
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

export { installAttachments }
