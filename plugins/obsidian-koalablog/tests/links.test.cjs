const assert = require('node:assert/strict')
const { test } = require('node:test')
const { articleUrl, decoded } = require('../src/urls.ts')

test('文章名中的空格、百分号、问号和井号都是路径，编辑器以文件 ID 定位', () => {
  const site = 'https://example.invalid'
  const file = { id: 23, path: '/笔记/第 3 次 #?100%' }
  const article = new URL(articleUrl(site, file, false))
  assert.equal(article.origin, site)
  assert.equal(decoded(article.pathname), file.path)
  assert.equal(article.search + article.hash, '')
  assert.equal(articleUrl(site, file, true), `${site}/dashboard/edit?id=23`)
  assert.equal(decoded('100%完成'), '100%完成')
})
