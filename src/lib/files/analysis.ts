import type { Token } from 'markdown-it/index.js'
import type { AbsoluteFilePath } from './types'
import MarkdownIt from 'markdown-it'
import { stripObsidianComments } from '@/lib/markdown/comments'
import { useDoubleLink, wikiLinkResolver } from '@/lib/markdown/double-link-plugin'
import { parseLeadingFrontmatter } from '@/lib/markdown/frontmatter'
import { useTagPlugin } from '@/lib/markdown/tag-plugin'

export interface MarkdownSourceAnalysis {
  tags: string[]
  outgoingPaths: AbsoluteFilePath[]
}

export interface MarkdownSourceWarning {
  code: 'invalid-frontmatter' | 'ambiguous-tags' | 'unsupported-tags'
  message: string
}

export interface PreparedMarkdownSource {
  content: string
  tags: string[]
  outgoingPaths: AbsoluteFilePath[]
  warnings: MarkdownSourceWarning[]
}

const analyzer = new MarkdownIt({ html: false })
useDoubleLink(analyzer)
useTagPlugin(analyzer)

function inlineChildren(tokens: Token[]): Token[] {
  return tokens.flatMap(token => token.children ?? [])
}

export function analyzeMarkdownSource(source: string, visiblePaths?: readonly string[]): MarkdownSourceAnalysis {
  return analyzeBody(stripObsidianComments(source), visiblePaths)
}

function analyzeBody(source: string, visiblePaths?: readonly string[]): MarkdownSourceAnalysis {
  const resolve = wikiLinkResolver(visiblePaths)
  const tags: string[] = []
  const outgoingPaths: AbsoluteFilePath[] = []
  const seenTags = new Set<string>()
  const seenPaths = new Set<AbsoluteFilePath>()

  for (const token of inlineChildren(analyzer.parse(source, {}))) {
    if (token.type === 'tag_inline' && !seenTags.has(token.content)) {
      seenTags.add(token.content)
      tags.push(token.content)
    }

    if (token.type === 'double_link') {
      const { path, visible } = resolve(token.content)
      if (path && (!visiblePaths || visible) && !seenPaths.has(path)) {
        seenPaths.add(path)
        outgoingPaths.push(path)
      }
    }
  }

  return { tags, outgoingPaths }
}

// Older saves copied body tags into frontmatter and saved link/tag columns before comments were supported.
export function publicMarkdownFields(file: { content: string, tags: string | null, outgoing_links: string | null }) {
  const { content, tags, outgoing_links } = file
  if (!content.includes('%%'))
    return { content, tags, outgoing_links }

  const frontmatter = parseLeadingFrontmatter(content)
  const body = stripObsidianComments(frontmatter.body)
  const header = content.slice(0, frontmatter.bodyStart)
  if (body === frontmatter.body && stripObsidianComments(header) === header)
    return { content, tags, outgoing_links }

  const visible = analyzeBody(body)
  let headerSource = content
  if (body !== frontmatter.body && frontmatter.tags?.length) {
    const oldTags = new Set(analyzeBody(frontmatter.body).tags)
    const visibleTags = new Set(visible.tags)
    headerSource = frontmatter.replaceTags(frontmatter.tags.filter(tag => !oldTags.has(tag) || visibleTags.has(tag)))
  }
  const headerLength = headerSource.length - frontmatter.body.length
  const clean = stripObsidianComments(headerSource.slice(0, headerLength)) + body
  const readerTags = new Set([...(parseLeadingFrontmatter(clean).tags ?? []), ...visible.tags])
  return { content: clean, tags: JSON.stringify([...readerTags]), outgoing_links: JSON.stringify(visible.outgoingPaths) }
}

const warningMessages: Record<MarkdownSourceWarning['code'], string> = {
  'invalid-frontmatter': 'Leading frontmatter is invalid, so its tags were not changed.',
  'ambiguous-tags': 'Leading frontmatter contains more than one tags field, so its tags were not changed.',
  'unsupported-tags': 'The frontmatter tags field is not a string or string array, so it was not changed.',
}

export function prepareMarkdownSource(source: string): PreparedMarkdownSource {
  const frontmatter = parseLeadingFrontmatter(source)
  const bodyAnalysis = analyzeMarkdownSource(frontmatter.body)
  const effectiveTags: string[] = []
  const seen = new Set<string>()

  for (const tag of frontmatter.tags ?? []) {
    if (!seen.has(tag)) {
      seen.add(tag)
      effectiveTags.push(tag)
    }
  }

  for (const tag of bodyAnalysis.tags) {
    if (!seen.has(tag)) {
      seen.add(tag)
      effectiveTags.push(tag)
    }
  }

  return {
    content: frontmatter.replaceTags(effectiveTags),
    tags: effectiveTags,
    outgoingPaths: bodyAnalysis.outgoingPaths,
    warnings: frontmatter.warning
      ? [{ code: frontmatter.warning, message: warningMessages[frontmatter.warning] }]
      : [],
  }
}
