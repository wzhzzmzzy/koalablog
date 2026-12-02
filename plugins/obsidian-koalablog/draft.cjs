function editorText(text) {
  return text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text
}

class RemoteDraft {
  constructor(file) {
    this.views = new Set()
    this.file = file
    this.text = file.content
    this.pending = null
    this.conflict = false
    this.busy = false
  }

  get dirty() {
    return this.text !== this.file.content
  }

  get unsaved() {
    return this.dirty || Boolean(this.pending) || this.conflict
  }

  textAfterEdit({ startState, state, changes }) {
    const next = state.doc.toString()
    if (next === editorText(this.file.content))
      return this.file.content
    if (!this.text.includes('\r'))
      return next

    // CodeMirror positions count every line break as one character. Keep the
    // original separators outside edited ranges, including in mixed-ending files.
    const breaks = [...this.text.matchAll(/\r\n|[\r\n]/g)]
    const rawOffset = (pos) => {
      const line = startState.doc.lineAt(pos)
      const previous = breaks[line.number - 2]
      return (previous ? previous.index + previous[0].length : 0) + pos - line.from
    }
    const chunks = []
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

  async save(request, newPath) {
    if (this.busy || this.conflict)
      return false
    if (this.pending)
      throw new Error('请先对照远端，核对此前的保存结果。')
    const moving = newPath !== undefined
    if (moving ? newPath === this.file.path : !this.dirty)
      return false
    const json = moving
      ? { baseRevision: this.file.revision, path: newPath }
      : { baseRevision: this.file.revision, content: this.text }
    this.pending = { method: moving ? 'PATCH' : 'PUT', json }
    this.busy = true
    try {
      const { status, data } = await request(`/api/sync/files/${this.file.id}`, this.pending)
      if (status === 200 && data?.file?.id === this.file.id) {
        const { file } = data
        this.file = moving ? { ...this.file, ...file } : file
        if (!moving && this.text === json.content)
          this.text = file.content
        this.pending = null
        return true
      }
      if (status >= 400 && status < 500 && ![408, 429].includes(status)) {
        this.pending = null
        this.conflict = status === 409 && data?.error === 'source_conflict'
        if (this.conflict)
          throw new Error('远端已有更新，请对照两个版本。')
        if (data?.error === 'site_mismatch')
          throw new Error('站点标识已改变，本次提交未执行。')
        throw new Error(`提交未执行（${data?.error || status}）`)
      }
      throw new Error('保存结果待确认，请先对照远端。')
    }
    catch (error) {
      if (error.code === 'SITE_MISMATCH')
        this.pending = null
      throw error
    }
    finally {
      this.busy = false
    }
  }
}
module.exports = { editorText, RemoteDraft }
