import { describe, expect, it } from 'vitest'
import { parseMarkdownContent } from '@/lib/services/markdown-parser'

describe('markdown-parser', () => {
  it('should parse markdown with meta frontmatter', async () => {
    const content = `---
title: "Test Post"
tags: "tag1,tag2"
---

# Hello World

This is a test post.`

    const result = await parseMarkdownContent(content, { includeMeta: true })

    expect(result.error).toBeUndefined()
    expect(result.meta).toEqual({
      title: 'Test Post',
      tags: 'tag1,tag2',
    })
    expect(result.html).toContain('<h1>Hello World</h1>')
  })

  it('should parse content without frontmatter', async () => {
    const content = `# Regular Markdown

No frontmatter here. #tag [[/wiki/entry]] [[Title]]`

    const result = await parseMarkdownContent(content, { includeMeta: true })

    expect(result.outgoingPaths).toEqual(['/wiki/entry'])
    expect(result.tags).toEqual(['tag'])
  })

  it('resolves rendered links and outgoing references against the same visible paths', async () => {
    const result = await parseMarkdownContent('[[上海#路线|散步]] [[旅行/上海]] [[#出发]] [[/不可见#节]] [[重名]]', {
      allFilePaths: ['/旅行/上海', '/甲/重名', '/乙/重名'],
    })
    expect(result.outgoingPaths).toEqual(['/旅行/上海'])
    expect(result.html).toContain('href="/旅行/上海#e8b7afe7babf"')
    expect(result.html).toContain('>散步</a>')
    expect(result.html).not.toContain('href="/不可见')
  })

  it('does not strip frontmatter when metadata parsing is excluded', async () => {
    const result = await parseMarkdownContent('---\ntitle: Visible source\n---\n\nBody', { includeMeta: false })

    expect(result.meta).toBeUndefined()
    expect(result.html).toContain('title: Visible source')
  })
})
