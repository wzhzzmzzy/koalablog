import type { APIContext } from 'astro'
import type { AdminClient } from './api'
import { z } from 'zod'
import { fileMetadata, renameAdminFile } from '@/db/admin-files'
import { readActiveByIdForOwner, saveSyncedFile } from '@/db/markdown'
import { adminJson } from './api'

const revision = z.number().int().positive().safe()
const create = z.object({ path: z.string(), renderer: z.enum(['markdown', 'svelte']), content: z.string() }).strict()
const save = z.object({ content: z.string(), baseRevision: revision }).strict()
const rename = z.object({ path: z.string(), baseRevision: revision }).strict()

export function fileId(value?: string) {
  return value && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null
}

export async function writeFileResponse(ctx: APIContext, client: AdminClient, method: 'create' | 'save' | 'rename') {
  const { env, userId } = client
  const body: unknown = await ctx.request.json().catch(() => null)
  const id = fileId(ctx.params.id)
  if (method !== 'create' && id === null)
    return adminJson({ error: 'not_found' }, 404)
  if (method === 'rename') {
    const parsed = rename.safeParse(body)
    if (!parsed.success)
      return adminJson({ error: 'invalid_file_input' }, 400)
    const result = await renameAdminFile(client, id!, parsed.data.baseRevision, parsed.data.path)
    return adminJson(result, result.error === 'not_found' ? 404 : result.error ? 409 : 200)
  }
  const parsed = method === 'create'
    ? create.transform(value => ({ kind: 'create' as const, ...value })).safeParse(body)
    : save.transform(value => ({ kind: 'save' as const, ...value })).safeParse(body)
  if (!parsed.success)
    return adminJson({ error: 'invalid_file_input' }, 400)
  const input = parsed.data
  const current = method === 'save' ? await readActiveByIdForOwner(env, id!, userId) : undefined
  if (input.kind === 'save' && !current)
    return adminJson({ error: 'not_found' }, 404)
  const result = await saveSyncedFile(env, input.kind === 'create'
    ? { ...input, id: 0, userId, private: true, baseRevision: 0 }
    : { id: id!, userId, path: current!.path, renderer: current!.renderer, private: current!.private, content: input.content, baseRevision: input.baseRevision })
  if (result.status === 'saved')
    return adminJson({ file: { ...fileMetadata(result.file), content: result.file.content } })
  if (result.status === 'conflict')
    return adminJson({ error: 'source_conflict', file: fileMetadata(result.current) }, 409)
  return adminJson({ error: result.status }, result.status === 'not_found' ? 404 : 409)
}
