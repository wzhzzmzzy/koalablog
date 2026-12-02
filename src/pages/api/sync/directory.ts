import type { APIRoute } from 'astro'
import { FileInputError, moveOwnedDirectory } from '@/db/markdown'
import { requireSyncOwner, syncFileManifest, syncJson } from '@/lib/sync/api'

export const PATCH: APIRoute = async (ctx) => {
  const auth = await requireSyncOwner(ctx, { site: 'required' })
  if ('response' in auth)
    return auth.response
  const body = await ctx.request.json().catch(() => null)
  if (typeof body?.from !== 'string' || typeof body?.to !== 'string' || Object.keys(body).length !== 2)
    return syncJson({ error: 'invalid_path' }, 400)
  try {
    const result = await moveOwnedDirectory(ctx.locals.runtime?.env ?? {} as Env, auth.userId, body.from, body.to)
    if (!result.files)
      return syncJson({ error: result.error }, result.error === 'path_conflict' ? 409 : 404)
    return syncJson({ files: result.files.map(syncFileManifest) })
  }
  catch (error) {
    if (error instanceof FileInputError)
      return syncJson({ error: error.code }, 400)
    throw error
  }
}
