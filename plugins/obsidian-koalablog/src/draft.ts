import type { ViewUpdate } from '@codemirror/view'
import type { Article, FileMetadata, Request } from './protocol'
import { code, readArticle, readMetadata, record } from './protocol'

type Attempt =
  | { method: 'PUT', json: { baseRevision: number, content: string } }
  | { method: 'PATCH', json: { baseRevision: number, path: string } }
type SaveState = { kind: 'idle' | 'conflict' } | { kind: 'sending' | 'unknown', attempt: Attempt }

export function editorText(text: string) {
  return text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text
}

export class RemoteDraft {
  text: string
  private state: SaveState = { kind: 'idle' }

  get canSubmit() { return this.state.kind === 'idle' }
  get busy() { return this.state.kind === 'sending' }
  get conflict() { return this.state.kind === 'conflict' }
  get pending() { return 'attempt' in this.state ? this.state.attempt : null }

  constructor(public file: Article) {
    this.text = file.content
  }

  get dirty() {
    return this.text !== this.file.content
  }

  get unsaved() {
    return this.dirty || this.state.kind !== 'idle'
  }

  textAfterEdit({ startState, state, changes }: Pick<ViewUpdate, 'startState' | 'state' | 'changes'>) {
    const next = state.doc.toString()
    if (next === editorText(this.file.content))
      return this.file.content
    if (!this.text.includes('\r'))
      return next

    // CodeMirror positions count every line break as one character. Keep the
    // original separators outside edited ranges, including in mixed-ending files.
    const breaks = [...this.text.matchAll(/\r\n|[\r\n]/g)]
    const rawOffset = (pos: number) => {
      const line = startState.doc.lineAt(pos)
      const previous = breaks[line.number - 2]
      return (previous ? previous.index + previous[0].length : 0) + pos - line.from
    }
    const chunks: string[] = []
    let cursor = 0
    changes.iterChanges((from, to, _newFrom, _newTo, inserted) => {
      const line = startState.doc.lineAt(from).number
      const separator = (breaks[line - 1] || breaks[line - 2])[0]
      chunks.push(this.text.slice(cursor, rawOffset(from)), inserted.sliceString(0, inserted.length, separator))
      cursor = rawOffset(to)
    })
    chunks.push(this.text.slice(cursor))
    return chunks.join('')
  }

  reconcile(remote: Article, keepText: boolean) {
    this.file = remote
    this.state = { kind: 'idle' }
    if (!keepText)
      this.text = remote.content
  }

  applyMove(file: FileMetadata, previousPath: string) {
    if (this.file.revision >= file.revision)
      return
    if (this.file.revision + 1 === file.revision && this.file.path === previousPath)
      this.file = { ...this.file, ...file }
    else
      this.state = { kind: 'conflict' }
  }

  async save(request: Request, newPath?: string) {
    if (this.busy || this.conflict)
      return false
    if (this.pending)
      throw new Error('请先对照远端，核对此前的保存结果。')
    if (newPath === undefined ? !this.dirty : newPath === this.file.path)
      return false

    const baseRevision = this.file.revision
    const attempt: Attempt = newPath === undefined
      ? { method: 'PUT', json: { baseRevision, content: this.text } }
      : { method: 'PATCH', json: { baseRevision, path: newPath } }
    this.state = { kind: 'sending', attempt }
    try {
      const { status, data } = await request(`/api/sync/files/${this.file.id}`, attempt)
      if (status === 200) {
        const saved = attempt.method === 'PUT'
          ? readArticle(data, this.file.id)
          : { ...this.file, ...readMetadata(data, this.file.id) }
        if (saved.revision <= baseRevision)
          throw new Error('保存回执的文章或版本不符，请先对照远端。')
        if (attempt.method === 'PUT' && this.text === attempt.json.content)
          this.text = saved.content
        this.file = saved
        this.state = { kind: 'idle' }
        return true
      }
      if (status >= 400 && status < 500 && ![408, 429].includes(status)) {
        const reason = record(data).error
        this.state = { kind: reason === 'source_conflict' && status === 409 ? 'conflict' : 'idle' }
        throw new Error(this.conflict ? '远端已有更新，请对照两个版本。' : `提交未执行（${typeof reason === 'string' && reason ? reason : status}）`)
      }
      throw new Error('保存结果待确认，请先对照远端。')
    }
    catch (error) {
      if (this.state.kind === 'sending')
        this.state = code(error) === 'SITE_MISMATCH' ? { kind: 'idle' } : { kind: 'unknown', attempt }
      throw error
    }
  }
}
