import { describe, expect, it } from 'vitest'
import { MarkdownSource } from '@/db'
import { getDisplayTitle } from '@/lib/files/display-title'

describe('getDisplayTitle', () => {
  it('hides comments in frontmatter titles on reader surfaces', () => {
    expect(getDisplayTitle({
      source: MarkdownSource.Post,
      title: 'fallback',
      content: '---\ntitle: "Hello %%hidden title%%"\n---',
    })).toBe('Hello')
  })

  it('uses a Post frontmatter title without changing the File Title', () => {
    expect(getDisplayTitle({
      source: MarkdownSource.Post,
      title: '2026-07-file-model',
      content: '---\ntitle: "From files to posts"\n---\n\nBody',
    })).toBe('From files to posts')
  })

  it('falls back to the File Title when the Post title is absent or invalid', () => {
    expect(getDisplayTitle({
      source: MarkdownSource.Post,
      title: 'fallback',
      content: '---\ntitle: true\n---\n\nBody',
    })).toBe('fallback')

    expect(getDisplayTitle({
      source: MarkdownSource.Post,
      title: 'malformed',
      content: '---\ntitle: [unterminated\n---\n\nBody',
    })).toBe('malformed')
  })

  it('does not treat frontmatter title as a display override for non-Post Files', () => {
    expect(getDisplayTitle({
      source: MarkdownSource.Memo,
      title: 'memo-file-name',
      content: '---\ntitle: "Private thought"\n---\n\nBody',
    })).toBe('memo-file-name')
  })
})
