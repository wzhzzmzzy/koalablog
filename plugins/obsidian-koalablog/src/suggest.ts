import type { Editor, EditorPosition, EditorSuggestContext } from 'obsidian'
import type Koalablog from './main'
import { EditorSuggest, prepareFuzzySearch } from 'obsidian'
import { acceptSelected } from './host'
import { RemoteNote } from './note'
import { actionResult } from './protocol'

type Suggestion = { path: string, score: number } | { message: string }
class BlogLinkSuggest extends EditorSuggest<Suggestion> {
  index: { siteId: string, expires: number, promise: Promise<string[]> } | null = null
  constructor(readonly plugin: Koalablog) {
    super(plugin.app)
    this.limit = 50
    this.scope.register([], 'Tab', (event) => {
      if (!event.isComposing && acceptSelected(this, event))
        return false
    })
  }

  onTrigger(cursor: EditorPosition, editor: Editor) {
    const line = editor.getLine(cursor.line).slice(0, cursor.ch)
    const start = line.lastIndexOf('[[')
    if (start < 0 || line.includes(']', start))
      return null
    const view = this.app.workspace.activeEditor
    if (!(view instanceof RemoteNote) || view.plugin !== this.plugin || view.editor !== editor || !view.draft)
      return null
    return { start: { line: cursor.line, ch: start + 2 }, end: cursor, query: line.slice(start + 2) }
  }

  invalidate() {
    this.index = null
  }

  async getSuggestions(context: EditorSuggestContext) {
    const view = this.app.workspace.activeEditor
    const siteId = view instanceof RemoteNote ? view.siteId : undefined
    if (!(view instanceof RemoteNote) || !siteId || view.editor !== context.editor || context.query.includes('|'))
      return []
    try {
      if (this.index?.siteId !== siteId || Date.now() >= this.index.expires) {
        const promise = this.plugin.site.request(siteId, '/_actions/db.markdown.paths', { method: 'POST', json: {} })
          .then(({ status, data }) => {
            if (status !== 200)
              throw new Error(`读取博客路径失败（HTTP ${status}）。`)
            const paths = actionResult(data)
            if (!Array.isArray(paths) || !paths.every(p => typeof p === 'string'))
              throw new Error('站点返回的文章路径列表无效。')
            return paths
          })
        this.index = { siteId, promise, expires: Date.now() + 30000 }
        promise.catch(() => {
          if (this.index?.promise === promise)
            this.invalidate()
        })
      }
      const paths = await this.index.promise
      if (this.context !== context || this.app.workspace.activeEditor !== view || view.siteId !== siteId)
        return []
      const query = context.query.trim()
      const match = query ? prepareFuzzySearch(query) : null
      const items = []
      for (const path of paths) {
        if (path.includes(']') || path.includes('[[') || path.includes('|'))
          continue
        const result = match?.(path)
        if (!match || result)
          items.push({ path, score: result?.score || 0 })
      }
      items.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
      return items.slice(0, this.limit)
    }
    catch {
      return this.context === context ? [{ message: '未能读取博客文章列表' }] : []
    }
  }

  renderSuggestion(item: Suggestion, el: HTMLElement) { el.setText('path' in item ? item.path : item.message) }

  selectSuggestion(item: Suggestion) {
    const context = this.context
    this.close()
    if (!context || !('path' in item))
      return
    const { editor, start, end } = context
    const tail = editor.getLine(end.line).slice(end.ch)
    // Retain an existing heading/alias and consume the auto-paired closing brackets.
    const remaining = /^[^[\]]*\]\]/.exec(tail)?.[0] || ''
    const suffix = remaining.slice(0, -2).match(/[#|].*$/)?.[0] || ''
    const text = `${item.path}${suffix}]]`
    editor.transaction({
      changes: [{ from: start, to: { line: end.line, ch: end.ch + remaining.length }, text }],
      selection: { from: { line: start.line, ch: start.ch + text.length } },
    }, 'input.autocomplete')
    editor.focus()
  }
}

export { BlogLinkSuggest }
