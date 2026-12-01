import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core'
import type { AdminClient } from '@/lib/admin/api'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { deriveTitle, parseAbsolutePathPrefix } from '@/lib/files/path'
import { connectDB } from '.'
import { FileInputError, isActivePathConstraintError, requiredPath } from './markdown'
import { markdown } from './schema'

type Metadata = Pick<typeof markdown.$inferSelect, 'id' | 'path' | 'private' | 'renderer' | 'revision' | 'sourceHash'>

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

export async function adminFileAtPath({ env, userId }: AdminClient, path: string) {
  const file = await connectDB(env).query.markdown.findFirst({
    columns: { id: true, path: true, private: true, renderer: true, revision: true, sourceHash: true },
    where: and(eq(markdown.path, requiredPath(path)), eq(markdown.userId, userId), isNull(markdown.deletedAt)),
  })
  return file && fileMetadata(file)
}

export async function renameAdminFile({ env, userId }: AdminClient, id: number, baseRevision: number, destination: string) {
  const db: BaseSQLiteDatabase<'async', unknown, typeof import('./schema')> = connectDB(env)
  const path = requiredPath(destination)
  const where = and(eq(markdown.id, id), eq(markdown.userId, userId), isNull(markdown.deletedAt))
  try {
    const [file] = await db.update(markdown)
      .set({ path, title: deriveTitle(path), updatedAt: new Date(), revision: sql`${markdown.revision} + 1` })
      .where(and(where, eq(markdown.revision, baseRevision)))
      .returning({ id: markdown.id, path: markdown.path, private: markdown.private, renderer: markdown.renderer, revision: markdown.revision, sourceHash: markdown.sourceHash })
    if (file)
      return { file }
  }
  catch (error) {
    if (isActivePathConstraintError(error))
      return { error: 'path_conflict' as const }
    throw error
  }
  const current = await db.query.markdown.findFirst({
    columns: { id: true, path: true, private: true, renderer: true, revision: true, sourceHash: true },
    where,
  })
  return current ? { error: 'source_conflict' as const, file: current } : { error: 'not_found' as const }
}
