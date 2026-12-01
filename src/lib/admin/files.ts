import type { APIContext } from 'astro'
import type { AdminClient } from './api'
import { z } from 'zod'
import { writeAdminFile } from '@/db/admin-files'
import { adminJson } from './api'

const revision = z.number().int().positive().safe()
const create = z.object({ path: z.string(), renderer: z.enum(['markdown', 'svelte']), content: z.string() }).strict()
const save = z.object({ content: z.string(), baseRevision: revision }).strict()
const rename = z.object({ path: z.string(), baseRevision: revision }).strict()

export function fileId(value?: string) {
  return value && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null
}

export function operationKey(value?: string | null) {
  return z.string().uuid().safeParse(value).success ? value!.toLowerCase() : null
}

export async function writeFileResponse(ctx: APIContext, client: AdminClient, method: 'create' | 'save' | 'rename') {
  const operationId = operationKey(ctx.request.headers.get('Idempotency-Key'))
  if (!operationId)
    return adminJson({ error: 'invalid_operation_id' }, 400)
  const id = fileId(ctx.params.id)
  if (method !== 'create' && id === null)
    return adminJson({ error: 'not_found' }, 404)
  const body: unknown = await ctx.request.json().catch(() => null)
  const parsed = method === 'create'
    ? create.transform(value => ({ kind: 'create' as const, ...value })).safeParse(body)
    : method === 'save'
      ? save.transform(value => ({ kind: 'save' as const, id: id!, ...value })).safeParse(body)
      : rename.transform(value => ({ kind: 'rename' as const, id: id!, ...value })).safeParse(body)
  if (!parsed.success)
    return adminJson({ error: 'invalid_file_input' }, 400)
  const result = await writeAdminFile(client, operationId, parsed.data)
  if ('error' in result)
    return adminJson(result, result.error === 'not_found' ? 404 : 409)
  return adminJson({ file: result.file, operationId })
}
