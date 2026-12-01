import { adminRoute } from '@/lib/admin/api'
import { GET as readAttachment, PUT as uploadAttachment } from '@/pages/api/sync/attachments/[...path]'

export const GET = adminRoute(async ctx => readAttachment(ctx))
export const PUT = adminRoute(async ctx => uploadAttachment(ctx))
