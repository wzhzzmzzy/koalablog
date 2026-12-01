import { experimental_AstroContainer as AstroContainer } from 'astro/container'
import { parse } from 'node-html-parser'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import FilePage from '@/components/article-view/FilePage.astro'
import { MarkdownSource } from '@/db'

const mocks = vi.hoisted(() => ({
  readActivePaths: vi.fn(),
  readArtifactAccess: vi.fn(),
  renderIt: vi.fn(),
}))

vi.mock('@/db/markdown', () => ({
  readActivePaths: mocks.readActivePaths,
}))

vi.mock('@/lib/markdown/render-it', () => ({
  renderIt: mocks.renderIt,
}))

vi.mock('@/db/render-artifact', () => ({
  readArtifactAccess: mocks.readArtifactAccess,
}))

function article(overrides: Record<string, unknown> = {}) {
  return {
    content: '# Koala',
    createdAt: new Date('2026-07-24T00:00:00Z'),
    deletedAt: null,
    id: 7,
    incoming_links: null,
    outgoing_links: null,
    path: '/page/koala',
    private: false,
    remoteTruth: false,
    renderer: 'markdown' as const,
    revision: 1,
    source: MarkdownSource.Memo,
    sourceHash: 'a'.repeat(64),
    tags: null,
    title: 'koala',
    updatedAt: new Date('2026-07-24T00:00:00Z'),
    ...overrides,
  } as any
}

function locals() {
  return {
    config: {
      font: {},
      pageConfig: { theme: 'light', title: 'KoalaBlog' },
    },
    runtime: { env: { DB: 'db' } },
  } as any
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.readActivePaths.mockResolvedValue(['/page/koala'])
  mocks.renderIt.mockResolvedValue({
    content: '<p>Summary</p><h2 id="body">Body</h2>',
    renderLangSet: new Set(),
  })
  mocks.readArtifactAccess.mockResolvedValue({
    artifact: {
      sourceHash: 'b'.repeat(64),
      snapshotHtml: '<p>Svelte summary</p><a href="/safe">Safe</a>',
    },
    decision: { cacheControl: 'public, no-cache', status: 200, type: 'allowed' },
  })
})

describe('shared File page shell', () => {
  it('keeps Post, Memo, and legacy Memo Markdown output on one deterministic shell', async () => {
    const container = await AstroContainer.create()
    const matrix = [
      { expectedTitle: 'koala', source: MarkdownSource.Memo },
      { expectedTitle: 'Post title', source: MarkdownSource.Post, title: 'post-path-title' },
      { expectedTitle: 'koala', source: MarkdownSource.Memo },
      { expectedTitle: 'koala', path: '/memos/koala', source: MarkdownSource.Memo },
    ]

    for (const entry of matrix) {
      const html = await container.renderToString(FilePage, {
        locals: locals(),
        props: {
          article: article(entry),
          title: entry.expectedTitle === 'Post title' ? entry.expectedTitle : undefined,
        },
        request: new Request('https://koala.test/example'),
      })

      expect(html).toContain('<meta name="description" content="Summary">')
      expect(html).toMatch(/<article id="article"[^>]*><p>Summary<\/p><h2 id="body">Body<\/h2><\/article>/)
      expect(html).toContain(`<title>${entry.expectedTitle}</title>`)
    }

    expect(mocks.readActivePaths).toHaveBeenCalledTimes(matrix.length)
    expect(mocks.renderIt).toHaveBeenCalledTimes(matrix.length)
  })

  it('sends only reader Markdown for client highlighting of long articles', async () => {
    const { renderIt, highlightArticleBody } = await vi.importActual<typeof import('@/lib/markdown/render-it')>('@/lib/markdown/render-it')
    mocks.renderIt.mockImplementationOnce(renderIt)
    const content = [
      '---',
      'internal: unpublished-frontmatter',
      '---',
      '',
      '---',
      'reader: visible body paragraph',
      '---',
      '',
      '%%unpublished-comment%%',
      '',
      '`%%literal-code%%`',
      '',
      'Paragraph. '.repeat(100),
    ].join('\n')
    const container = await AstroContainer.create()
    const html = await container.renderToString(FilePage, {
      locals: locals(),
      props: { article: article({ content }) },
      request: new Request('https://koala.test/page/koala'),
    })

    expect(html).not.toContain('unpublished-frontmatter')
    expect(html).not.toContain('unpublished-comment')
    const page = parse(html)
    const readerSource = page.querySelector('article-client')?.getAttribute('data-source')
    expect(readerSource).toContain('---\nreader: visible body paragraph\n---')
    expect(readerSource).toContain('`%%literal-code%%`')
    const serverBody = page.querySelector('#serverArticle')?.textContent
    expect(serverBody).toContain('reader: visible body paragraph')
    expect(serverBody).toContain('%%literal-code%%')

    const highlightedBody = parse(await highlightArticleBody(readerSource!, {}))
    expect(highlightedBody.textContent).toContain('reader: visible body paragraph')
    expect(highlightedBody.querySelector('code')?.textContent).toBe('%%literal-code%%')
  })

  it('renders a current Svelte Artifact as a loading shell with no static body without reading Markdown Source', async () => {
    const container = await AstroContainer.create()
    const response = await container.renderToResponse(FilePage, {
      locals: locals(),
      props: { article: article({ content: '<script>secret()</script>', renderer: 'svelte' }) },
      request: new Request('https://koala.test/page/koala'),
    })
    const html = await response.text()

    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('public, no-cache')
    expect(html).toContain('<title>koala</title>')
    expect(html).toContain(`href="/api/render-artifacts/7/${'b'.repeat(64)}/styles.css"`)
    expect(html).toContain(`data-koala-artifact-module="/api/render-artifacts/7/${'b'.repeat(64)}/module.js"`)
    expect(html).toContain('data-koala-artifact-root')
    expect(html).not.toContain('Svelte summary')
    expect(html).toContain('This application requires JavaScript.')
    expect(html).toContain('data-koala-render-state="loading"')
    expect(html).not.toContain('secret()')
    expect(mocks.renderIt).not.toHaveBeenCalled()
  })

  it('returns an uncached 503 shell instead of stale Svelte output', async () => {
    mocks.readArtifactAccess.mockResolvedValue({
      decision: { cacheControl: 'no-store', status: 503, type: 'artifact_unavailable' },
    })
    const container = await AstroContainer.create()
    const response = await container.renderToResponse(FilePage, {
      locals: locals(),
      props: { article: article({ content: '<p>Source must stay hidden</p>', renderer: 'svelte' }) },
      request: new Request('https://koala.test/page/koala'),
    })
    const html = await response.text()

    expect(response.status).toBe(503)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(html).toContain('Unable to render this page right now.')
    expect(html).not.toContain('Source must stay hidden')
  })
})
