import { adminFileAtPath, listAdminFiles } from '@/db/admin-files'
import { adminJson, adminRoute } from '@/lib/admin/api'
import { writeFileResponse } from '@/lib/admin/files'

export const GET = adminRoute(async ({ url }, client) => {
  const path = url.searchParams.get('path')
  if (path !== null) {
    const file = await adminFileAtPath(client, path)
    return file ? adminJson({ file }) : adminJson({ error: 'not_found' }, 404)
  }
  const limit = Number(url.searchParams.get('limit') ?? 100)
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200)
    return adminJson({ error: 'invalid_limit' }, 400)
  return adminJson(await listAdminFiles(client, url.searchParams.get('prefix') ?? '/', url.searchParams.get('cursor') ?? '', limit))
})

export const POST = adminRoute((ctx, client) => writeFileResponse(ctx, client, 'create'))
