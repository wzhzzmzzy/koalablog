const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const { test } = require('node:test')
const { listAttachments, uploadAttachment } = require('../src/attachment-data.ts')

const site = 'https://blog.invalid'
const root = '/api/sync/attachments/'

test('两张同名图使用不同的私有路径，原始字节与文件名可回读', async () => {
  const paths = []
  const file = new File([Buffer.from([255, 0, 128])], '图[1].png', { type: 'image/png' })
  async function request(route, { method, contentType, body }) {
    assert.match(route, /^\/api\/sync\/attachments\/obsidian\/[0-9a-f-]{36}\.png$/)
    assert.equal(method, 'PUT')
    assert.equal(contentType, file.type)
    assert.deepEqual([...new Uint8Array(body)], [255, 0, 128])
    paths.push(route)
    return { status: 201, data: { path: route.slice(root.length), size: body.byteLength } }
  }
  const first = await uploadAttachment(request, file)
  const second = await uploadAttachment(request, file)
  assert.notEqual(paths[0], paths[1])
  assert.ok(first.startsWith('!['))
  assert.deepEqual(
    [...listAttachments(`${first}\n${second}`, site)],
    paths.map(route => [route, file.name]),
  )
})

test('无回执或回执与目标不符时停止插入', async () => {
  const file = new File(['附件'], 'document.txt', { type: 'text/plain' })
  await assert.rejects(
    uploadAttachment(async () => ({ status: 403 }), file),
    /未取得附件上传回执/,
  )
  await assert.rejects(
    uploadAttachment(async () => ({ status: 201, data: { path: 'other', size: file.size } }), file),
  )
  const markdown = await uploadAttachment(
    async route => ({ status: 201, data: { path: route.slice(root.length), size: file.size } }),
    file,
  )
  assert.ok(markdown.startsWith('[document.txt]('))
})

test('手动预览仅列出本站已知附件路径，外部链接与同名 Vault 图片保持源文', () => {
  const markdown = [
    '![私有](/api/sync/attachments/图.png)',
    '[公开原图](<https://blog.invalid/attachments/hello world.jpg>)',
    '![公开](/api/oss/attachments_pictures/cat.png)',
    '![外链](https://external.invalid/attachments/hello.jpg)',
    '![旧凭据](https://user@blog.invalid/attachments/a.jpg)',
    '![本地](cat.png)',
    '![[cat.png]]',
    '[文章](/api/sync/files/1)',
    '![第二次出现](/api/sync/attachments/图.png)',
  ].join('\n')
  assert.deepEqual(
    [...listAttachments(markdown, site)],
    [
      [`${root}%E5%9B%BE.png`, '私有'],
      ['/api/oss/attachments_hello%20world.jpg', '公开原图'],
      ['/api/oss/attachments_pictures/cat.png', '公开'],
    ],
  )
})
