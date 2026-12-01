import type { APIRoute } from 'astro'
import { eq, sql } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import { connectDB, MarkdownSource } from '@/db'
import { readActiveByIdForOwner, saveFile, updatePrivate } from '@/db/markdown'
import { adminOperation, apiToken, markdown, user } from '@/db/schema'
import { hashApiToken } from '@/lib/auth/api-token'
import { createSession, deleteSession, deleteSessionsForUser } from '@/lib/auth/session'
import { GET as open, PATCH, PUT } from '@/pages/api/v1/admin/files/[id]'
import { GET as list, POST } from '@/pages/api/v1/admin/files/index'
import { GET as receipt } from '@/pages/api/v1/admin/operations/[operationId]'
import { GET as site } from '@/pages/api/v1/admin/site'

export function adminContract(env: Env) {
  function call(route: APIRoute, method = 'GET', opts: { token?: string | null, session?: string, origin?: string, key?: string, id?: number, query?: string, body?: unknown } = {}) {
    const headers = new Headers()
    if (opts.token !== null)
      headers.set('Authorization', `Bearer ${opts.token ?? 'a'}`)
    if (opts.origin)
      headers.set('Origin', opts.origin)
    if (opts.key)
      headers.set('Idempotency-Key', opts.key)
    const request = new Request(`https://koala.test/api/v1/admin/files${opts.query ?? ''}`, {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    })
    const ctx = {
      request,
      url: new URL(request.url),
      params: { id: String(opts.id ?? 1), operationId: opts.key },
      locals: { runtime: { env } },
      cookies: { get: () => opts.session && ({ value: opts.session }) },
    } as unknown as Parameters<APIRoute>[0]
    return Promise.resolve(route(ctx)).then(async (response) => {
      expect(response.headers.get('Cache-Control')).toBe('private, no-store')
      return { status: response.status, data: await response.json() as { file: { id: number, path: string }, entries: { path: string }[], nextCursor: string } }
    })
  }

  beforeEach(async () => {
    const db = connectDB(env)
    for (const [id, role] of [[7, 'admin'], [8, 'member']] as const)
      await db.insert(user).values({ id, username: role, role, passwordHash: '-', passwordSalt: '-' })
    for (const [userId, token] of [[7, 'a'], [7, 'b'], [8, 'member']] as const)
      await db.insert(apiToken).values({ userId, tokenHash: await hashApiToken(token) })
    for (const [path, userId] of [['/旅行/北京', 7], ['/旅行/上海', 7], ['/home', 7], ['/only-member', 8]] as const)
      await saveFile(env, { id: 0, userId, path, content: 'original', renderer: 'markdown', baseRevision: 0, private: false })
  })

  describe('owner file protocol', () => {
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

    it('checks the SQL owner, credential revocation, cookie origin and explicit Bearer', async () => {
      const session = await createSession(env, { userId: 7, role: 'admin' })
      const cookie = { token: null, session }
      expect((await call(open, 'GET', cookie)).status).toBe(200)
      const body = { content: 'web edit', baseRevision: 1 }
      const opts = { ...cookie, key: crypto.randomUUID(), body }
      for (const client of [{ token: null }, { token: 'member' }, { token: 'invalid', session }]) {
        expect([401, 403]).toContain((await call(open, 'GET', client)).status)
        expect([401, 403]).toContain((await call(PUT, 'PUT', { ...opts, ...client, session: 'session' in client ? client.session : undefined })).status)
      }
      expect((await call(PUT, 'PUT', opts)).status).toBe(403)
      expect((await call(PUT, 'PUT', { ...opts, origin: 'https://other.test' })).status).toBe(403)
      expect((await call(PUT, 'PUT', { ...opts, origin: 'https://koala.test' })).status).toBe(200)
      const other = await createSession(env, { userId: 7, role: 'admin' })
      await deleteSessionsForUser(env, 7, undefined, session)
      expect((await call(open, 'GET', { token: null, session: other })).status).toBe(401)
      expect((await call(open, 'GET', cookie)).status).toBe(200)
      await deleteSession(env, session)
      expect((await call(open, 'GET', cookie)).status).toBe(401)
      await connectDB(env).delete(apiToken).where(eq(apiToken.tokenHash, await hashApiToken('a')))
      expect((await call(open)).status).toBe(401)
      expect((await call(PUT, 'PUT', { key: crypto.randomUUID(), body })).status).toBe(401)
      await connectDB(env).update(user).set({ role: 'admin' }).where(eq(user.id, 8))
      expect((await call(site, 'GET', { token: 'b' })).status).toBe(403)
    })

    it('atomically saves, replays after a subsequent web edit and scopes receipts to the client', async () => {
      const key = crypto.randomUUID()
      const opts = { key, body: { content: 'new', baseRevision: 1 } }
      const [first, duplicate] = await Promise.all([call(PUT, 'PUT', opts), call(PUT, 'PUT', opts)])
      expect(first).toMatchObject({ status: 200, data: { operationId: key, file: { id: 1, content: 'new', revision: 2 } } })
      expect(duplicate).toEqual(first)
      expect(await updatePrivate(env, 1, true, 2)).toMatchObject({ status: 'saved' })
      expect(await call(PUT, 'PUT', opts)).toEqual(first)
      expect(await call(receipt, 'GET', { key })).toMatchObject({ status: 200, data: { file: { revision: 2, private: false } } })
      expect((await call(receipt, 'GET', { key, token: 'b' })).status).toBe(404)
      expect(await call(PUT, 'PUT', { ...opts, body: { ...opts.body, content: 'changed request' } })).toMatchObject({ status: 409, data: { error: 'operation_conflict' } })
      expect(await call(PUT, 'PUT', { ...opts, key: crypto.randomUUID() })).toMatchObject({ status: 409, data: { error: 'source_conflict', file: { revision: 3, private: true } } })
      await connectDB(env).update(adminOperation).set({ expiresAt: 0 })
      expect((await call(receipt, 'GET', { key })).status).toBe(404)
      expect((await call(PUT, 'PUT', opts)).status).toBe(409)
    })

    it('creates private files once and renames public files independently of unsaved content', async () => {
      const opts = { key: crypto.randomUUID(), body: { path: '/draft', renderer: 'svelte', content: '<h1>Hello</h1>' } }
      const created = await call(POST, 'POST', opts)
      expect(created).toMatchObject({ status: 200, data: { file: { private: true, renderer: 'svelte', revision: 1 } } })
      expect(await call(POST, 'POST', opts)).toEqual(created)
      const rename = (body: unknown) => call(PATCH, 'PATCH', { key: crypto.randomUUID(), body })
      expect(await rename({ path: '/draft', baseRevision: 1 })).toMatchObject({ status: 409, data: { error: 'path_conflict' } })
      expect((await call(open)).data.file.path).toBe('/旅行/北京')
      expect((await rename({ path: '/moved', baseRevision: 1, content: 'draft' })).status).toBe(400)
      expect(await rename({ path: '/moved', baseRevision: 1 })).toMatchObject({ status: 200, data: { file: { id: 1, path: '/moved', revision: 2, content: 'original', private: false } } })
      expect(await rename({ path: '/stale', baseRevision: 1 })).toMatchObject({ status: 409, data: { file: { path: '/moved' } } })
    })

    it('preserves publication category across a path move', async () => {
      const created = await call(POST, 'POST', { key: crypto.randomUUID(), body: { path: '/post/trip', renderer: 'markdown', content: 'trip' } })
      const id = created.data.file.id
      const moved = await call(PATCH, 'PATCH', { key: crypto.randomUUID(), id, body: { path: '/notes/trip', baseRevision: 1 } })
      expect(moved.data.file.path).toBe('/notes/trip')
      expect(await readActiveByIdForOwner(env, id, 7)).toMatchObject({ source: MarkdownSource.Post })
    })

    it('rolls back the file when recording the receipt fails', async () => {
      await connectDB(env).run(sql.raw('CREATE TRIGGER fail_receipt BEFORE INSERT ON admin_operation BEGIN SELECT RAISE(ABORT, \'receipt unavailable\'); END'))
      expect((await call(PUT, 'PUT', { key: crypto.randomUUID(), body: { content: 'uncommitted', baseRevision: 1 } })).status).toBe(500)
      expect(await readActiveByIdForOwner(env, 1, 7)).toMatchObject({ content: 'original', revision: 1 })
    })

    it('allows only one web or plugin writer to advance the same revision', async () => {
      const [plugin, web] = await Promise.all([
        call(PUT, 'PUT', { key: crypto.randomUUID(), body: { content: 'plugin', baseRevision: 1 } }),
        saveFile(env, { id: 1, path: '/旅行/北京', content: 'web', private: false, userId: 7, renderer: 'markdown', baseRevision: 1 }),
      ])
      expect([plugin.status === 200, web.status === 'saved'].filter(Boolean)).toHaveLength(1)
      expect(await connectDB(env).query.markdown.findFirst({ where: eq(markdown.id, 1) })).toMatchObject({ revision: 2 })
    })
  })
}
