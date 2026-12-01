import type { APIRoute } from 'astro'
import { eq } from 'drizzle-orm'
import { connectDB } from '@/db'
import { user } from '@/db/schema'
import { authInterceptor } from '@/lib/auth'
import { globalConfig } from '@/lib/kv'

export const SYNC_SITE_HEADER = 'X-Koala-Site-Id'
export const LEGACY_SYNC_PREFIX = '/api/v1/admin/'

export function syncJson(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
  })
}

export type SyncAuthorization = { response: Response } | { userId: number, siteId?: string }

export async function requireSyncOwner(
  ctx: Parameters<APIRoute>[0],
  { allowSession = false, site }: { allowSession?: boolean, site?: 'handshake' | 'required' } = {},
): Promise<SyncAuthorization> {
  const authorization = ctx.request.headers.get('Authorization')
  const expectedSite = ctx.request.headers.get(SYNC_SITE_HEADER)
  const siteBound = site !== undefined || expectedSite !== null || ctx.originPathname?.startsWith(LEGACY_SYNC_PREFIX)
  const useSession = allowSession && !siteBound && !ctx.request.headers.has('Authorization')
  if (!useSession && !authorization?.startsWith('Bearer '))
    return { response: syncJson({ error: 'Unauthorized' }, 401) }

  await authInterceptor(ctx, { allowSession: useSession })
  const userId = ctx.locals.session?.userId
  if (!Number.isInteger(userId))
    return { response: syncJson({ error: 'Unauthorized' }, 401) }

  if (useSession) {
    const origin = ctx.request.headers.get('Origin')
    const site = ctx.request.headers.get('Sec-Fetch-Site')
    const writes = !['GET', 'HEAD'].includes(ctx.request.method)
    // Cookie writes need an explicit same-origin proof, regardless of MIME type.
    if (((origin !== null || writes) && origin !== ctx.url.origin)
      || (site !== null && site !== 'same-origin' && site !== 'none')) {
      return { response: syncJson({ error: 'Cross-origin Session request forbidden' }, 403) }
    }
  }
  if (!siteBound)
    return { userId: userId! }

  const env = ctx.locals.runtime?.env ?? {} as Env
  if (ctx.locals.session.role !== 'admin')
    return { response: syncJson({ error: 'forbidden' }, 403) }
  const admins = await connectDB(env).query.user.findMany({ columns: { id: true }, where: eq(user.role, 'admin'), limit: 2 })
  if (admins.length !== 1 || admins[0].id !== userId)
    return { response: syncJson({ error: 'forbidden' }, 403) }
  const { _runtime } = ctx.locals.config ?? await globalConfig(env)
  if (!_runtime?.ready || !_runtime.siteId)
    return { response: syncJson({ error: 'site_unavailable' }, 503) }
  if (site !== 'handshake' && expectedSite !== _runtime.siteId)
    return { response: syncJson({ error: 'site_mismatch' }, 409) }
  return { userId: userId!, siteId: _runtime.siteId }
}

export function attachmentPath(input: string | undefined) {
  if (!input || input.startsWith('/') || input.split('/').some(segment => !segment || segment === '.' || segment === '..'))
    return null
  return input
}

export const SYNC_ATTACHMENT_ROOT = 'sync-attachments/'

export function syncAttachmentPrefix(userId: number) {
  return `${SYNC_ATTACHMENT_ROOT}${userId}/`
}

export function syncAttachmentKey(userId: number, path: string) {
  return `${syncAttachmentPrefix(userId)}${path}`
}

export function syncFileManifest(file: {
  id: number
  path: string
  renderer: string
  sourceHash: string
  revision: number
  updatedAt: Date
  private?: boolean
}) {
  return {
    id: file.id,
    path: file.path,
    renderer: file.renderer,
    sourceHash: file.sourceHash,
    revision: file.revision,
    ...(file.private === undefined ? {} : { private: file.private }),
    updatedAt: file.updatedAt.toISOString(),
  }
}
