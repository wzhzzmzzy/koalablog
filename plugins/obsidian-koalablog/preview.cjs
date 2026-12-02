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

  // Inline replacements stay in the editor line, which owns its height and indentation.
  class Preview extends WidgetType {
    constructor(html, block = true) {
      super()
      this.html = html
      this.block = block
    }

    eq(other) { return other.html === this.html && other.block === this.block }

    toDOM(cm) {
      const el = cm.dom.ownerDocument.createElement(this.block ? 'div' : 'span')
      el.className = this.block ? 'koala-live-block markdown-rendered' : 'koala-live-inline'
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

  function imagePreview(children) {
    const images = children.filter(child => child.type === 'image')
    const html = images.map((_, index) => md.renderer.rules.image(images, index)).join('')
    return html ? new Preview(html) : null
  }

  function paragraphLines(doc, token) {
    const rows = [[]]
    const open = []
    for (const child of token.children) {
      if (child.type === 'hardbreak' || child.type === 'softbreak') {
        // Each row is a separate DOM fragment. Reopen a link or emphasis on its next line.
        rows.push([...open])
      }
      else {
        rows[rows.length - 1].push(child)
        if (child.nesting === 1)
          open.push(child)
        else if (child.nesting === -1)
          open.pop()
      }
    }
    const source = token.content.split('\n')
    if (rows.length !== source.length || rows.length !== token.map[1] - token.map[0])
      return null
    const parts = []
    for (const [index, children] of rows.entries()) {
      if (children.every(child => child.type === 'text'))
        continue
      const line = doc.line(token.map[0] + index + 1)
      const text = source[index].trim()
      const offset = line.text.lastIndexOf(text)
      if (!text || offset < 0)
        return null
      // Keep the editor's list marker, indentation and newline outside the widget.
      const from = line.from + offset
      parts.push({
        from, to: from + text.length,
        widget: new Preview(md.renderer.renderInline(children, md.options, {}), false),
        images: imagePreview(children),
      })
    }
    return parts
  }

  function blocks(doc) {
    const tokens = md.parse(doc.toString(), {})
    const result = []
    for (let i = 0; i < tokens.length; i++) {
      const first = tokens[i]
      if (!first.map || ['ordered_list_open', 'bullet_list_open', 'list_item_open'].includes(first.type))
        continue
      let end = i + 1
      if (first.nesting === 1) {
        while (end < tokens.length && tokens[end].level > first.level)
          end++
        end++
      }
      const group = tokens.slice(i, end)
      i = end - 1
      const firstLine = doc.line(first.map[0] + 1)
      const to = doc.line(first.map[1]).to
      if (first.type === 'paragraph_open') {
        const lines = paragraphLines(doc, group[1])
        if (lines) {
          for (const line of lines)
            result.push(line)
          continue
        }
        // A code span or link destination can consume a source newline without a break token.
        const inline = group[1]
        const prefix = inline.content.split('\n', 1)[0].trim()
        const offset = firstLine.text.lastIndexOf(prefix)
        result.push({
          from: firstLine.from + Math.max(0, offset), to,
          widget: new Preview(md.renderer.renderInline(inline.children, md.options, {}), false),
          images: imagePreview(inline.children),
        })
      }
      else {
        result.push({
          from: firstLine.from, to,
          widget: new Preview(md.renderer.render(group, md.options, {})),
          images: imagePreview(group.flatMap(token => token.children || [])),
        })
      }
    }
    return result
  }
  function decorations(state, parts) {
    const ranges = []
    const selected = state.selection.ranges.map(r => ({
      from: state.doc.lineAt(r.from).from,
      to: state.doc.lineAt(r.to).to,
    }))
    for (const { from, to, widget, images } of parts) {
      if (from >= to)
        continue
      if (selected.some(r => r.from <= to && r.to >= from)) {
        if (images)
          ranges.push(Decoration.widget({ widget: images, block: true, side: 1 }).range(to))
      }
      else {
        ranges.push(Decoration.replace({ widget, block: widget.block }).range(from, to))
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
  const changes = EditorView.updateListener.of((update) => {
    // Obsidian marks programmatic document loads and view synchronization as "set".
    if (update.docChanged && update.transactions.some(tr => tr.docChanged && !tr.isUserEvent('set')))
      view.recordEdit(update)
  })
  const dynamic = edit.getDynamicExtensions
  edit.getDynamicExtensions = function () {
    if (!this.sourceMode)
      this.livePreviewPlugin = live
    return [dynamic.call(this), changes]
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
