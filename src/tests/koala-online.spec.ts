import { execFileSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runOnline } from '../../scripts/koala/online.mjs'

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => 'keychain-token\n') }))

const site = { siteId: 'test-site', protocolVersion: 1, capabilities: ['files', 'site-bound-writes'] }
const url = 'https://koala.example'
const fetch = vi.fn()

beforeEach(() => {
  vi.stubEnv('KOALABLOG_URL', `${url}/`)
  vi.stubEnv('KOALABLOG_BEARER_TOKEN', 'test-token')
  vi.stubEnv('KOALABLOG_KEYCHAIN', '0')
  vi.stubEnv('KOALABLOG_SITE_ID', site.siteId)
  vi.stubGlobal('fetch', fetch)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('online CLI', () => {
  it('sends only the handshake and a site-bound search with a private query body', async () => {
    vi.stubEnv('KOALABLOG_KEYCHAIN', '1')
    fetch.mockResolvedValueOnce(Response.json({ ...site, capabilities: [...site.capabilities, 'search'] }))
      .mockResolvedValueOnce(Response.json({ matches: [], nextCursor: null }))
    const result = await runOnline(['search', '--limit', '3', '--prefix', '/笔记/', '--cursor', '/笔记/甲', '--', '--json'])
    expect(result).toEqual({ siteId: site.siteId, matches: [], nextCursor: null })
    expect(execFileSync).toHaveBeenCalledWith('/usr/bin/security', ['find-generic-password', '-s', 'koalablog', '-a', url, '-w'], expect.anything())
    expect(fetch.mock.calls.map(([path]) => path)).toEqual([`${url}/api/sync/site`, `${url}/api/sync/search`])
    const request = fetch.mock.calls[1][1]
    expect(request.headers.get('Authorization')).toBe('Bearer keychain-token')
    expect(request.headers.get('X-Koala-Site-Id')).toBe(site.siteId)
    expect(request.method).toBe('POST')
    expect(JSON.parse(request.body)).toEqual({ query: '--json', prefix: '/笔记/', limit: 3, cursor: '/笔记/甲' })
  })

  it('never falls back to a manifest or local search on an older site', async () => {
    fetch.mockResolvedValueOnce(Response.json(site))
    await expect(runOnline(['search', '架构'])).rejects.toThrow('Upgrade Koalablog')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('rejects missing revisions, invalid flags and insecure remote URLs before making requests', async () => {
    await expect(runOnline(['update', '/memo/plan'])).rejects.toThrow('--revision')
    await expect(runOnline(['mv', '/x', '/y', '--revision', '0'])).rejects.toThrow('--revision')
    await expect(runOnline(['cat', '/x', '--force'])).rejects.toThrow('--force')
    vi.stubEnv('KOALABLOG_URL', 'http://koala.example')
    await expect(runOnline(['ls'])).rejects.toThrow('HTTPS')
    expect(fetch).not.toHaveBeenCalled()
  })
})
