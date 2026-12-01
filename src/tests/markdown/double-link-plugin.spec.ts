import type { DoubleLinkPluginOptions } from '@/lib/markdown/double-link-plugin'
import MarkdownIt from 'markdown-it'
import { describe, expect, it } from 'vitest'
import { useDoubleLink } from '@/lib/markdown/double-link-plugin'

describe('double-link-plugin', () => {
  const createMd = (options?: DoubleLinkPluginOptions) => {
    const md = new MarkdownIt()
    useDoubleLink(md, options)
    return md
  }

  it('renders an existing absolute File Reference', () => {
    const result = createMd({ allFilePaths: ['/post/existing-post'] }).render('[[/post/existing-post]]')

    expect(result).toContain('href="/post/existing-post"')
    expect(result).toContain('data-path="/post/existing-post"')
    expect(result).toContain('data-file-reference="/post/existing-post"')
    expect(result).toContain('target="_blank"')
    expect(result).toContain('>/post/existing-post</a>')
  })

  it('canonicalizes an absolute File Reference before resolution', () => {
    const result = createMd({ allFilePaths: ['/wiki/entry'] }).render('[[/wiki//entry]]')

    expect(result).toContain('href="/wiki/entry"')
    expect(result).toContain('>/wiki//entry</a>')
  })

  it('resolves vault-qualified paths and unique exact names within the visible index', () => {
    const md = createMd({ allFilePaths: ['/post/existing-post'] })

    expect(md.render('[[Existing Post]]')).not.toContain('href=')
    expect(md.render('[[post/existing-post]]')).toContain('href="/post/existing-post"')
    expect(md.render('[[existing-post]]')).toContain('href="/post/existing-post"')
  })

  it('shares heading and alias semantics with Obsidian and keeps a local heading in this tab', () => {
    const md = createMd({ allFilePaths: ['/旅行/上海'] })
    expect(md.render('[[上海#路线|散步]]')).toMatch(/href="\/旅行\/上海#e8b7afe7babf".*>散步<\/a>/)
    expect(md.render('[[#路线|出发]]')).toMatch(/href="#e8b7afe7babf".*target="_self".*>出发<\/a>/)
    expect(md.render('[[旅行/上海|<b>]]')).toContain('>&lt;b&gt;</a>')
  })

  it('only lists visible names when a short reference is ambiguous', () => {
    const md = createMd({ allFilePaths: ['/北/上海', '/南/上海'] })
    const html = md.render('[[上海#路线|散步]]')
    expect(html).not.toContain('href=')
    expect(html).toContain('同名文章：/北/上海、/南/上海')
    expect(html).not.toContain('data-file-reference')
  })

  it('embeds explicit public image keys and keeps unknown or private embeds literal', () => {
    const md = createMd()
    expect(md.render('![[/api/oss/attachments_2026/地图.png|300x200]]')).toContain(
      '<img src="/api/oss/attachments_2026/地图.png" alt="地图.png" width="300" height="200">',
    )
    for (const src of ['地图.png', '/api/oss/sync-attachments_private/a.png', '/api/oss/attachments_../a.png', 'https://example.com/a.png'])
      expect(md.render(`![[${src}|300]]`)).not.toContain('<img')
  })

  it('resolves a visible historical absolute path before splitting on hash or pipe', () => {
    const md = createMd({ allFilePaths: ['/posts/A#B', '/posts/C|D'] })
    expect(md.render('[[/posts/A#B]]')).toContain('href="/posts/A%23B"')
    expect(md.render('[[/posts/C|D]]')).toContain('href="/posts/C%7CD"')
    expect(md.render('[[/posts/A#B]]')).toContain('data-path="/posts/A#B"')
  })

  it('marks a missing absolute Path as unresolved', () => {
    const result = createMd({ allFilePaths: [] }).render('[[/missing]]')

    expect(result).not.toContain('href=')
    expect(result).not.toContain('data-path=')
    expect(result).toContain('data-file-reference="/missing"')
    expect(result).toContain('>/missing</a>')
  })

  it('lets the Editor link unopened absolute references without a complete Path index', () => {
    const md = createMd()
    const env = { linkUnresolvedFileReferences: true }
    expect(md.render('[[/memo/inbox/entry]]', env)).toContain('href="/memo/inbox/entry"')
    expect(md.render('[[relative]]', env)).not.toContain('href=')
    expect(md.render('[[javascript:alert(1)]]', env)).not.toContain('href=')
    expect(md.render('[[/memo/inbox/entry]]')).not.toContain('href=')
  })

  it('does not parse incomplete, empty, or single-bracket syntax', () => {
    const md = createMd()

    expect(md.render('[[incomplete')).not.toContain('<a')
    expect(md.render('[[]]')).not.toContain('<a')
    expect(md.render('[single]')).not.toContain('outgoing-link')
  })

  it('supports presentation options without changing Path resolution', () => {
    const result = createMd({
      allFilePaths: ['/self'],
      className: 'custom-link',
      target: '_self',
    }).render('[[/self]]')

    expect(result).toContain('class="custom-link"')
    expect(result).toContain('target="_self"')
  })

  it('renders multiple absolute references alongside Markdown', () => {
    const result = createMd({ allFilePaths: ['/first', '/second'] })
      .render('**Files:** [[/first]] and [[/second]].')

    expect(result).toContain('<strong>Files:</strong>')
    expect(result).toContain('href="/first"')
    expect(result).toContain('href="/second"')
  })

  it('escapes reference text and attributes', () => {
    const result = createMd().render('[[/<script>alert("xss")</script>]]')

    expect(result).toContain('&lt;script&gt;')
    expect(result).not.toContain('<script>')
  })

  it('preserves Unicode absolute Paths', () => {
    const result = createMd({ allFilePaths: ['/页面/入口'] }).render('[[/页面/入口]]')

    expect(result).toContain('href="/页面/入口"')
  })
})
