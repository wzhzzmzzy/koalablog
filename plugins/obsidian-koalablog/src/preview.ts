import type { Extension, Text } from '@codemirror/state'
import type { DecorationSet } from '@codemirror/view'
import type { RemoteNote } from './note'
import { Decoration, EditorView, WidgetType } from '@codemirror/view'
import MarkdownIt from 'markdown-it'
import { sanitizeHTMLToDom } from 'obsidian'
import { attachmentRoute, readImage } from './attachment-data'
import { adaptBlocks } from './host'
import { message, record } from './protocol'
import { decoded } from './urls'

const md = new MarkdownIt({ html: false, breaks: true, linkify: false })
const escape = md.utils.escapeHtml
// Keep destinations inert until the remote note has chosen the Vault or the blog.
md.renderer.rules.image = (tokens, index) => {
  const token = tokens[index]
  return `<span class="koala-image" data-koala-image="${escape(token.attrGet('src') ?? '')}">${escape(token.content || '图片')}</span>`
}
md.renderer.rules.link_open = (tokens, index) => `<a class="internal-link" href="#" data-koala-link="${escape(tokens[index].attrGet('href') ?? '')}">`
md.inline.ruler.before('link', 'koala-wiki', (state, silent) => {
  if (state.src[state.pos] !== '[' && state.src[state.pos] !== '!')
    return false
  const input = state.src.slice(state.pos, state.posMax)
  const match = /^(!?)\[\[([^\]\n]+)\]\]/.exec(input)
  if (!match)
    return false
  if (!silent) {
    const [target, label] = match[2].split('|')
    const token = state.push(match[1] ? 'image' : 'koala_link', '', 0)
    token.content = label || target
    token.attrSet(match[1] ? 'src' : 'href', target)
  }
  state.pos += match[0].length
  return true
})
md.renderer.rules.koala_link = (tokens, i) => `<a class="internal-link" href="#" data-koala-wiki data-koala-link="${escape(tokens[i].attrGet('href') ?? '')}">${escape(tokens[i].content)}</a>`

function installPreview(view: RemoteNote) {
  const win = view.contentEl.win as typeof window
  interface ImageResource { controller: AbortController, promise: Promise<string> }
  const resources = new Map<string, ImageResource>()
  function clear() {
    for (const resource of resources.values()) {
      resource.controller.abort()
    }
    resources.clear()
  }
  function imageURL(route: string) {
    const cached = resources.get(route)
    if (cached)
      return cached.promise

    const controller = new AbortController()
    const promise = readImage(view.request, route, controller.signal).then(({ data, type }) => {
      controller.signal.throwIfAborted()
      const url = win.URL.createObjectURL(new win.Blob([data], { type }))
      controller.signal.addEventListener('abort', () => win.URL.revokeObjectURL(url), { once: true })
      return url
    }).catch((error) => {
      if (resources.get(route)?.controller === controller)
        resources.delete(route)
      throw error
    })
    const resource: ImageResource = { controller, promise }
    resources.set(route, resource)
    return promise
  }
  function paint(el: HTMLElement, html: string) {
    el.replaceChildren(sanitizeHTMLToDom(html))
    for (const holder of el.querySelectorAll<HTMLElement>('[data-koala-image]')) {
      const target = holder.dataset.koalaImage!
      const label = holder.textContent
      const route = attachmentRoute(target, view.plugin.config.siteUrl)
      const show = (url: string) => {
        holder.empty()
        holder.createEl('img', { attr: { src: url, alt: label } })
      }
      if (route) {
        const load = () => imageURL(route).then(show).catch((error: unknown) => {
          if (record(error).name === 'AbortError')
            return
          holder.setText(`${label} · ${message(error)} `)
          holder.createEl('button', { text: '重试' }).onclick = load
        })
        void load()
      }
      else if (!/^(?:[a-z][a-z\d+.-]*:|\/)/i.test(target)) {
        const local = view.app.metadataCache.getFirstLinkpathDest(decoded(target), view.path)
        if (local && /^(?:png|jpe?g|gif|webp|avif|bmp)$/i.test(local.extension)) {
          show(view.app.vault.getResourcePath(local))
        }
        else if (local?.extension === 'md') {
          holder.empty()
          holder.createEl('a', { cls: 'internal-link', text: label, attr: { 'href': '#', 'data-koala-link': target } })
        }
      }
    }
  }

  // Obsidian owns Markdown layout. Adapt only widgets that would open a resource or
  // run a renderer on a remote article. Leave the editor's lines and marks intact.
  class ResourcePreview extends WidgetType {
    constructor(readonly html: string, readonly block: boolean) {
      super()
    }

    eq(other: ResourcePreview) { return this.html === other.html && this.block === other.block }
    ignoreEvent(event: Event) { return Boolean((event.target as Element | null)?.closest?.('a, button')) }
    toDOM(cm: EditorView) {
      const el = createEl(this.block ? 'div' : 'span', { cls: this.block ? 'markdown-rendered koala-resource' : 'koala-resource' })
      paint(el, this.html)
      return cm.dom.doc.adoptNode(el)
    }
  }

  function remoteWidgets(decorations: DecorationSet, doc: Text) {
    const add = []
    const omitted = new Set<Decoration>()
    for (let cursor = decorations.iter(); cursor.value; cursor.next()) {
      const { from, to, value } = cursor
      const nativeSpec = record(value.spec)
      const widget = record(nativeSpec.widget)
      let html
      if ('href' in widget || 'url' in widget) {
        // Native widgets retain the source positions even while an active image
        // is displayed alongside its Markdown instead of replacing it.
        if (typeof widget.start !== 'number' || typeof widget.end !== 'number' || widget.start < 0 || widget.end < widget.start || widget.end > doc.length) {
          omitted.add(value)
          continue
        }
        const source = doc.sliceString(widget.start, widget.end)
        html = md.renderInline(source)
      }
      else if ('html' in widget || ('lang' in widget && 'code' in widget)) {
        // Keep embedded HTML and third-party code blocks editable as source.
        omitted.add(value)
        continue
      }
      else if ((widget.tableEl !== undefined || widget.clazz === 'cm-callout') && typeof widget.text === 'string' && /!\[|<[a-z!/]|`{3,}|~{3,}/i.test(widget.text)) {
        // A native table or callout renders its children separately. Resource
        // markup inside it must obey the same rules as a standalone embed.
        html = md.render(widget.text)
      }
      else {
        continue
      }
      omitted.add(value)
      const spec = { ...nativeSpec, widget: new ResourcePreview(html, nativeSpec.block === true) }
      add.push((from === to ? Decoration.widget(spec) : Decoration.replace(spec)).range(from, to))
    }
    return omitted.size ? decorations.update({ filter: (_from, _to, value) => !omitted.has(value), add, sort: true }) : decorations
  }

  const edit = view.editMode
  const changes = EditorView.updateListener.of((update) => {
    // Obsidian marks programmatic document loads and view synchronization as "set".
    if (update.docChanged && update.transactions.some(tr => tr.docChanged && !tr.isUserEvent('set')))
      view.recordEdit(update)
  })
  const dynamic = edit.getDynamicExtensions
  let adapted: Extension[] | undefined
  edit.getDynamicExtensions = function () {
    const extensions = dynamic.call(this)
    const live = this.livePreviewPlugin
    if (!this.sourceMode && live && live !== adapted) {
      // The block field is per editor. Keep its native value for keyboard and
      // table editing, but adapt the decorations before CodeMirror mounts them.
      if (Array.isArray(live) && adaptBlocks(live, remoteWidgets)) {
        adapted = live
      }
      else {
        // An unrecognized host version can still edit remote notes as plain Markdown.
        const index = extensions.indexOf(live)
        if (index >= 0)
          extensions[index] = []
      }
    }
    return [extensions, changes]
  }

  const mode = view.previewMode
  const reading = mode.containerEl.createDiv({ cls: 'koala-reading markdown-rendered' })
  mode.containerEl.addClass('koala-reading-container')
  // Our sanitized reading view scrolls outside Obsidian's preview renderer.
  if (view.app.mobileNavbar) {
    view.registerDomEvent(mode.containerEl, 'scroll', () => {
      view.app.mobileNavbar?.onScroll?.(mode.containerEl, mode.containerEl.scrollTop)
    })
  }
  let source = ''
  let rendered: string | undefined
  function render() {
    if (view.currentMode === mode && view.draft && rendered !== source) {
      paint(reading, md.render(source))
      rendered = source
    }
  }
  const show = mode.show.bind(mode)
  mode.show = () => {
    show()
    render()
  }
  mode.set = (text) => {
    source = text
    render()
  }
  mode.get = () => source
  mode.clear = () => {
    source = ''
    rendered = undefined
    reading.empty()
  }
  return {
    referenceHref(label: string) {
      const env: { references?: Record<string, { href: string }> } = {}
      md.parse(view.getViewData(), env)
      return env.references?.[md.utils.normalizeReference(label)]?.href
    },
    reset() {
      clear()
      mode.clear()
    },
    clear,
  }
}

export { installPreview }
