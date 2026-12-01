import type { AdminClient } from '@/lib/admin/api'
import type { RendererMode } from '@/lib/files/types'
import { and, eq, isNotNull, isNull, lte, sql } from 'drizzle-orm'
import { hashApiToken } from '@/lib/auth/api-token'
import { classifySource, deriveTitle, parseAbsolutePathPrefix } from '@/lib/files/path'
import { connectDB } from '.'
import { FileInputError, isActivePathConstraintError, prepareFileValues, readActiveByIdForOwner, requiredPath } from './markdown'
import { adminOperation, markdown } from './schema'

type Metadata = Pick<typeof markdown.$inferSelect, 'id' | 'path' | 'private' | 'renderer' | 'revision' | 'sourceHash'>
type Snapshot = Metadata & { content: string }

export function fileMetadata({ id, path, private: hidden, renderer, revision, sourceHash }: Metadata): Metadata {
  return { id, path, private: hidden, renderer, revision, sourceHash }
}

export async function listAdminFiles({ env, userId }: AdminClient, requestedPrefix: string, cursor: string, limit: number) {
  const parsed = parseAbsolutePathPrefix(requestedPrefix)
  if (!parsed.ok)
    throw new FileInputError('invalid_path', 'Invalid directory prefix')
  const prefix = parsed.value
  if (cursor && !cursor.startsWith(prefix))
    throw new FileInputError('invalid_path', 'Cursor outside directory')
  const rows = await connectDB(env).all<Metadata & { child: string }>(sql`
    WITH descendants AS (
      SELECT path, substr(path, length(${prefix}) + 1) AS suffix
      FROM markdown WHERE userId = ${userId} AND deletedAt IS NULL AND instr(path, ${prefix}) = 1
    ), children AS (
      SELECT DISTINCT CASE WHEN instr(suffix, '/') = 0 THEN path
        ELSE ${prefix} || substr(suffix, 1, instr(suffix, '/')) END AS child
      FROM descendants
    )
    SELECT child, m.id, m.path, m.private, m.renderer, m.revision, m.sourceHash FROM children
    LEFT JOIN markdown m ON m.path = child AND m.deletedAt IS NULL AND m.userId = ${userId}
    WHERE child > ${cursor} ORDER BY child LIMIT ${limit + 1}
  `)
  const entries = rows.slice(0, limit).map(row => row.id == null
    ? { kind: 'directory' as const, path: row.child }
    : { kind: 'file' as const, ...fileMetadata({ ...row, private: Boolean(row.private) }) })
  return { entries, nextCursor: rows.length > limit ? entries[entries.length - 1].path : null }
}

export type AdminWrite =
  | { kind: 'create', path: string, renderer: RendererMode, content: string }
  | { kind: 'save', id: number, baseRevision: number, content: string }
  | { kind: 'rename', id: number, baseRevision: number, path: string }

const RECEIPT_TTL_MS = 7 * 24 * 60 * 60 * 1000

function operationKey(client: AdminClient, operationId: string) {
  return and(eq(adminOperation.userId, client.userId), eq(adminOperation.clientHash, client.clientHash), eq(adminOperation.operationId, operationId))
}

export async function readReceipt(client: AdminClient, operationId: string) {
  const row = await connectDB(client.env).query.adminOperation.findFirst({ where: operationKey(client, operationId) })
  if (!row)
    return undefined
  const file: Snapshot | null = row.snapshot && row.expiresAt > Date.now() ? JSON.parse(row.snapshot) : null
  return { requestHash: row.requestHash, file }
}

type Result = { file: Snapshot } | { error: 'source_conflict', file: Metadata } | { error: 'path_conflict' | 'operation_conflict' | 'not_found' }
function replay(receipt: NonNullable<Awaited<ReturnType<typeof readReceipt>>>, requestHash: string): Result {
  return receipt.requestHash === requestHash && receipt.file ? { file: receipt.file } : { error: 'operation_conflict' }
}

export async function writeAdminFile(client: AdminClient, operationId: string, input: AdminWrite): Promise<Result> {
  const { env, userId, clientHash } = client
  const requestHash = await hashApiToken(JSON.stringify(input))
  const previous = await readReceipt(client, operationId)
  if (previous)
    return replay(previous, requestHash)
  const db = connectDB(env)
  const current = input.kind === 'create' ? undefined : await readActiveByIdForOwner(env, input.id, userId)
  // Check for a concurrently committed retry before reporting a stale revision.
  if (input.kind !== 'create' && (!current || current.revision !== input.baseRevision)) {
    const raced = await readReceipt(client, operationId)
    if (raced)
      return replay(raced, requestHash)
    return current ? { error: 'source_conflict', file: fileMetadata(current) } : { error: 'not_found' }
  }
  const path = requiredPath(input.kind === 'save' ? current!.path : input.path)
  let mutation
  if (input.kind === 'create') {
    const { values } = await prepareFileValues(path, input.renderer, input.content)
    mutation = db.insert(markdown).values({ ...values, userId, source: classifySource(path), private: true })
  }
  else {
    const values = input.kind === 'rename'
      ? { path, title: deriveTitle(path) }
      : (await prepareFileValues(path, current!.renderer, input.content)).values
    mutation = db.update(markdown).set({ ...values, updatedAt: new Date(), revision: sql`revision + 1` }).where(and(
      eq(markdown.id, input.id),
      eq(markdown.userId, userId),
      eq(markdown.revision, input.baseRevision),
      isNull(markdown.deletedAt),
    ))
  }
  const now = Date.now()
  // Both adapters execute batch in one transaction. changes() refers to the preceding CAS.
  const receipt = db.insert(adminOperation).select(sql`
    SELECT ${userId}, ${clientHash}, ${operationId}, ${requestHash},
      json_object('id', id, 'path', path, 'private', json(CASE private WHEN 1 THEN 'true' ELSE 'false' END),
        'renderer', renderer, 'revision', revision, 'sourceHash', sourceHash, 'content', content), ${now + RECEIPT_TTL_MS}
    FROM markdown WHERE changes() = 1 AND id = ${input.kind === 'create' ? sql`last_insert_rowid()` : input.id}
  `)
  try {
    await db.batch([
      db.update(adminOperation).set({ snapshot: null }).where(and(isNotNull(adminOperation.snapshot), lte(adminOperation.expiresAt, now))),
      mutation,
      receipt,
    ])
  }
  catch (error) {
    // A concurrent duplicate may have hit either the File path or the receipt primary key.
    const raced = await readReceipt(client, operationId)
    if (raced)
      return replay(raced, requestHash)
    if (isActivePathConstraintError(error))
      return { error: 'path_conflict' }
    throw error
  }
  const committed = await readReceipt(client, operationId)
  if (committed)
    return replay(committed, requestHash)
  const latest = input.kind === 'create' ? undefined : await readActiveByIdForOwner(env, input.id, userId)
  return latest ? { error: 'source_conflict', file: fileMetadata(latest) } : { error: 'not_found' }
}
