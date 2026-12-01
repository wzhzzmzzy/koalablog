import { randomUUID } from 'node:crypto'
import { unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createClient } from '@libsql/client'
import { afterEach, beforeEach, vi } from 'vitest'
import baseline from '../../../migrations/0000_init.sql?raw'
import users from '../../../migrations/0002_user.sql?raw'
import admin from '../../../migrations/0004_admin_files.sql?raw'
import { adminContract } from './admin-contract'

let path: string
const records = new Map<string, unknown>()
const sessionKv = { get: async (k: string) => records.get(k), set: async (k: string, v: unknown) => records.set(k, v), delete: async (k: string) => records.delete(k), list: async (prefix: string) => [...records.keys()].filter(k => k.startsWith(prefix)) }
beforeEach(async () => {
  path = join(tmpdir(), `koala-admin-${randomUUID()}.db`)
  vi.stubEnv('SQLITE_URL', `file:${path}`)
  const db = createClient({ url: `file:${path}` })
  await db.executeMultiple([baseline, users, admin].join('\n'))
  db.close()
})
afterEach(async () => {
  vi.unstubAllEnvs()
  records.clear()
  await unlink(path)
})
adminContract({ sessionKv } as unknown as Env)
