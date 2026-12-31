import svelteRenderer from '@astrojs/svelte/server.js'
import { experimental_AstroContainer as AstroContainer } from 'astro/container'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import OssDashboard from '@/pages/dashboard/oss.astro'

const mocks = vi.hoisted(() => ({ incrementToday: vi.fn() }))
vi.mock('@/db/ossAccess', () => ({ incrementToday: mocks.incrementToday }))

beforeEach(() => vi.clearAllMocks())

describe('global OSS Dashboard', () => {
  it.each(['', 'member'])('rejects role %s before listing any bucket keys or using quota', async (role) => {
    const container = await AstroContainer.create()
    const list = vi.fn()
    const response = await container.renderToResponse(OssDashboard, {
      locals: { session: { role, userId: role ? 7 : null }, OSS: { list } } as any,
      request: new Request('https://koala.test/dashboard/oss'),
    })
    expect(response.status).toBe(302)
    expect(response.headers.get('Location')).toBe('/dashboard')
    expect(mocks.incrementToday).not.toHaveBeenCalled()
    expect(list).not.toHaveBeenCalled()
  })

  async function renderListing(keys: string[]) {
    const container = await AstroContainer.create()
    container.addServerRenderer({ name: '@astrojs/svelte', renderer: svelteRenderer })
    container.addClientRenderer({ name: '@astrojs/svelte', entrypoint: '@astrojs/svelte/client.js' })
    const list = vi.fn().mockResolvedValue({ objects: keys.map(key => ({ key, size: 4 })) })
    mocks.incrementToday.mockResolvedValue([{ operateTimes: 1 }])
    const response = await container.renderToResponse(OssDashboard, {
      locals: {
        session: { role: 'admin', userId: 7 },
        OSS: { list },
        runtime: { env: {} },
        config: { oss: { operateLimit: 1 }, font: {}, pageConfig: { theme: 'light', title: 'KoalaBlog' } },
      } as any,
      request: new Request('https://koala.test/dashboard/oss'),
    })
    expect(response.status).toBe(200)
    return { html: await response.text(), list }
  }

  it('links public objects and sync attachments belonging to the signed-in user', async () => {
    const { html } = await renderListing([
      'oss/2026/photo_1.png',
      'sync-attachments/7/reports/summary_v2.xlsx',
      'sync-attachments/70/reports/other.xlsx',
      'render-artifacts/7/hash/module.js',
    ])
    expect(html).toContain('href="/api/oss/oss_2026/photo_1.png"')
    expect(html).toContain('href="/api/sync/attachments/reports/summary_v2.xlsx"')
    expect(html).not.toContain('/api/oss/sync-attachments_')
    expect(html).not.toContain('/api/sync/attachments/reports/other.xlsx')
    expect(html).not.toContain('/api/oss/render-artifacts_')
    expect(html.match(/aria-label="Copy file link"/g)).toHaveLength(2)
  })

  it('keeps nested paths and literal plus signs distinct from stored URL escapes', async () => {
    const { html } = await renderListing([
      'sync-attachments/7/reports/Q1 + Q2/summary_v2.xlsx',
      'sync-attachments/7/reports/a%2Bb.txt',
    ])
    expect(html).toContain('href="/api/sync/attachments/reports/Q1%20+%20Q2/summary_v2.xlsx"')
    expect(html).toContain('href="/api/sync/attachments/reports/a%2Bb.txt"')
  })

  it('keeps objects visible without links when the route would change their keys', async () => {
    const keys = [
      'sync-attachments/7/reports/../other.txt',
      'sync-attachments/7/reports/a%20b.txt',
      'sync-attachments/7/reports/summary#1.xlsx',
      'oss/what?.txt',
    ]
    const { html } = await renderListing(keys)
    for (const key of keys)
      expect(html).toContain(key)
    expect(html).not.toContain('href="/api/oss/')
    expect(html).not.toContain('href="/api/sync/attachments/')
    expect(html).not.toContain('aria-label="Copy file link"')
  })

  it('preserves the Admin listing through its last operation slot', async () => {
    const { html, list } = await renderListing([])
    expect(html).toContain('No files are stored yet.')
    expect(mocks.incrementToday).toHaveBeenCalledWith({}, 1, 'operate')
    expect(list).toHaveBeenCalledTimes(1)
  })
})
