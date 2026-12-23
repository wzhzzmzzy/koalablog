import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core'
import type { FileRecord } from './types'
import type { AbsolutePathPrefix } from '@/lib/files/types'
import { and, asc, count, desc, eq, gt, isNotNull, isNull, or, sql } from 'drizzle-orm'
import { connectDB } from '@/db'
import { parseAbsoluteFilePath, parseAbsolutePathPrefix } from '@/lib/files/path'
import { FileInputError, readOwnedFile } from './markdown'
import { markdown } from './schema'
import { readTemplateCatalog } from './template-catalog'

// Use the shared async query interface instead of a union of adapter overloads.
export type EditorDatabase = BaseSQLiteDatabase<'async', unknown, typeof import('./schema')>

export interface EditorPrefixListing {
  prefix: AbsolutePathPrefix
  prefixes: AbsolutePathPrefix[]
  files: FileRecord[]
}

export interface EditorFileCounts {
  active: number
  trash: number
}

function ownedDirectory(input: string, userId: number) {
  const parsed = parseAbsolutePathPrefix(input)
  if (!parsed.ok)
    throw new FileInputError('invalid_path', 'Invalid editor Prefix')
  const prefix = parsed.value
  const relativePath = sql<string>`substr(${markdown.path}, length(${prefix}) + 1)`
  const separator = sql<number>`instr(${relativePath}, '/')`
  const withinPrefix = and(
    eq(markdown.userId, userId),
    isNull(markdown.deletedAt),
    sql`instr(${markdown.path}, ${prefix}) = 1`,
    sql`length(${relativePath}) > 0`,
  )
  return { prefix, relativePath, separator, withinPrefix }
}

/** Derive the next children in D1, so descendant records never enter the Worker. */
export async function readEditorPrefix(env: Env, input: string, userId: number): Promise<EditorPrefixListing> {
  const { prefix, relativePath, separator, withinPrefix } = ownedDirectory(input, userId)
  const database: EditorDatabase = connectDB(env)
  const [files, children, catalog] = await Promise.all([
    database.select().from(markdown).where(and(withinPrefix, sql`${separator} = 0`)).orderBy(desc(markdown.createdAt), asc(markdown.id)),
    database.selectDistinct({ prefix: sql<AbsolutePathPrefix>`${prefix} || substr(${relativePath}, 1, ${separator})` })
      .from(markdown)
      .where(and(withinPrefix, sql`${separator} > 0`)),
    readTemplateCatalog(env),
  ])

  const prefixes = new Set(children.map(child => child.prefix))
  if (catalog.status === 'ready') {
    for (const template of catalog.catalog.templates) {
      if (!template.prefix.startsWith(prefix) || template.prefix === prefix)
        continue
      const segment = template.prefix.slice(prefix.length).split('/')[0]
      if (segment)
        prefixes.add(`${prefix}${segment}/` as AbsolutePathPrefix)
    }
  }
  return { prefix, prefixes: [...prefixes].sort(), files }
}

/** Read metadata for one page without loading article bodies or template directories. */
export async function readFileDirectoryPage(env: Env, userId: number, input: string, cursor: string, limit: number, foldersFirst = false) {
  const { prefix, relativePath, separator, withinPrefix } = ownedDirectory(input, userId)
  if (cursor && !cursor.startsWith(prefix))
    throw new FileInputError('invalid_path', 'Cursor outside directory')
  type Entry = Pick<FileRecord, 'id' | 'path' | 'renderer' | 'private' | 'revision' | 'sourceHash'>
  // Directory paths end in "/". Keep the path cursor valid across the group boundary.
  const group = sql`substr(child, -1) != '/'`
  const afterCursor = foldersFirst && cursor
    ? sql`(${group}, child) > (${cursor.endsWith('/') ? 0 : 1}, ${cursor})`
    : sql`child > ${cursor}`
  const order = foldersFirst ? sql`${group}, child` : sql`child`
  const rows = await connectDB(env).all<Entry & { child: string }>(sql`
    WITH children AS (
      SELECT DISTINCT CASE WHEN ${separator} = 0 THEN ${markdown.path}
        ELSE ${prefix} || substr(${relativePath}, 1, ${separator}) END AS child
      FROM ${markdown} WHERE ${withinPrefix}
    )
    SELECT child, m.id, m.path, m.private, m.renderer, m.revision, m.sourceHash FROM children
    LEFT JOIN markdown m ON m.path = child AND m.deletedAt IS NULL AND m.userId = ${userId}
    WHERE ${afterCursor} ORDER BY ${order} LIMIT ${limit + 1}
  `)
  const entries = rows.slice(0, limit).map(({ child, ...file }) => file.id == null
    ? { kind: 'directory' as const, path: child }
    : { kind: 'file' as const, ...file, private: Boolean(file.private) })
  return { entries, nextCursor: rows.length > limit ? entries[entries.length - 1].path : null }
}

/** Search saved Source in SQLite/D1. Only bounded excerpts cross the database boundary. */
export async function searchOwnedFiles(env: Env, userId: number, query: string, input: string, cursor: string, limit: number) {
  const { prefix, withinPrefix } = ownedDirectory(input, userId)
  if (cursor && (!cursor.startsWith(prefix) || !parseAbsoluteFilePath(cursor).ok))
    throw new FileInputError('invalid_path', 'Invalid search cursor')

  // instr treats %, _ and quotes literally. SQLite counts characters for both instr and substr.
  const position = sql<number>`instr(lower(${markdown.content}), lower(${query}))`
  const database: EditorDatabase = connectDB(env)
  const rows = await database.select({
    id: markdown.id,
    path: markdown.path,
    renderer: markdown.renderer,
    private: markdown.private,
    revision: markdown.revision,
    snippet: sql<string | null>`CASE WHEN ${position} > 0
      THEN substr(${markdown.content}, max(1, ${position} - 60), length(${query}) + 120) END`,
  }).from(markdown).where(and(
    withinPrefix,
    gt(markdown.path, cursor),
    or(sql`instr(lower(${markdown.path}), lower(${query})) > 0`, sql`${position} > 0`),
  )).orderBy(asc(markdown.path)).limit(limit + 1)

  const matches = rows.slice(0, limit)
  return { matches, nextCursor: rows.length > limit ? matches[limit - 1].path : null }
}

export async function readEditorCounts(env: Env, userId: number): Promise<EditorFileCounts> {
  const database: EditorDatabase = connectDB(env)
  const [result] = await database.select({
    total: count(),
    active: sql<number>`coalesce(sum(case when ${markdown.deletedAt} is null then 1 else 0 end), 0)`,
  }).from(markdown).where(eq(markdown.userId, userId))
  return { active: result.active, trash: result.total - result.active }
}

/** An explicit File URL may address one unloaded File, including a recycled ID. */
export async function readEditorFile(env: Env, target: { id: number } | { path: string }, userId: number) {
  if ('id' in target) {
    return Number.isSafeInteger(target.id) && target.id > 0
      ? await readOwnedFile(env, target, userId, { includeTrash: true }) ?? null
      : null
  }
  const parsed = parseAbsoluteFilePath(target.path)
  return parsed.ok ? await readOwnedFile(env, { path: parsed.value }, userId) ?? null : null
}

export function readEditorTrash(env: Env, userId: number) {
  return connectDB(env).query.markdown.findMany({
    where: and(eq(markdown.userId, userId), isNotNull(markdown.deletedAt)),
    orderBy: [desc(markdown.deletedAt), desc(markdown.id)],
  })
}
