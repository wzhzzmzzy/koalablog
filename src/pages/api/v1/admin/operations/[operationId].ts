import { readReceipt } from '@/db/admin-files'
import { adminJson, adminRoute } from '@/lib/admin/api'
import { operationKey } from '@/lib/admin/files'

export const GET = adminRoute(async ({ params }, client) => {
  const operationId = operationKey(params.operationId)
  const receipt = operationId && await readReceipt(client, operationId)
  return receipt && receipt.file
    ? adminJson({ operationId, file: receipt.file })
    : adminJson({ error: 'receipt_unavailable' }, 404)
})
