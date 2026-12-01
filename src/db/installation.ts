import type { LocalConfigStorage } from '@/lib/kv'
import { eq, sql } from 'drizzle-orm'
import { globalConfig } from '@/lib/kv'
import { connectDB } from '.'
import { adminSite } from './schema'
import { ensureTemplateCatalogInitialized } from './template-catalog'
import { countUsers } from './user'
import { ensureUserMigration } from './user-migration'

export async function initializeExistingInstallation(env: Env, configStorage?: LocalConfigStorage) {
  const config = await globalConfig(env, configStorage)
  if (!config._runtime?.ready)
    throw new Error('Site is not initialized; complete onboarding instead')

  const db = connectDB(env)
  const tables = await db.all<{ name: string }>(sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('admin_site', 'admin_session', 'admin_operation')
  `)
  if (tables.length !== 3)
    throw new Error('Apply the 0004_admin_files.sql schema migration before initializing this installation')
  const site = await db.query.adminSite.findFirst({ where: eq(adminSite.id, 1) })
  if (!site?.siteId)
    throw new Error('The admin site identity is missing; verify the migration and restore the installation before continuing')

  await ensureTemplateCatalogInitialized(env)
  await ensureUserMigration(env, { configStorage })
  if (await countUsers(env) === 0)
    throw new Error('No User or legacy admin key exists; restore the installation before upgrading')
}
