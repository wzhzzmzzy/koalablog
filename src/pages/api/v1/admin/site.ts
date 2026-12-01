import { eq } from 'drizzle-orm'
import { connectDB } from '@/db'
import { adminSite } from '@/db/schema'
import { adminJson, adminRoute } from '@/lib/admin/api'

export const GET = adminRoute(async (_ctx, { env }) => {
  const site = await connectDB(env).query.adminSite.findFirst({ where: eq(adminSite.id, 1) })
  if (!site)
    return adminJson({ error: 'site_unavailable' }, 503)
  return adminJson({ siteId: site.siteId, protocolVersion: 1, capabilities: ['files', 'operations'] })
})
