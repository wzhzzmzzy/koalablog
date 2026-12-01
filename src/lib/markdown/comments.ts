import type { Token } from 'markdown-it/index.js'
import MarkdownIt from 'markdown-it'

const blocks = new MarkdownIt()

/** Reader-facing Markdown only. The stored source and its revision hash keep comments. */
export function stripObsidianComments(source: string): string {
  if (!source.includes('%%'))
    return source

  const starts = [0]
  for (const lineBreak of source.matchAll(/\r\n?|\n/g))
    starts.push(lineBreak.index + lineBreak[0].length)
  const tokens: Token[] = []
  blocks.block.parse(source.replace(/\r\n?/g, '\n'), blocks, {}, tokens)
  const protectedRanges = tokens.flatMap(token =>
    (token.type === 'fence' || token.type === 'code_block') && token.map
      ? [[starts[token.map[0]], starts[token.map[1]] ?? source.length]]
      : [],
  )

  let commentStart = -1
  let keepFrom = 0
  let result = ''
  function scan(start: number, end: number) {
    // Backtick code spans close on a run of exactly the same length within a paragraph.
    const markers = /\\[\\`%]|(?<!`)(`+)(?!`)(?:(?!\r?\n[ \t]*\r?\n)[\s\S])+?(?<!`)\1(?!`)|%%/g
    for (const match of source.slice(start, end).matchAll(markers)) {
      if (match[0] !== '%%')
        continue
      const position = start + match.index
      if (commentStart < 0) {
        commentStart = position
      }
      else {
        result += source.slice(keepFrom, commentStart)
        keepFrom = position + 2
        commentStart = -1
      }
    }
  }

  let start = 0
  for (const [from, to] of protectedRanges) {
    scan(start, from)
    start = to
  }
  scan(start, source.length)
  return result + source.slice(keepFrom)
}

export function useObsidianComments(md: MarkdownIt) {
  md.core.ruler.before('block', 'obsidian-comments', (state) => {
    state.src = stripObsidianComments(state.src)
  })
}
