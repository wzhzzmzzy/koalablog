import { describe, expect, it } from 'vitest'
import { analyzeMarkdownSource } from '@/lib/files/analysis'
import { md, rawMd } from '@/lib/markdown'
import { stripObsidianComments } from '@/lib/markdown/comments'

const fixture = [
  '> [!note]+ **Example**',
  '> This is ==important==.[^1]',
  '',
  '[^1]: See the appendix.',
  '',
  '%%PRIVATE',
  '[[/private]]%%',
  '',
  '`%%literal%%`',
  '',
  '```not-a-known-lexer',
  '%%literal in code%%',
  '```',
].join('\n')

describe('obsidian reader formats', () => {
  it('preserves literal code and removes private comments from reader source and outgoing links', () => {
    expect(stripObsidianComments(fixture)).not.toContain('PRIVATE')
    expect(stripObsidianComments(fixture)).toContain('`%%literal%%`')
    expect(stripObsidianComments(fixture)).toContain('%%literal in code%%')
    expect(analyzeMarkdownSource(fixture).outgoingPaths).toEqual([])
  })

  it('does not parse a backtick in a comment as a code span delimiter', () => {
    const source = 'Before %%hidden ` secret%% after ` visible.'
    const readerSource = stripObsidianComments(source)
    expect(readerSource).toBe('Before  after ` visible.')
    expect(rawMd().render(source)).not.toContain('secret')
    expect(stripObsidianComments('`%%literal%%` %%hidden `%%')).toBe('`%%literal%%` ')
  })

  it('renders callouts, mark, footnotes, and unknown code fences in both rendering paths', async () => {
    for (const renderer of [rawMd(), await md({ langSet: ['not-a-known-lexer'] })]) {
      const html = renderer.render(fixture)
      expect(html).toContain('<details class="callout" data-callout="note" open="">')
      expect(html).toContain('<summary class="callout-title"><strong>Example</strong></summary>')
      expect(html).toContain('<mark>important</mark>')
      expect(html).toContain('id="fn1"')
      expect(html).toContain('literal in code')
      expect(html).not.toContain('PRIVATE')
    }
  })
})
