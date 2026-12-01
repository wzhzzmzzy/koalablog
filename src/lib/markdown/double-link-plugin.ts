import type MarkdownIt from 'markdown-it'
import type { RuleInline } from 'markdown-it/lib/parser_inline.mjs'
import type { AbsoluteFilePath } from '@/lib/files/types'
import { containsControlCharacter, parseAbsoluteFilePath } from '@/lib/files/path'
import { publicObjectKey } from '@/lib/oss/public-key'
import { generateHeadingId } from '@/lib/utils/heading-id'

export interface DoubleLinkPluginOptions {
  className?: string
  allFilePaths?: string[]
  target?: '_self' | '_blank'
}

export function wikiLinkResolver(visiblePaths: readonly string[] = []) {
  const paths = new Set(visiblePaths)
  const names = new Map<string, string[]>()
  for (const path of paths) {
    const name = path.slice(path.lastIndexOf('/') + 1)
    const matches = names.get(name)
    if (matches)
      matches.push(path)
    else names.set(name, [path])
  }

  return (reference: string) => {
    if (reference.startsWith('/') && paths.has(reference))
      return { path: reference as AbsoluteFilePath, label: reference, fragment: '', visible: true, samePage: false, candidates: [] }
    const pipe = reference.indexOf('|')
    const destination = (pipe < 0 ? reference : reference.slice(0, pipe)).trim()
    const label = pipe < 0 ? destination : reference.slice(pipe + 1).trim() || destination
    const hash = destination.indexOf('#')
    const name = (hash < 0 ? destination : destination.slice(0, hash)).trim()
    const heading = hash < 0 ? '' : destination.slice(hash + 1).trim()
    const fragment = heading ? `#${generateHeadingId(heading)}` : ''
    let path: AbsoluteFilePath | undefined
    let candidates: string[] = []
    if (name.startsWith('/')) {
      const parsed = parseAbsoluteFilePath(name)
      if (parsed.ok)
        path = parsed.value
    }
    else if (name.includes('/')) {
      const parsed = parseAbsoluteFilePath(`/${name}`)
      if (parsed.ok && paths.has(parsed.value))
        path = parsed.value
    }
    else if (name) {
      candidates = names.get(name) ?? []
      if (candidates.length === 1)
        path = candidates[0] as AbsoluteFilePath
    }
    return { path, label, fragment, visible: !!path && paths.has(path), samePage: !name && !!fragment, candidates }
  }
}

function renderImage(md: MarkdownIt, reference: string) {
  const [path, size] = reference.split('|')
  const dimensions = size?.trim().match(/^([1-9]\d*)(?:x([1-9]\d*))?$/)
  const url = path.trim()
  const prefix = '/api/oss/'
  if (!url.startsWith(prefix) || /[?#%\\]/.test(url) || containsControlCharacter(url)
    || !publicObjectKey(url.slice(prefix.length)) || !/\.(?:avif|gif|jpe?g|png|webp)$/i.test(url)
    || (size !== undefined && (!dimensions || reference.indexOf('|') !== reference.lastIndexOf('|')))) {
    return md.utils.escapeHtml(`![[${reference}]]`)
  }
  const width = dimensions ? ` width="${dimensions[1]}"` : ''
  const height = dimensions?.[2] ? ` height="${dimensions[2]}"` : ''
  const alt = md.utils.escapeHtml(url.slice(url.lastIndexOf('/') + 1))
  return `<img src="${md.utils.escapeHtml(url)}" alt="${alt}"${width}${height}>`
}

export function useDoubleLink(md: MarkdownIt, options: DoubleLinkPluginOptions = {}) {
  const resolve = wikiLinkResolver(options.allFilePaths)
  const doubleLink: RuleInline = (state, silent) => {
    const start = state.pos
    const embed = state.src.startsWith('![[', start)
    if (!embed && !state.src.startsWith('[[', start))
      return false
    const offset = start + (embed ? 3 : 2)
    const end = state.src.indexOf(']]', offset)
    if (end === -1 || end + 2 > state.posMax)
      return false
    const reference = state.src.slice(offset, end).trim()
    if (!reference || reference.includes('[[') || reference.includes('\n'))
      return false
    if (!silent) {
      const token = state.push(embed ? 'wiki_embed' : 'double_link', '', 0)
      token.content = reference
    }
    state.pos = end + 2
    return true
  }
  md.inline.ruler.before('link', 'double_link', doubleLink)
  md.renderer.rules.wiki_embed = (tokens, index) => renderImage(md, tokens[index].content)
  md.renderer.rules.double_link = (tokens, index, _options, env) => {
    const { path, label, fragment, visible, samePage, candidates } = resolve(tokens[index].content)
    const linked = path && (visible || env?.linkUnresolvedFileReferences === true)
    // Preserve readable Unicode while keeping reserved URL characters inside a path segment.
    const href = linked ? path.replace(/[%?#|\\]/g, encodeURIComponent) + fragment : samePage ? fragment : ''
    const attrs = [
      ['href', href],
      ['class', options.className ?? 'outgoing-link'],
      ['target', samePage ? '_self' : options.target ?? '_blank'],
      ['data-path', linked ? path : ''],
      ['data-file-reference', path],
      ['title', candidates.length > 1 ? `同名文章：${candidates.join('、')}` : ''],
    ]
    const attributes = attrs.filter(([, value]) => value)
      .map(([name, value]) => `${name}="${md.utils.escapeHtml(value!)}"`)
      .join(' ')
    return `<a ${attributes}>${md.utils.escapeHtml(label)}</a>`
  }
}
