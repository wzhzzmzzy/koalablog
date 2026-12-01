const assert = require('node:assert/strict')
const { test } = require('node:test')
const { RemoteDraft } = require('./draft.cjs')

const article = { id: 7, path: '/旧址', revision: 2, content: '已发布', private: false, renderer: 'markdown' }
function ack(op, fields) {
  return {
    status: 200,
    data: { operationId: op.operationId, file: { ...article, revision: 3, ...fields } },
  }
}

test('改名只发送路径，保留未发布编辑稿', async () => {
  const draft = new RemoteDraft(article)
  draft.text = '未公开'
  await draft.save(async (_path, op) => {
    assert.deepEqual(op.json, { baseRevision: 2, path: '/新址' })
    return ack(op, { path: '/新址' })
  }, '/新址')
  assert.equal(draft.file.path, '/新址')
  assert.equal(draft.text, '未公开')
  assert.equal(draft.dirty, true)
})

test('发送中多次保存只有一个请求，回执保留后来输入的字', async () => {
  const draft = new RemoteDraft(article)
  draft.text = '第一稿'
  let resolve
  let requests = 0
  const request = (_path, op) => {
    requests++
    return new Promise((r) => {
      resolve = () => r(ack(op, { content: op.json.content }))
    })
  }
  const first = draft.save(request)
  draft.text = '第二稿'
  await draft.save(request)
  resolve()
  await first
  assert.equal(requests, 1)
  assert.equal(draft.file.content, '第一稿')
  assert.equal(draft.text, '第二稿')
})

test('回执丢失后查原操作号并取原结果', async () => {
  const draft = new RemoteDraft(article)
  draft.text = '第一稿'
  let lost
  await assert.rejects(
    draft.save(async (_path, op) => {
      lost = op
      throw new Error('连接中断')
    }),
  )
  draft.text += '补充'
  const routes = []
  await draft.reconcile(async (path, op) => {
    routes.push(path)
    assert.equal(op, undefined)
    return ack(lost, { content: '第一稿' })
  })
  assert.deepEqual(routes, [`/api/v1/admin/operations/${lost.operationId}`, '/api/v1/admin/files/7'])
  assert.equal(draft.text, '第一稿补充')
  assert.equal(draft.file.content, '第一稿')
  assert.equal(draft.pending, null)
})

test('版本冲突停止提交，原编辑稿可对照', async () => {
  const draft = new RemoteDraft(article)
  draft.text = '未公开'
  await assert.rejects(draft.save(async () => ({ status: 409, data: { error: 'source_conflict' } })))
  await draft.save(() => assert.fail('需要用户处理冲突'))
  assert.equal(draft.conflict, true)
  assert.equal(draft.text, '未公开')
})

test('曾经提交成功而网页随后修改时，核对回执会提示版本变化', async () => {
  const draft = new RemoteDraft(article)
  draft.text = '远端已收到'
  let lost
  await assert.rejects(
    draft.save(async (_path, op) => {
      lost = op
      throw new Error('断线')
    }),
  )
  await assert.rejects(
    draft.reconcile(async path =>
      path.includes('/operations/')
        ? ack(lost, { content: '远端已收到' })
        : { status: 200, data: { file: { ...article, revision: 4 } } },
    ),
    /原提交已确认/,
  )
  assert.equal(draft.pending, null)
  assert.equal(draft.conflict, true)
  assert.equal(draft.text, '远端已收到')
})
