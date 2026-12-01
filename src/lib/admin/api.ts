import type { APIRoute } from 'astro'
import { eq } from 'drizzle-orm'
import { connectDB } from '@/db'
import { FileInputError } from '@/db/markdown'
import { user } from '@/db/schema'
import { globalConfig } from '@/lib/kv'
import { requireSyncOwner } from '@/lib/sync/api'

export const ADMIN_CACHE_CONTROL = 'private, no-store'
const SITE_HEADER = 'X-Koala-Site-Id'

export function adminJson(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': ADMIN_CACHE_CONTROL } })
}

export interface AdminClient {
  env: Env
  userId: number
  siteId: string
}

export function adminRoute(handle: (ctx: Parameters<APIRoute>[0], client: AdminClient) => Promise<Response>, { handshake = false } = {}): APIRoute {
  return async (ctx) => {
    try {
      const auth = await requireSyncOwner(ctx)
      if ('response' in auth) {
        auth.response.headers.set('Cache-Control', ADMIN_CACHE_CONTROL)
        return auth.response
      }
      const env = ctx.locals.runtime?.env ?? {} as Env
      const owners = await connectDB(env).query.user.findMany({ columns: { id: true }, where: eq(user.role, 'admin'), limit: 2 })
      if (owners.length !== 1 || owners[0].id !== auth.userId)
        return adminJson({ error: 'forbidden' }, 403)
      const config = await globalConfig(env)
      const siteId = config._runtime?.siteId
      if (!config._runtime?.ready || !siteId)
        return adminJson({ error: 'site_unavailable' }, 503)
      if (!handshake && ctx.request.headers.get(SITE_HEADER) !== siteId)
        return adminJson({ error: 'site_mismatch' }, 409)
      return await handle(ctx, { env, userId: auth.userId, siteId })
    }
    catch (error) {
      if (error instanceof FileInputError)
        return adminJson({ error: error.code }, 400)
      return adminJson({ error: 'internal_error' }, 500)
    }
  }
}
