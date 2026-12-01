import { env } from 'cloudflare:test'
import { beforeEach } from 'vitest'
import baseline from '../../migrations/0000_init.sql?raw'
import users from '../../migrations/0002_user.sql?raw'
import admin from '../../migrations/0004_admin_files.sql?raw'
import { adminContract } from '../tests/api/admin-contract'

beforeEach(async () => {
  for (const migration of [baseline, users, admin]) {
    for (const statement of migration.split('--> statement-breakpoint').map(s => s.trim()).filter(Boolean))
      await env.DB.prepare(statement).run()
  }
})
adminContract(env)
