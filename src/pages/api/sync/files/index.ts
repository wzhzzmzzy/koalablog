import type { APIRoute } from 'astro'
import { readFileDirectoryPage } from '@/db/editor'
import { FileInputError, readOwnedPathMetadata, saveSyncedFile } from '@/db/markdown'
import { isRendererMode, RENDERER_MODE } from '@/lib/files/types'
import { requireSyncOwner, syncFileManifest, syncJson } from '@/lib/sync/api'

function parseCreate(input: unknown) {
  if (!input || typeof input !== 'object')
    return { error: 'Request body must be an object' }
  const value = input as Record<string, unknown>
  if (Object.keys(value).some(key => !['path', 'renderer', 'content'].includes(key)))
    return { error: 'File input contains unsupported fields' }
  if (typeof value.path !== 'string' || typeof value.content !== 'string')
    return { error: 'File input requires path and content strings' }
  if (value.renderer !== undefined && !isRendererMode(value.renderer))
    return { error: 'File renderer must be markdown or svelte' }
  return { value: { path: value.path, content: value.content, renderer: value.renderer ?? RENDERER_MODE.Markdown } }
}

export const GET: APIRoute = async (ctx) => {
  const authorization = await requireSyncOwner(ctx, { site: 'required' })
  if ('response' in authorization)
    return authorization.response
  const env = ctx.locals.runtime?.env ?? {} as Env
  const path = ctx.url.searchParams.get('path')
  try {
    if (path !== null) {
      const file = await readOwnedPathMetadata(env, path, authorization.userId)
      return file ? syncJson({ file: syncFileManifest(file) }) : syncJson({ error: 'not_found' }, 404)
    }
    const limit = Number(ctx.url.searchParams.get('limit') ?? 100)
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200)
      return syncJson({ error: 'invalid_limit' }, 400)
    const params = ctx.url.searchParams
    const result = await readFileDirectoryPage(
      env,
      authorization.userId,
      params.get('prefix') ?? '/',
      params.get('cursor') ?? '',
      limit,
      params.get('order') === 'folders-first',
    )
    return syncJson(result)
  }
  catch (error) {
    if (error instanceof FileInputError)
      return syncJson({ error: error.code }, 400)
    throw error
  }
}

export const POST: APIRoute = async (ctx) => {
  const authorization = await requireSyncOwner(ctx)
  if ('response' in authorization)
    return authorization.response
  try {
    const parsed = parseCreate(await ctx.request.json())
    if ('error' in parsed)
      return syncJson({ error: parsed.error }, 400)
    const result = await saveSyncedFile(ctx.locals.runtime?.env ?? {} as Env, {
      id: 0,
      path: parsed.value.path,
      renderer: parsed.value.renderer,
      content: parsed.value.content,
      private: true,
      baseRevision: 0,
      userId: authorization.userId,
    })
    if (result.status === 'path_conflict')
      return syncJson({ error: 'path_conflict', path: result.path }, 409)
    if (result.status !== 'saved')
      return syncJson({ error: result.status }, 404)
    return syncJson({
      file: { ...syncFileManifest(result.file), content: result.file.content },
      warnings: result.warnings,
    }, 201)
  }
  catch (error) {
    if (error instanceof FileInputError)
      return syncJson({ error: error.message, code: error.code }, 400)
    return syncJson({ error: error instanceof Error ? error.message : 'Unknown error' }, 500)
  }
}
