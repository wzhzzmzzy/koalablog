import type { APIRoute } from 'astro'
import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import { connectDB, MarkdownSource } from '@/db'
import { readActiveByIdForOwner, saveFile, updatePrivate } from '@/db/markdown'
import { apiToken, markdown, user } from '@/db/schema'
import { hashApiToken } from '@/lib/auth/api-token'
import { createSession } from '@/lib/auth/session'
import { putGlobalConfig } from '@/lib/kv'
import { PUT as upload } from '@/pages/api/sync/attachments/[...path]'
import { PATCH as moveDirectory } from '@/pages/api/sync/directory'
import { GET as open, PATCH, PUT } from '@/pages/api/sync/files/[id]'
import { GET as list, POST } from '@/pages/api/sync/files/index'
import { POST as search } from '@/pages/api/sync/search'
import { GET as site } from '@/pages/api/sync/site'

export function adminContract(env: Env) {
  const siteId = 'site-for-admin-contract'
  function call(route: APIRoute, method = 'GET', opts: { token?: string | null, session?: string, site?: string | null, id?: number, query?: string, body?: unknown } = {}) {
    const headers = new Headers()
    if (opts.token !== null)
      headers.set('Authorization', `Bearer ${opts.token ?? 'a'}`)
    if (opts.site !== null)
      headers.set('X-Koala-Site-Id', opts.site ?? siteId)
    const request = new Request(`https://koala.test/api/sync/files${opts.query ?? ''}`, {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    })
    const ctx = {
      request,
      url: new URL(request.url),
      params: { id: String(opts.id ?? 1), path: 'photo.png' },
      locals: { runtime: { env } },
      cookies: { get: () => opts.session && ({ value: opts.session }) },
    } as unknown as Parameters<APIRoute>[0]
    return Promise.resolve(route(ctx)).then(async (response) => {
      expect(response.headers.get('Cache-Control')).toBe('private, no-store')
      return { status: response.status, data: await response.json() as { file: { id: number, path: string }, entries: { path: string }[], matches: { path: string, snippet: string | null }[], nextCursor: string } }
    })
  }

  beforeEach(async () => {
    await putGlobalConfig(env, { _runtime: { ready: true, siteId } })
    const db = connectDB(env)
    for (const [id, role] of [[7, 'admin'], [8, 'member']] as const)
      await db.insert(user).values({ id, username: role, role, passwordHash: '-', passwordSalt: '-' })
    for (const [userId, token] of [[7, 'a'], [7, 'b'], [8, 'member']] as const)
      await db.insert(apiToken).values({ userId, tokenHash: await hashApiToken(token) })
    for (const [path, userId] of [['/旅行/北京', 7], ['/旅行/上海', 7], ['/home', 7], ['/only-member', 8]] as const)
      await saveFile(env, { id: 0, userId, path, content: 'original', renderer: 'markdown', baseRevision: 0, private: false })
  })

  describe('owner file protocol', () => {
    it('moves the entire prefix atomically and preserves file IDs, content and ownership', async () => {
      const db = connectDB(env)
      await db.update(markdown).set({ path: '/旅行/子/上海' }).where(eq(markdown.path, '/旅行/上海'))
      await db.update(markdown).set({ path: '/旅行/他人' }).where(eq(markdown.path, '/only-member'))
      const before = (await db.select().from(markdown)).filter(f => f.userId === 7 && f.path.startsWith('/旅行/'))
      const body = { from: '/旅行/', to: '/归档/旅行/' }
      const move = (from: string, to: string) => call(moveDirectory, 'PATCH', { body: { from, to } })
      expect((await call(moveDirectory, 'PATCH', { body, site: 'wrong' })).status).toBe(409)
      expect((await call(moveDirectory, 'PATCH', { body, token: 'member' })).status).toBe(403)
      expect((await move('/旅行/', '/旅行/子/')).status).toBe(400)
      expect((await move('/旅行/', '/home/')).status).toBe(409)
      await saveFile(env, { id: 0, userId: 7, path: '/归档/旅行/其他', content: '', renderer: 'markdown', baseRevision: 0, private: true })
      expect((await move(body.from, body.to)).status).toBe(409)
      for (const f of before)
        expect(await readActiveByIdForOwner(env, f.id, 7)).toMatchObject({ path: f.path, revision: f.revision })
      expect((await move('/归档/旅行/', '/另处/')).status).toBe(200)
      expect((await move(body.from, body.to)).status).toBe(200)
      for (const f of before)
        expect(await readActiveByIdForOwner(env, f.id, 7)).toMatchObject({ path: `/归档${f.path}`, revision: f.revision + 1, content: f.content, sourceHash: f.sourceHash, private: f.private })
      expect((await move(body.from, body.to)).status).toBe(404)
      expect((await db.select().from(markdown).where(eq(markdown.userId, 8)))[0].path).toBe('/旅行/他人')
    })

    it('handshakes and pages immediate children without loading their bodies', async () => {
      const first = await call(site)
      expect(first).toMatchObject({ status: 200, data: { protocolVersion: 1, siteId: expect.any(String) } })
      expect(await call(site, 'GET', { token: 'b' })).toEqual(first)
      const page = await call(list, 'GET', { query: '?limit=1' })
      expect(page.data.entries.map((f: { path: string }) => f.path)).toEqual(['/home'])
      expect(page.data.entries[0]).not.toHaveProperty('content')
      expect((await call(list, 'GET', { query: `?limit=1&cursor=${encodeURIComponent(page.data.nextCursor)}` })).data)
        .toEqual({ entries: [{ kind: 'directory', path: '/旅行/' }], nextCursor: null })
      expect((await call(list, 'GET', { query: '?prefix=/旅行/' })).data.entries).toHaveLength(2)
      expect(await call(open)).toMatchObject({ status: 200, data: { file: { content: 'original', private: false } } })
      expect((await call(open, 'GET', { id: 4 })).status).toBe(404)
    })

    it('searches private Source and paths literally without returning bodies, trash or other Owners', async () => {
      const query = '架构💡100%_\'SQL'
      const content = `${'前'.repeat(400)}${query}${'后'.repeat(400)}`
      for (const path of ['/旅行/甲', '/旅行中/甲', '/旅行/回收'])
        await saveFile(env, { id: 0, userId: 7, path, content, renderer: 'markdown', baseRevision: 0, private: true })
      await connectDB(env).update(markdown).set({ deletedAt: new Date() }).where(eq(markdown.path, '/旅行/回收'))
      const result = await call(search, 'POST', { body: { query: query.toLowerCase(), prefix: '/旅行' } })
      expect(result.status).toBe(200)
      expect(result.data.matches).toMatchObject([{ path: '/旅行/甲', private: true, revision: 1, snippet: expect.stringContaining(query) }])
      expect(result.data.matches[0]).not.toHaveProperty('content')
      expect(result.data.matches[0].snippet?.length).toBeLessThan(150)
      const paths = await call(search, 'POST', { body: { query: '北京' } })
      expect(paths.data.matches).toMatchObject([{ path: '/旅行/北京', snippet: null }])
      const first = await call(search, 'POST', { body: { query: 'ORIGINAL', limit: 2 } })
      expect(first.data.matches.map(m => m.path)).toEqual(['/home', '/旅行/上海'])
      const second = await call(search, 'POST', { body: { query: 'ORIGINAL', limit: 2, cursor: first.data.nextCursor } })
      expect(second.data.matches.map(m => m.path)).toEqual(['/旅行/北京'])
      expect(second.data.nextCursor).toBeNull()
      expect((await call(search, 'POST', { body: { query: '%' } })).data.matches).toHaveLength(2)
    })

    it('checks site, device credentials and search bounds before returning results', async () => {
      const body = { query: 'original' }
      expect((await call(search, 'POST', { body, token: null })).status).toBe(401)
      expect((await call(search, 'POST', { body, token: 'member' })).status).toBe(403)
      expect((await call(search, 'POST', { body, site: null })).status).toBe(409)
      expect((await call(search, 'POST', { body, site: 'other' })).status).toBe(409)
      for (const invalid of [null, { query: ' ' }, { query: 'a'.repeat(257) }, { ...body, limit: 0 }, { ...body, limit: 101 }, { ...body, prefix: '/../' }, { ...body, prefix: '/旅行/', cursor: '/home' }]) {
        expect((await call(search, 'POST', { body: invalid })).status).toBe(400)
      }
    })

    it('pages folders before files, including a file with the same name as a folder', async () => {
      for (const path of ['/home/note', '/旅行'])
        await saveFile(env, { id: 0, userId: 7, path, content: '', renderer: 'markdown', baseRevision: 0, private: false })
      const paths = []
      let cursor = ''
      do {
        const page = await call(list, 'GET', { query: `?order=folders-first&limit=1&cursor=${encodeURIComponent(cursor)}` })
        expect(page.status).toBe(200)
        paths.push(...page.data.entries.map(entry => entry.path))
        cursor = page.data.nextCursor
        expect(paths.length).toBeLessThanOrEqual(4)
      } while (cursor)
      expect(paths).toEqual(['/home/', '/旅行/', '/home', '/旅行'])
    })

    it('only accepts a device token owned by the unique admin', async () => {
      const session = await createSession(env, { userId: 7, role: 'admin' })
      expect((await call(open, 'GET', { token: null, session })).status).toBe(401)
      expect((await call(open, 'GET', { token: 'bad', session })).status).toBe(401)
      expect((await call(PUT, 'PUT', { token: 'member', body: { content: 'forbidden', baseRevision: 1 } })).status).toBe(403)
      await connectDB(env).delete(apiToken).where(eq(apiToken.tokenHash, await hashApiToken('a')))
      expect((await call(open)).status).toBe(401)
      await connectDB(env).update(user).set({ role: 'admin' }).where(eq(user.id, 8))
      expect((await call(site, 'GET', { token: 'b' })).status).toBe(403)
    })

    it('rejects stale connections before touching a replacement site', async () => {
      const body = { content: 'stale draft', baseRevision: 1 }
      expect((await call(PUT, 'PUT', { body, site: null })).status).toBe(409)
      await putGlobalConfig(env, { _runtime: { ready: true, siteId: 'replacement-site' } })
      expect(await call(site)).toMatchObject({ status: 200, data: { siteId: 'replacement-site' } })
      expect(await call(PUT, 'PUT', { body })).toMatchObject({ status: 409, data: { error: 'site_mismatch' } })
      expect(await call(upload, 'PUT')).toMatchObject({ status: 409, data: { error: 'site_mismatch' } })
      expect(await readActiveByIdForOwner(env, 1, 7)).toMatchObject({ content: 'original', revision: 1 })
    })

    it('rejects retries of a stale version after the webpage has saved again', async () => {
      const body = { content: 'plugin save', baseRevision: 1 }
      expect((await call(PUT, 'PUT', { body })).status).toBe(200)
      expect(await updatePrivate(env, 1, true, 2)).toMatchObject({ status: 'saved' })
      expect(await call(PUT, 'PUT', { body })).toMatchObject({
        status: 409,
        data: { error: 'source_conflict', file: { revision: 3, private: true } },
      })
    })

    it('creates private files once and renames public files independently of unsaved content', async () => {
      const opts = { body: { path: '/draft', renderer: 'svelte', content: '<h1>Hello</h1>' } }
      const created = await call(POST, 'POST', opts)
      expect(created).toMatchObject({ status: 201, data: { file: { private: true, renderer: 'svelte', revision: 1 } } })
      expect((await call(POST, 'POST', opts)).status).toBe(409)
      const atPath = await call(list, 'GET', { query: '?path=%2Fdraft' })
      expect(atPath.data.file.id).toBe(created.data.file.id)
      expect(atPath.data.file).not.toHaveProperty('content')
      const rename = (body: unknown) => call(PATCH, 'PATCH', { body })
      expect(await rename({ path: '/draft', baseRevision: 1 })).toMatchObject({ status: 409, data: { error: 'path_conflict' } })
      expect((await call(open)).data.file.path).toBe('/旅行/北京')
      expect((await rename({ path: '/moved', baseRevision: 1, content: 'draft' })).status).toBe(400)
      expect(await rename({ path: '/moved', baseRevision: 1 })).toMatchObject({ status: 200, data: { file: { id: 1, path: '/moved', revision: 2, private: false } } })
      expect(await readActiveByIdForOwner(env, 1, 7)).toMatchObject({ content: 'original', revision: 2 })
      expect(await rename({ path: '/stale', baseRevision: 1 })).toMatchObject({ status: 409, data: { file: { path: '/moved' } } })
    })

    it('preserves publication category across a path move', async () => {
      const created = await call(POST, 'POST', { body: { path: '/post/trip', renderer: 'markdown', content: 'trip' } })
      const id = created.data.file.id
      const moved = await call(PATCH, 'PATCH', { id, body: { path: '/notes/trip', baseRevision: 1 } })
      expect(moved.data.file.path).toBe('/notes/trip')
      expect(await readActiveByIdForOwner(env, id, 7)).toMatchObject({ source: MarkdownSource.Post })
    })

    it('allows only one web or plugin writer to advance the same revision', async () => {
      const [plugin, web] = await Promise.all([
        call(PUT, 'PUT', { body: { content: 'plugin', baseRevision: 1 } }),
        saveFile(env, { id: 1, path: '/旅行/北京', content: 'web', private: false, userId: 7, renderer: 'markdown', baseRevision: 1 }),
      ])
      expect([plugin.status === 200, web.status === 'saved'].filter(Boolean)).toHaveLength(1)
      expect(await connectDB(env).query.markdown.findFirst({ where: eq(markdown.id, 1) })).toMatchObject({ revision: 2 })
    })
  })
}
