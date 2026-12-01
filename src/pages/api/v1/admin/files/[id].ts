import { fileMetadata } from '@/db/admin-files'
import { readActiveByIdForOwner } from '@/db/markdown'
import { adminJson, adminRoute } from '@/lib/admin/api'
import { fileId, writeFileResponse } from '@/lib/admin/files'

export const GET = adminRoute(async ({ params }, { env, userId }) => {
  const id = fileId(params.id)
  const file = id === null ? undefined : await readActiveByIdForOwner(env, id, userId)
  return file ? adminJson({ file: { ...fileMetadata(file), content: file.content } }) : adminJson({ error: 'not_found' }, 404)
})

export const PUT = adminRoute((ctx, client) => writeFileResponse(ctx, client, 'save'))
export const PATCH = adminRoute((ctx, client) => writeFileResponse(ctx, client, 'rename'))
