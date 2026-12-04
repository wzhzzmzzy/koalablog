const assert = require('node:assert/strict')
const { test } = require('node:test')
const { EditorState } = require('@codemirror/state')
const { RemoteDraft } = require('../src/draft.ts')

const article = { id: 7, path: '/旧址', revision: 2, content: '已发布', private: false, renderer: 'markdown' }
function ack(fields) {
  return {
    status: 200,
    data: { file: { ...article, revision: 3, ...fields } },
  }
}

test('改名只发送路径，保留未发布编辑稿', async () => {
  const draft = new RemoteDraft(article)
  draft.text = '未公开'
  await draft.save(async (_path, op) => {
    assert.deepEqual(op.json, { baseRevision: 2, path: '/新址' })
    return ack({ path: '/新址' })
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
      resolve = () => r(ack({ content: op.json.content }))
    })
  }
  const first = draft.save(request)
  draft.text = '第二稿'
  assert.equal(await draft.save(request), false)
  resolve()
  assert.equal(await first, true)
  assert.equal(requests, 1)
  assert.equal(draft.file.content, '第一稿')
  assert.equal(draft.text, '第二稿')
})

test('响应丢失后保留送出的版本和后来输入的字，阻止盲目重发', async () => {
  const draft = new RemoteDraft(article)
  draft.text = '第一稿'
  await assert.rejects(draft.save(async () => {
    throw new Error('连接中断')
  }))
  draft.text += '补充'
  await assert.rejects(draft.save(() => assert.fail('必须先对照远端')), /对照远端/)
  assert.equal(draft.file.content, '已发布')
  assert.equal(draft.pending.json.content, '第一稿')
  assert.equal(draft.text, '第一稿补充')
})

test('版本冲突停止提交，原编辑稿可对照', async () => {
  const draft = new RemoteDraft(article)
  draft.text = '未公开'
  await assert.rejects(draft.save(async () => ({ status: 409, data: { error: 'source_conflict' } })))
  await draft.save(() => assert.fail('需要用户处理冲突'))
  assert.equal(draft.conflict, true)
  assert.equal(draft.text, '未公开')
})

test('编辑和撤销保留原始混合换行，未编辑区间逐字不变', () => {
  const draft = new RemoteDraft({ ...article, content: '甲\r\n乙\n丙\r丁' })
  const state = EditorState.create({ doc: draft.text })
  const input = state.update({ changes: [{ from: 1, insert: '增' }, { from: 4, to: 5, insert: '改\n行' }] })
  draft.text = draft.textAfterEdit(input)
  assert.equal(draft.text, '甲增\r\n乙\n改\r行\r丁')
  assert.equal(draft.dirty, true)
  const undo = input.state.update({ changes: input.changes.invert(state.doc) })
  draft.text = draft.textAfterEdit(undo)
  assert.equal(draft.text, draft.file.content)
  assert.equal(draft.dirty, false)
})

test('不完整、错文章或过期的成功回执只允许对照，不能覆盖编辑稿或重发', async () => {
  for (const file of [
    { ...article, content: undefined, revision: 3 },
    { ...article, id: 99, revision: 3 },
    { ...article, revision: 2 },
  ]) {
    const draft = new RemoteDraft(article)
    draft.text = '待确认的正文'
    await assert.rejects(draft.save(async () => ({ status: 200, data: { file } })))
    assert.equal(draft.file, article)
    assert.equal(draft.pending.json.content, draft.text)
    await assert.rejects(draft.save(() => assert.fail('不能自动重发')), /对照远端/)
  }
})
