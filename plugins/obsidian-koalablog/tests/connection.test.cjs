const assert = require('node:assert/strict')
const { test } = require('node:test')
const { SiteFiles } = require('../src/connection.ts')
const { RemoteDraft } = require('../src/draft.ts')

test('已打开的旧站标签不能借用新站连接写入，服务端更换站点标识也停止写入', async () => {
  let writes = 0
  const site = new SiteFiles(async () => ({
    siteId: 'new',
    async request(route, options) {
      assert.equal(route, '/api/sync/files/7')
      assert.equal(options.siteId, 'new')
      writes++
      return { status: 409, data: { error: 'site_mismatch' } }
    },
  }))
  const edit = { method: 'PUT', json: { content: 'current', baseRevision: 1 } }
  await assert.rejects(site.request('old', '/api/sync/files/7', edit), /站点已切换/)
  const draft = new RemoteDraft({ id: 7, path: '/a', renderer: 'markdown', content: 'base', revision: 1 })
  draft.text = 'current'
  await assert.rejects(draft.save((route, options) => site.request('old', route, options)), { code: 'SITE_MISMATCH' })
  assert.equal(draft.pending, null)
  assert.equal(draft.dirty, true)
  assert.equal(writes, 0)
  await assert.rejects(site.request('new', '/api/sync/files/7', edit), { code: 'SITE_MISMATCH' })
  assert.equal(writes, 1)
})

test('目录响应中任一文件的版本缺失时，整页不会进入文件树', async () => {
  const site = new SiteFiles(async () => ({
    siteId: 'blog',
    request: async () => ({
      status: 200,
      data: { entries: [{ kind: 'file', id: 7, path: '/a', renderer: 'markdown' }], nextCursor: null },
    }),
  }))
  await assert.rejects(site.listDirectory('blog', '/', ''), /revision/)
})
