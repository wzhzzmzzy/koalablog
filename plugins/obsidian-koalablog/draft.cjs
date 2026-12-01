const { randomUUID } = require('node:crypto')

class RemoteDraft {
  constructor(file) {
    this.file = file
    this.text = file.content
    this.pending = null
    this.conflict = false
    this.busy = false
  }

  get dirty() {
    return this.text !== this.file.content
  }

  async save(request, newPath) {
    if (this.busy || this.conflict)
      return
    if (this.pending)
      throw new Error('请先核对此前的保存结果。')
    const moving = newPath !== undefined
    if (moving ? newPath === this.file.path : !this.dirty)
      return
    const json = { baseRevision: this.file.revision }
    if (moving)
      json.path = newPath
    else json.content = this.text
    this.pending = { method: moving ? 'PATCH' : 'PUT', operationId: randomUUID(), json }
    await this.send(request)
  }

  async send(request) {
    if (this.busy || !this.pending)
      return
    const operation = this.pending
    this.busy = true
    try {
      const { status, data } = await request(`/api/v1/admin/files/${this.file.id}`, operation)
      if (status === 200 && data?.operationId === operation.operationId && data.file?.id === this.file.id) {
        this.file = data.file
        if (operation.method === 'PUT' && this.text === operation.json.content)
          this.text = data.file.content
        this.pending = null
        return
      }
      if (status === 409 && data?.error === 'operation_conflict')
        throw new Error('无法确认原操作，请先对照服务器正文。')
      if (status >= 400 && status < 500 && ![408, 429].includes(status)) {
        this.pending = null
        this.conflict = status === 409 && data?.error === 'source_conflict'
        throw new Error(
          this.conflict ? '远端已有更新，请对照两个版本。' : `提交未执行（${data?.error || status}）`,
        )
      }
      throw new Error('保存结果待确认。')
    }
    finally {
      this.busy = false
    }
  }

  async reconcile(request) {
    if (this.busy || !this.pending)
      return
    this.busy = true
    const operation = this.pending
    try {
      const receipt = await request(`/api/v1/admin/operations/${operation.operationId}`)
      if (receipt.status === 404)
        throw new Error('未找到回执。可对照服务器正文，或以原操作号重试。')
      const file = receipt.data?.file
      if (
        receipt.status !== 200
        || receipt.data?.operationId !== operation.operationId
        || file?.id !== this.file.id
        || typeof file.content !== 'string'
      ) {
        throw new Error('暂时无法确认，请稍后重试。')
      }
      const current = await request(`/api/v1/admin/files/${file.id}`)
      if (![200, 404].includes(current.status))
        throw new Error('已查到回执，仍需核对服务器当前版本。')
      this.file = file
      if (operation.method === 'PUT' && this.text === operation.json.content)
        this.text = file.content
      this.pending = null
      this.conflict = current.status === 404 || current.data?.file?.revision !== file.revision
      if (this.conflict)
        throw new Error('原提交已确认，之后远端又有变更，请对照远端版本。')
    }
    finally {
      this.busy = false
    }
  }
}
module.exports = { RemoteDraft }
