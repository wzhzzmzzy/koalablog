import { adminJson, adminRoute } from '@/lib/admin/api'

export const GET = adminRoute(async (_ctx, { siteId }) => adminJson({
  siteId,
  protocolVersion: 1,
  capabilities: ['files', 'site-bound-writes'],
}), { handshake: true })
