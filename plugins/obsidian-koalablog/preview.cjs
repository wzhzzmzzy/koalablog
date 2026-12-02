const { StateField } = require('@codemirror/state')
const { Decoration, EditorView, WidgetType } = require('@codemirror/view')
const MarkdownIt = require('markdown-it')
const { attachmentRoute, readImage } = require('./attachments.cjs')
const { decoded } = require('./links.cjs')

const md = new MarkdownIt({ html: false, breaks: true, linkify: false })
const escape = md.utils.escapeHtml
// Keep destinations inert until the remote note has chosen the Vault or the blog.
md.renderer.rules.image = (tokens, index) => {
  const token = tokens[index]
  return `<span class="koala-image" data-koala-image="${escape(token.attrGet('src'))}">${escape(token.content || '图片')}</span>`
}
md.renderer.rules.link_open = (tokens, index) => `<a class="internal-link" href="#" data-koala-link="${escape(tokens[index].attrGet('href'))}">`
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
md.renderer.rules.koala_link = (tokens, i) => `<a class="internal-link" href="#" data-koala-wiki data-koala-link="${escape(tokens[i].attrGet('href'))}">${escape(tokens[i].content)}</a>`

function installPreview(view) {
  const win = view.contentEl.ownerDocument.defaultView
  let resources = new Map()
  function clear() {
    for (const resource of resources.values()) {
      resource.controller.abort()
      if (resource.url)
        win.URL.revokeObjectURL(resource.url)
    }
    resources = new Map()
  }
  function imageURL(route) {
    if (!resources.has(route)) {
      const controller = new AbortController()
      const resource = { controller }
      resource.promise = readImage(view.request, route, controller.signal).then(({ data, type }) => {
        controller.signal.throwIfAborted()
        resource.url = win.URL.createObjectURL(new win.Blob([data], { type }))
        return resource.url
      }).catch((error) => {
        if (resources.get(route) === resource)
          resources.delete(route)
        throw error
      })
      resources.set(route, resource)
    }
    return resources.get(route).promise
  }
  function paint(el, html) {
    el.innerHTML = html
    for (const holder of el.querySelectorAll('[data-koala-image]')) {
      const target = holder.dataset.koalaImage
      const label = holder.textContent
      const route = attachmentRoute(target, view.plugin.config.siteUrl)
      const show = (url) => {
        holder.empty()
        holder.createEl('img', { attr: { src: url, alt: label } })
      }
      if (route) {
        const load = () => imageURL(route).then(show).catch((error) => {
          if (error.name === 'AbortError')
            return
          holder.setText(`${label} · ${error.message} `)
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
    constructor(html, block) {
      super()
      this.html = html
      this.block = block
    }

    eq(other) { return this.html === other.html && this.block === other.block }
    ignoreEvent(event) { return Boolean(event.target.closest?.('a, button')) }
    toDOM(cm) {
      const el = cm.dom.ownerDocument.createElement(this.block ? 'div' : 'span')
      el.className = this.block ? 'markdown-rendered koala-resource' : 'koala-resource'
      paint(el, this.html)
      return el
    }
  }

  function remoteWidgets(decorations, doc) {
    const add = []
    const omitted = new Set()
    for (let cursor = decorations.iter(); cursor.value; cursor.next()) {
      const { from, to, value } = cursor
      const widget = value.spec.widget
      if (!widget)
        continue
      let html
      if ('href' in widget || 'url' in widget) {
        // Native widgets retain the source positions even while an active image
        // is displayed alongside its Markdown instead of replacing it.
        const source = doc.sliceString(widget.start, widget.end)
        html = md.renderInline(source)
      }
      else if ('html' in widget || ('lang' in widget && 'code' in widget)) {
        // Keep embedded HTML and third-party code blocks editable as source.
        omitted.add(value)
        continue
      }
      else if ((widget.tableEl !== undefined || widget.clazz === 'cm-callout') && /!\[|<[a-z!/]|`{3,}|~{3,}/i.test(widget.text)) {
        // A native table or callout renders its children separately. Resource
        // markup inside it must obey the same rules as a standalone embed.
        html = md.render(widget.text)
      }
      else {
        continue
      }
      omitted.add(value)
      const spec = { ...value.spec, widget: new ResourcePreview(html, value.spec.block) }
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
  let adapted
  edit.getDynamicExtensions = function () {
    const extensions = dynamic.call(this)
    const live = this.livePreviewPlugin
    if (!this.sourceMode && live && live !== adapted) {
      // The block field is per editor. Keep its native value for keyboard and
      // table editing, but adapt the decorations before CodeMirror mounts them.
      const blocks = Array.isArray(live) && live.find(ext => ext instanceof StateField
        && Array.isArray(ext.provides) && ext.provides.some(p => p.facet === EditorView.decorations))
      if (blocks) {
        blocks.provides = EditorView.decorations.compute([blocks, 'doc'], state =>
          remoteWidgets(state.field(blocks), state.doc))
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
  let source = ''
  let rendered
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
    referenceHref(label) {
      const env = {}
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

module.exports = { installPreview }
