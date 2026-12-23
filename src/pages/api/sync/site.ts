import type { APIRoute } from 'astro'
import { requireSyncOwner, syncJson } from '@/lib/sync/api'

export const GET: APIRoute = async (ctx) => {
  const authorization = await requireSyncOwner(ctx, { site: 'handshake' })
  if ('response' in authorization)
    return authorization.response
  return syncJson({
    siteId: authorization.siteId,
    protocolVersion: 1,
    capabilities: ['files', 'site-bound-writes', 'move-directory', 'search'],
  })
}
