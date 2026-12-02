const { StateEffect, StateField } = require('@codemirror/state')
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
md.renderer.rules.koala_link = (tokens, i) => `${md.renderer.rules.link_open(tokens, i)}${escape(tokens[i].content)}</a>`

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

  // Each inactive Markdown block is a preview. Selecting it edits the original
  // characters. HTML and external embeds never become automatic network loads.
  class Block extends WidgetType {
    constructor(html) {
      super()
      this.html = html
    }

    eq(other) { return other.html === this.html }

    toDOM(cm) {
      const el = cm.dom.ownerDocument.createElement('div')
      el.className = 'koala-live-block markdown-rendered'
      paint(el, this.html)
      el.onmousedown = (event) => {
        if (event.button !== 0 || event.target.closest('a, button'))
          return
        event.preventDefault()
        let pos = cm.posAtDOM(el)
        const caret = el.ownerDocument.caretRangeFromPoint?.(event.clientX, event.clientY)
        const node = caret?.startContainer
        if (node?.nodeType === 3 && el.contains(node)) {
          const line = cm.state.doc.lineAt(pos)
          const offset = line.text.indexOf(node.textContent)
          if (offset >= 0)
            pos = line.from + offset + caret.startOffset
        }
        cm.dispatch({ selection: { anchor: pos } })
        cm.focus()
      }
      return el
    }
  }

  function blocks(doc) {
    const tokens = md.parse(doc.toString(), {})
    const result = []
    for (let i = 0; i < tokens.length; i++) {
      const first = tokens[i]
      if (!first.map || first.level)
        continue
      let end = i + 1
      if (first.nesting === 1) {
        while (end < tokens.length && tokens[end].level !== 0)
          end++
        end++
      }
      if (first.type !== 'paragraph_open' || tokens[i + 1]?.children?.some(token => token.type !== 'text')) {
        const html = md.renderer.render(tokens.slice(i, end), md.options, {})
        const images = tokens.slice(i, end).flatMap(token => (token.children || []).filter(child => child.type === 'image'))
        const imageHtml = images.map((_, index) => md.renderer.rules.image(images, index)).join('')
        result.push({
          from: doc.line(first.map[0] + 1).from,
          to: doc.line(Math.min(doc.lines, first.map[1])).to,
          widget: new Block(html),
          images: imageHtml ? new Block(imageHtml) : null,
        })
      }
      i = end - 1
    }
    return result
  }
  function decorations(state, parts) {
    const ranges = []
    for (const { from, to, widget, images } of parts) {
      if (from >= to)
        continue
      if (state.selection.ranges.some(r => r.from <= to && r.to >= from)) {
        if (images)
          ranges.push(Decoration.widget({ widget: images, block: true, side: 1 }).range(to))
      }
      else {
        ranges.push(Decoration.replace({ widget, block: true }).range(from, to))
      }
    }
    return Decoration.set(ranges, true)
  }
  const reparse = StateEffect.define()
  const field = StateField.define({
    create(state) {
      const parts = blocks(state.doc)
      return { parts, decorations: decorations(state, parts) }
    },
    update(old, tr) {
      let parts = old.parts
      if (tr.effects.some(effect => effect.is(reparse))) {
        parts = blocks(tr.newDoc)
      }
      else if (tr.docChanged) {
        // Keep typing on the native editor path. Rebuild the changed Markdown
        // after the user pauses, while untouched preview blocks stay visible.
        parts = parts.filter(p => !tr.changes.touchesRange(p.from, p.to))
          .map(p => ({ ...p, from: tr.changes.mapPos(p.from, 1), to: tr.changes.mapPos(p.to, -1) }))
      }
      else if (!tr.selection) {
        return old
      }
      return { parts, decorations: decorations(tr.state, parts) }
    },
    provide: f => EditorView.decorations.from(f, value => value.decorations),
  })
  let timer
  const live = [field, EditorView.updateListener.of((update) => {
    if (!update.docChanged)
      return
    win.clearTimeout(timer)
    timer = win.setTimeout(() => {
      if (update.view.state.field(field, false))
        update.view.dispatch({ effects: reparse.of(null) })
    }, 150)
  })]
  view.register(() => win.clearTimeout(timer))
  const edit = view.editMode
  const dynamic = edit.getDynamicExtensions
  edit.getDynamicExtensions = function () {
    if (!this.sourceMode)
      this.livePreviewPlugin = live
    return dynamic.call(this)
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
    reset() {
      clear()
      mode.clear()
    },
    clear,
  }
}

module.exports = { installPreview }
