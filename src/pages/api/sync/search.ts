import type { APIRoute } from 'astro'
import { searchOwnedFiles } from '@/db/editor'
import { FileInputError } from '@/db/markdown'
import { requireSyncOwner, syncJson } from '@/lib/sync/api'

// Use a request body so private search phrases stay out of URL access logs.
export const POST: APIRoute = async (ctx) => {
  const auth = await requireSyncOwner(ctx, { site: 'required' })
  if ('response' in auth)
    return auth.response
  const body: unknown = await ctx.request.json().catch(() => null)
  if (!body || typeof body !== 'object')
    return syncJson({ error: 'invalid_query' }, 400)
  const { query, prefix = '/', cursor = '', limit = 20 } = body as Record<string, unknown>
  if (typeof query !== 'string' || !query.trim() || query.length > 256 || query.includes('\0'))
    return syncJson({ error: 'invalid_query' }, 400)
  if (typeof prefix !== 'string' || typeof cursor !== 'string')
    return syncJson({ error: 'invalid_path' }, 400)
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 100)
    return syncJson({ error: 'invalid_limit' }, 400)

  try {
    const env = ctx.locals.runtime?.env ?? {} as Env
    return syncJson(await searchOwnedFiles(env, auth.userId, query, prefix, cursor, limit))
  }
  catch (error) {
    if (error instanceof FileInputError)
      return syncJson({ error: error.code }, 400)
    throw error
  }
}
