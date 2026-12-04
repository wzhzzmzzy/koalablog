import { describe, expect, it } from 'vitest'
import { obsidianCors } from '@/lib/sync/obsidian-cors'

const site = 'https://koala.test'
const ios = 'capacitor://localhost'
const next = async () => new Response('guest', { status: 401 })

describe('obsidian WebView networking', () => {
  it.each([ios, 'app://obsidian.md'])('permits the write preflight from %s', async (origin) => {
    const path = '/api/sync/files/1'
    const request = new Request(site + path, { method: 'OPTIONS', headers: {
      'Origin': origin,
      'Access-Control-Request-Method': 'PUT',
      'Access-Control-Request-Headers': 'Authorization, X-Koala-Site-Id, Content-Type',
    } })
    const response = await obsidianCors(request, path, next)
    expect(response.status).toBe(204)
    expect(response.headers.get('access-control-allow-origin')).toBe(origin)
    expect(response.headers.has('access-control-allow-credentials')).toBe(false)
  })

  it('lets the mobile client see normal API errors', async () => {
    const path = '/api/sync/site'
    const request = new Request(site + path, { headers: { Origin: ios, Authorization: 'Bearer test' } })
    const response = await obsidianCors(request, path, next)
    expect(response.status).toBe(401)
    expect(response.headers.get('access-control-allow-origin')).toBe(ios)
    expect(await response.text()).toBe('guest')
  })

  it.each([
    [ios, '/dashboard/edit', 'POST'],
    ['https://example.org', '/api/sync/files/1', 'PUT'],
    [ios, '/_actions/db.templates.read', 'DELETE'],
  ])('keeps preflight scoped to plugin origins, routes and verbs', async (origin, path, method) => {
    const request = new Request(site + path, { method: 'OPTIONS', headers: { 'Origin': origin, 'Access-Control-Request-Method': method } })
    const response = await obsidianCors(request, path, next)
    expect(response.headers.has('access-control-allow-origin')).toBe(false)
  })

  it('keeps same-origin web sessions working on a localhost deployment', async () => {
    const path = '/_actions/db.templates.read'
    const request = new Request(`https://localhost${path}`, { method: 'POST', headers: {
      Origin: 'https://localhost',
      Cookie: 'session=test',
    } })
    const response = await obsidianCors(request, path, async () => new Response('web action'))
    expect(await response.text()).toBe('web action')
    expect(response.headers.has('access-control-allow-origin')).toBe(false)
  })

  it('does not use a website login for cross-origin plugin actions', async () => {
    const path = '/_actions/db.templates.read'
    const request = new Request(site + path, { method: 'POST', headers: { Origin: ios, Cookie: 'session=test' } })
    const response = await obsidianCors(request, path, async () => {
      throw new Error('must not call action')
    })
    expect(response.status).toBe(403)
  })
})
