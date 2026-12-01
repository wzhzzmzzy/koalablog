import type { APIRoute } from 'astro'
import { and, eq, gt } from 'drizzle-orm'
import { connectDB } from '@/db'
import { FileInputError } from '@/db/markdown'
import { adminSession, user } from '@/db/schema'
import { hashApiToken } from '@/lib/auth/api-token'
import { SESSION_COOKIE_NAME } from '@/lib/auth/session'
import { requireSyncOwner } from '@/lib/sync/api'

export const ADMIN_CACHE_CONTROL = 'private, no-store'

export function adminJson(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': ADMIN_CACHE_CONTROL } })
}

export interface AdminClient {
  env: Env
  userId: number
  clientHash: string
}

export function adminRoute(handle: (ctx: Parameters<APIRoute>[0], client: AdminClient) => Promise<Response>): APIRoute {
  return async (ctx) => {
    try {
      const auth = await requireSyncOwner(ctx, { allowSession: true })
      if ('response' in auth) {
        auth.response.headers.set('Cache-Control', ADMIN_CACHE_CONTROL)
        return auth.response
      }
      const env = ctx.locals.runtime?.env ?? {} as Env
      const db = connectDB(env)
      const owners = await db.query.user.findMany({ columns: { id: true }, where: eq(user.role, 'admin'), limit: 2 })
      if (owners.length !== 1 || owners[0].id !== auth.userId)
        return adminJson({ error: 'forbidden' }, 403)
      const authorization = ctx.request.headers.get('Authorization')
      const credential = authorization ? authorization.slice(7) : ctx.cookies.get(SESSION_COOKIE_NAME)!.value
      const hash = await hashApiToken(credential)
      if (!authorization) {
        const session = await db.query.adminSession.findFirst({
          columns: { userId: true },
          where: and(eq(adminSession.sessionHash, hash), eq(adminSession.userId, auth.userId), gt(adminSession.expiresAt, Date.now())),
        })
        if (!session)
          return adminJson({ error: 'session_expired' }, 401)
      }
      return await handle(ctx, { env, userId: auth.userId, clientHash: `${authorization ? 'token' : 'session'}:${hash}` })
    }
    catch (error) {
      if (error instanceof FileInputError)
        return adminJson({ error: error.code }, 400)
      return adminJson({ error: 'internal_error' }, 500)
    }
  }
}
