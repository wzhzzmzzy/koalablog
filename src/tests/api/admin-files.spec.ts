import { randomUUID } from 'node:crypto'
import { unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createClient } from '@libsql/client'
import { afterEach, beforeEach, vi } from 'vitest'
import baseline from '../../../migrations/0000_init.sql?raw'
import users from '../../../migrations/0002_user.sql?raw'
import { adminContract } from './admin-contract'

let path: string
const records = new Map<string, string>()
const KOALA = { get: async (k: string) => records.get(k), put: async (k: string, v: string) => records.set(k, v) }
beforeEach(async () => {
  path = join(tmpdir(), `koala-admin-${randomUUID()}.db`)
  vi.stubEnv('SQLITE_URL', `file:${path}`)
  const db = createClient({ url: `file:${path}` })
  await db.executeMultiple([baseline, users].join('\n'))
  db.close()
})
afterEach(async () => {
  vi.unstubAllEnvs()
  records.clear()
  await unlink(path)
})
adminContract({ CF_PAGES: 1, KOALA } as unknown as Env)
