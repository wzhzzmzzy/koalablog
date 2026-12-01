import type MarkdownIt from 'markdown-it'
// @ts-expect-error These Markdown-It plugins ship without declarations.
import footnote from 'markdown-it-footnote'
// @ts-expect-error These Markdown-It plugins ship without declarations.
import mark from 'markdown-it-mark'

export function useObsidianFormat(md: MarkdownIt) {
  md.use(mark).use(footnote)
  // At this point blockquote boundaries are known and the title is still Markdown.
  md.core.ruler.before('inline', 'obsidian-callouts', (state) => {
    const { tokens } = state
    for (let i = 0; i < tokens.length; i++) {
      const quote = tokens[i]
      const paragraph = tokens[i + 1]
      const inline = tokens[i + 2]
      if (quote.type !== 'blockquote_open' || paragraph?.type !== 'paragraph_open' || inline?.type !== 'inline')
        continue
      const marker = /^\[!([\w-]+)\]([+-]?)([^\n]*)(?:\n|$)/.exec(inline.content)
      if (!marker)
        continue
      const end = tokens.findIndex((t, idx) => idx > i && t.level === quote.level && t.type === 'blockquote_close')
      if (end < 0)
        continue
      const [, kind, fold, title] = marker
      quote.tag = tokens[end].tag = fold ? 'details' : 'aside'
      quote.attrSet('class', 'callout')
      quote.attrSet('data-callout', kind.toLowerCase())
      if (fold === '+')
        quote.attrSet('open', '')
      const body = inline.content.slice(marker[0].length)
      const titleTag = fold ? 'summary' : 'div'
      const titleOpen = new state.Token('callout_title_open', titleTag, 1)
      const titleText = new state.Token('inline', '', 0)
      const titleClose = new state.Token('callout_title_close', titleTag, -1)
      titleOpen.attrSet('class', 'callout-title')
      titleText.content = title.trim() || kind[0].toUpperCase() + kind.slice(1)
      titleText.children = []
      inline.content = body
      tokens.splice(i + 1, body ? 0 : 3, titleOpen, titleText, titleClose)
    }
  })
}
