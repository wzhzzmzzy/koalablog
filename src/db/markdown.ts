import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core'
import type { PreparedMarkdownSource } from '@/lib/files/analysis'
import type { AbsoluteFilePath, AbsolutePathPrefix, RendererMode } from '@/lib/files/types'
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm'
import { classifySource, deriveTitle, parseAbsoluteFilePath, parseAbsolutePathPrefix } from '@/lib/files/path'
import { calculateSourceHash } from '@/lib/files/source-hash'
import { encodeStoredTags } from '@/lib/files/stored-tags'
import { RENDERER_MODE } from '@/lib/files/types'
import { connectDB, MarkdownSource } from '.'
import { markdown } from './schema'

export interface SaveFileInput {
  id: number
  path: string
  renderer: RendererMode
  content: string
  private: boolean
  baseRevision: number
  userId?: number
}

export async function readOwnedFilePaths(env: Env, ownerId: number) {
  const database: BaseSQLiteDatabase<'async', unknown, typeof import('./schema')> = connectDB(env)
  const files = await database.select({ path: markdown.path }).from(markdown).where(and(
    eq(markdown.userId, ownerId),
    isNull(markdown.deletedAt),
  ))
  return files.map(file => file.path)
}

export interface BatchFileInput {
  path: string
  renderer: RendererMode
  content: string
  private?: boolean
  createdAt?: Date
  updatedAt?: Date
  deletedAt?: Date
  userId: number
}

export interface PathPrefixFileEntry {
  path: string
  updatedAt: Date
}

export interface PathPrefixListing {
  files: PathPrefixFileEntry[]
  prefixes: AbsolutePathPrefix[]
}

export type SaveFileResult =
  | { status: 'saved', file: typeof markdown.$inferSelect, warnings: PreparedMarkdownSource['warnings'] }
  | { status: 'conflict', current: typeof markdown.$inferSelect }
  | { status: 'path_conflict', path: AbsoluteFilePath }
  | { status: 'not_found' }

export class FileInputError extends Error {
  constructor(
    public readonly code: 'invalid_path',
    message: string,
  ) {
    super(message)
    this.name = 'FileInputError'
  }
}

function requiredPath(input: string): AbsoluteFilePath {
  const parsed = parseAbsoluteFilePath(input)
  if (!parsed.ok)
    throw new FileInputError('invalid_path', `Invalid File Path: ${parsed.error.code}`)
  return parsed.value
}

async function baseValues(path: AbsoluteFilePath, renderer: RendererMode, content: string) {
  const prepared = renderer === RENDERER_MODE.Markdown
    ? (await import('@/lib/files/analysis')).prepareMarkdownSource(content)
    : { content, tags: [], outgoingPaths: [], warnings: [] }
  return {
    values: {
      path,
      title: deriveTitle(path),
      renderer,
      content: prepared.content,
      sourceHash: await calculateSourceHash(renderer, prepared.content),
      tags: encodeStoredTags(prepared.tags),
      outgoing_links: JSON.stringify(prepared.outgoingPaths),
    },
    warnings: prepared.warnings,
  }
}

async function insertValues(input: BatchFileInput) {
  const path = requiredPath(input.path)
  const prepared = await baseValues(path, input.renderer, input.content)
  return {
    ...prepared.values,
    source: classifySource(path),
    private: input.private ?? false,
    createdAt: input.createdAt,
    updatedAt: input.updatedAt,
    deletedAt: input.deletedAt,
    userId: input.userId,
  }
}

async function replaceRendererFile(
  env: Env,
  input: SaveFileInput,
  values: Awaited<ReturnType<typeof baseValues>>['values'] & { private: boolean, updatedAt: Date },
  warnings: PreparedMarkdownSource['warnings'],
  ownerScoped: boolean,
): Promise<SaveFileResult> {
  const replacedAt = new Date()
  const db = connectDB(env)
  const ownerFilter = ownerScoped && input.userId !== undefined ? eq(markdown.userId, input.userId) : undefined
  const trashPrevious = db.update(markdown).set({
    deletedAt: replacedAt,
    updatedAt: replacedAt,
    revision: sql`${markdown.revision} + 1`,
  }).where(and(
    eq(markdown.id, input.id),
    eq(markdown.revision, input.baseRevision),
    isNull(markdown.deletedAt),
    ownerFilter,
  )).returning()
  const createReplacement = db.insert(markdown).select(sql`
    SELECT
      NULL, ${classifySource(values.path)}, ${values.path}, ${values.title},
      ${values.renderer}, ${values.content}, ${values.sourceHash}, ${values.tags},
      NULL, ${values.outgoing_links}, ${values.private ? 1 : 0}, 1,
      unixepoch(), unixepoch(), NULL, ${markdown.userId}
    FROM ${markdown}
    WHERE ${and(
      eq(markdown.id, input.id),
      eq(markdown.revision, input.baseRevision + 1),
      eq(markdown.deletedAt, replacedAt),
      ownerFilter,
    )}
  `).returning()

  try {
    const [trashed, created] = await db.batch([trashPrevious, createReplacement])
    const file = created[0]
    if (trashed.length > 0 && file)
      return { status: 'saved', file, warnings }
  }
  catch (error) {
    if (isActivePathConstraintError(error))
      return { status: 'path_conflict', path: values.path }
    throw error
  }

  const current = await readAnyById(env, input.id)
  if (ownerScoped && input.userId !== undefined && current?.userId !== input.userId)
    return { status: 'not_found' }
  return current ? { status: 'conflict', current } : { status: 'not_found' }
}

export async function add(env: Env, input: BatchFileInput) {
  return connectDB(env).insert(markdown).values(await insertValues(input)).returning()
}

export async function batchAdd(env: Env, files: BatchFileInput[]) {
  if (files.length === 0)
    return []
  return connectDB(env).insert(markdown).values(await Promise.all(files.map(insertValues))).returning()
}

async function saveSourceFile(env: Env, input: SaveFileInput, ownerScoped: boolean): Promise<SaveFileResult> {
  const path = requiredPath(input.path)
  const prepared = await baseValues(path, input.renderer, input.content)
  const values = {
    ...prepared.values,
    private: input.private,
    updatedAt: new Date(),
  }
  const db = connectDB(env)

  if (input.id === 0) {
    if (input.baseRevision !== 0)
      return { status: 'not_found' }
    try {
      const [file] = await db.insert(markdown).values({ ...values, source: classifySource(path), userId: input.userId }).returning()
      return { status: 'saved', file, warnings: prepared.warnings }
    }
    catch (error) {
      if (isActivePathConstraintError(error))
        return { status: 'path_conflict', path: values.path }
      throw error
    }
  }

  const currentBeforeSave = await readAnyById(env, input.id)
  if (!currentBeforeSave || (ownerScoped && input.userId !== undefined && currentBeforeSave.userId !== input.userId))
    return { status: 'not_found' }
  if (currentBeforeSave.revision !== input.baseRevision || currentBeforeSave.deletedAt)
    return { status: 'conflict', current: currentBeforeSave }
  if (currentBeforeSave.renderer !== input.renderer)
    return replaceRendererFile(env, input, values, prepared.warnings, ownerScoped)

  let file: typeof markdown.$inferSelect | undefined
  try {
    const updated = await db.update(markdown).set({
      ...values,
      revision: sql`${markdown.revision} + 1`,
    }).where(and(
      eq(markdown.id, input.id),
      eq(markdown.revision, input.baseRevision),
      isNull(markdown.deletedAt),
      ownerScoped && input.userId !== undefined ? eq(markdown.userId, input.userId) : undefined,
    )).returning()
    file = updated[0]
  }
  catch (error) {
    if (isActivePathConstraintError(error))
      return { status: 'path_conflict', path: values.path }
    throw error
  }
  if (file)
    return { status: 'saved', file, warnings: prepared.warnings }

  const current = await readAnyById(env, input.id)
  if (ownerScoped && input.userId !== undefined && current?.userId !== input.userId)
    return { status: 'not_found' }
  return current ? { status: 'conflict', current } : { status: 'not_found' }
}

export function saveFile(env: Env, input: SaveFileInput) {
  return saveSourceFile(env, input, false)
}

export function saveSyncedFile(env: Env, input: SaveFileInput) {
  return saveSourceFile(env, input, true)
}

export async function updatePrivate(
  env: Env,
  id: number,
  privated: boolean,
  baseRevision: number,
): Promise<SaveFileResult> {
  const [file] = await connectDB(env).update(markdown).set({
    private: privated,
    revision: sql`${markdown.revision} + 1`,
    updatedAt: new Date(),
  }).where(and(
    eq(markdown.id, id),
    eq(markdown.revision, baseRevision),
    isNull(markdown.deletedAt),
  )).returning()
  if (file)
    return { status: 'saved', file, warnings: [] }

  const current = await readAnyById(env, id)
  return current ? { status: 'conflict', current } : { status: 'not_found' }
}

export async function trash(env: Env, id: number) {
  const [file] = await connectDB(env).update(markdown).set({
    deletedAt: new Date(),
    updatedAt: new Date(),
    revision: sql`${markdown.revision} + 1`,
  }).where(and(eq(markdown.id, id), isNull(markdown.deletedAt))).returning()

  return file
    ? { status: 'trashed' as const, file }
    : { status: 'not_found' as const }
}

function restoredIdentity(path: string, suffix: number) {
  const restoredPath = `${path}-restored${suffix === 1 ? '' : `-${suffix}`}`
  const parsed = requiredPath(restoredPath)
  return { path: parsed, title: deriveTitle(parsed) }
}

async function nextRestoredIdentity(env: Env, path: string) {
  const db = connectDB(env)
  for (let suffix = 1; ; suffix++) {
    const candidate = restoredIdentity(path, suffix)
    const occupied = await db.query.markdown.findFirst({
      columns: { id: true },
      where: and(isNull(markdown.deletedAt), eq(markdown.path, candidate.path)),
    })
    if (!occupied)
      return candidate
  }
}

export function isActivePathConstraintError(error: unknown) {
  const seen = new Set<Error>()
  while (error instanceof Error && !seen.has(error)) {
    seen.add(error)
    // Drizzle includes query parameters in its message; inspect the database cause.
    if (error.cause instanceof Error) {
      error = error.cause
      continue
    }
    return /UNIQUE constraint failed:\s*markdown\.path\b/.test(error.message)
  }
  return false
}

export async function restore(env: Env, id: number, renameOnConflict = false) {
  const file = await readAnyById(env, id)
  if (!file)
    return { status: 'not_found' as const }
  if (!file.deletedAt)
    return { status: 'restored' as const, file }

  const parsedPath = parseAbsoluteFilePath(file.path)
  if (!parsedPath.ok)
    return { status: 'invalid_path' as const, path: file.path }
  const canonicalIdentity = {
    path: parsedPath.value,
    title: deriveTitle(parsedPath.value),
    source: file.source,
  }

  const db = connectDB(env)
  const conflict = await db.query.markdown.findFirst({
    columns: { id: true },
    where: and(isNull(markdown.deletedAt), eq(markdown.path, canonicalIdentity.path)),
  })
  if (!conflict) {
    try {
      const [restored] = await db.update(markdown).set({
        ...canonicalIdentity,
        deletedAt: null,
        updatedAt: new Date(),
        revision: sql`${markdown.revision} + 1`,
      }).where(and(eq(markdown.id, id), isNotNull(markdown.deletedAt))).returning()
      if (restored)
        return { status: 'restored' as const, file: restored }
    }
    catch (error) {
      if (!isActivePathConstraintError(error))
        throw error
    }
  }

  if (!renameOnConflict) {
    const suggestion = await nextRestoredIdentity(env, canonicalIdentity.path)
    return {
      status: 'conflict' as const,
      suggestedPath: suggestion.path,
      suggestedTitle: suggestion.title,
    }
  }

  while (true) {
    const candidate = await nextRestoredIdentity(env, canonicalIdentity.path)
    try {
      const [restored] = await db.update(markdown).set({
        ...candidate,
        source: file.source,
        deletedAt: null,
        updatedAt: new Date(),
        revision: sql`${markdown.revision} + 1`,
      }).where(and(eq(markdown.id, id), isNotNull(markdown.deletedAt))).returning()
      return restored
        ? { status: 'restored' as const, file: restored }
        : { status: 'not_found' as const }
    }
    catch (error) {
      if (!isActivePathConstraintError(error))
        throw error
    }
  }
}

export async function purge(env: Env, id: number) {
  const [file] = await connectDB(env).delete(markdown).where(and(eq(markdown.id, id), isNotNull(markdown.deletedAt))).returning()
  return file ? { status: 'purged' as const } : { status: 'not_found' as const }
}

export async function emptyTrash(env: Env, userId?: number) {
  const files = await connectDB(env).delete(markdown).where(and(
    isNotNull(markdown.deletedAt),
    userId ? eq(markdown.userId, userId) : undefined,
  )).returning()
  return { status: 'purged' as const, count: files.length }
}

export async function batchTrashByPaths(env: Env, paths: string[]) {
  if (paths.length === 0)
    return []
  const canonicalPaths = paths.map(path => requiredPath(path))
  const db = connectDB(env)
  const records = await db.query.markdown.findMany({
    columns: { id: true, path: true },
    where: and(inArray(markdown.path, canonicalPaths), isNull(markdown.deletedAt)),
  })
  if (records.length === 0)
    return canonicalPaths.map(path => ({ status: 'not_found' as const, path }))

  const trashedAt = new Date()
  const files = await db.update(markdown).set({
    deletedAt: trashedAt,
    updatedAt: trashedAt,
    revision: sql`${markdown.revision} + 1`,
  }).where(and(
    inArray(markdown.id, records.map(record => record.id)),
    isNull(markdown.deletedAt),
  )).returning()
  const byPath = new Map(files.map(file => [file.path, file]))
  const reportedPaths = new Set<string>()

  return canonicalPaths.map((path) => {
    const file = byPath.get(path)
    if (!file || reportedPaths.has(path))
      return { status: 'not_found' as const, path }
    reportedPaths.add(path)
    return { status: 'trashed' as const, path, file }
  })
}

export function readList(
  env: Env,
  source: MarkdownSource,
  tag?: string,
  options: { ownerId?: number, year?: number } = {},
) {
  const { ownerId, year } = options
  const filters = [
    eq(markdown.source, source),
    isNull(markdown.deletedAt),
    source === MarkdownSource.Memo
      ? sql`${markdown.path} <> '/data' AND instr(${markdown.path}, '/data/') <> 1`
      : null,
    tag
      ? sql`(
          (json_valid(${markdown.tags}) = 1 AND json_type(${markdown.tags}) = 'array'
            AND EXISTS (SELECT 1 FROM json_each(${markdown.tags}) WHERE json_each.value = ${tag}))
          OR
          (json_valid(${markdown.tags}) = 0
            AND substr(ltrim(coalesce(${markdown.tags}, '')), 1, 1) NOT IN ('[', '{', '"')
            AND instr(',' || replace(coalesce(${markdown.tags}, ''), ', ', ',') || ',', ',' || ${tag} || ',') > 0)
        )`
      : null,
    ownerId
      ? or(eq(markdown.private, false), eq(markdown.userId, ownerId))
      : eq(markdown.private, false),
    year ? sql`strftime('%Y', ${markdown.createdAt}, 'unixepoch') = ${String(year)}` : null,
  ].filter(filter => !!filter)
  return connectDB(env).query.markdown.findMany({
    where: and(...filters),
    orderBy: desc(markdown.createdAt),
  })
}

export function read(env: Env, source: MarkdownSource, path: string) {
  return connectDB(env).query.markdown.findFirst({
    where: and(
      eq(markdown.source, source),
      eq(markdown.path, requiredPath(path)),
      isNull(markdown.deletedAt),
    ),
  })
}

export function readByPath(env: Env, path: string) {
  return connectDB(env).query.markdown.findFirst({
    where: and(
      eq(markdown.path, requiredPath(path)),
      isNull(markdown.deletedAt),
    ),
  })
}

export function readById(env: Env, id: number) {
  return connectDB(env).query.markdown.findFirst({
    where: and(eq(markdown.id, id), isNull(markdown.deletedAt)),
  })
}

export function readAnyById(env: Env, id: number) {
  return connectDB(env).query.markdown.findFirst({ where: eq(markdown.id, id) })
}

export function readTrash(env: Env, userId?: number) {
  return connectDB(env).query.markdown.findMany({
    where: and(isNotNull(markdown.deletedAt), userId ? eq(markdown.userId, userId) : undefined),
    orderBy: [desc(markdown.deletedAt), desc(markdown.id)],
  })
}

export function readAll(env: Env, source: MarkdownSource, userId?: number) {
  return connectDB(env).query.markdown.findMany({
    where: and(eq(markdown.source, source), isNull(markdown.deletedAt), userId ? eq(markdown.userId, userId) : undefined),
    orderBy: desc(markdown.createdAt),
  })
}

export function readActiveByOwner(env: Env, userId: number) {
  return connectDB(env).query.markdown.findMany({
    where: and(eq(markdown.userId, userId), isNull(markdown.deletedAt)),
    orderBy: desc(markdown.updatedAt),
  })
}

export function readAllMetadata(env: Env, source: MarkdownSource) {
  return connectDB(env).query.markdown.findMany({
    columns: { id: true, path: true, title: true, renderer: true, sourceHash: true, revision: true },
    where: and(eq(markdown.source, source), isNull(markdown.deletedAt)),
    orderBy: desc(markdown.createdAt),
  })
}

export function readActiveMetadataByOwner(env: Env, userId: number) {
  return connectDB(env).query.markdown.findMany({
    columns: { id: true, path: true, renderer: true, sourceHash: true, revision: true, updatedAt: true },
    where: and(eq(markdown.userId, userId), isNull(markdown.deletedAt)),
    orderBy: desc(markdown.updatedAt),
  })
}

function ownedFileFilter(target: { id: number } | { path: string }, userId: number, includeTrash = false) {
  return and(
    'id' in target ? eq(markdown.id, target.id) : eq(markdown.path, target.path),
    eq(markdown.userId, userId),
    includeTrash ? undefined : isNull(markdown.deletedAt),
  )
}

export function readOwnedFile(env: Env, target: { id: number } | { path: string }, userId: number, { includeTrash = false } = {}) {
  return connectDB(env).query.markdown.findFirst({ where: ownedFileFilter(target, userId, includeTrash) })
}

export function readActiveByIdForOwner(env: Env, id: number, userId: number) {
  return readOwnedFile(env, { id }, userId)
}

const fileMetadata = {
  id: markdown.id,
  path: markdown.path,
  private: markdown.private,
  renderer: markdown.renderer,
  revision: markdown.revision,
  sourceHash: markdown.sourceHash,
  updatedAt: markdown.updatedAt,
}

export async function readOwnedPathMetadata(env: Env, path: string, userId: number) {
  const db: BaseSQLiteDatabase<'async', unknown, typeof import('./schema')> = connectDB(env)
  const [file] = await db.select(fileMetadata).from(markdown).where(ownedFileFilter({ path: requiredPath(path) }, userId)).limit(1)
  return file
}

export async function renameOwnedFile(env: Env, userId: number, id: number, baseRevision: number, destination: string) {
  const db: BaseSQLiteDatabase<'async', unknown, typeof import('./schema')> = connectDB(env)
  const path = requiredPath(destination)
  const where = ownedFileFilter({ id }, userId)
  try {
    const [file] = await db.update(markdown)
      .set({ path, title: deriveTitle(path), updatedAt: new Date(), revision: sql`${markdown.revision} + 1` })
      .where(and(where, eq(markdown.revision, baseRevision)))
      .returning(fileMetadata)
    if (file)
      return { file }
  }
  catch (error) {
    if (isActivePathConstraintError(error))
      return { error: 'path_conflict' as const }
    throw error
  }

  const [current] = await db.select(fileMetadata).from(markdown).where(where).limit(1)
  return current ? { error: 'source_conflict' as const, file: current } : { error: 'not_found' as const }
}

/** A directory is a path prefix. Move every active descendant with one SQLite statement. */
export async function moveOwnedDirectory(env: Env, userId: number, source: string, destination: string) {
  const from = parseAbsolutePathPrefix(source)
  const to = parseAbsolutePathPrefix(destination)
  if (!from.ok || !to.ok || from.value !== source || to.value !== destination
    || source === '/' || destination === '/' || destination.startsWith(source)) {
    throw new FileInputError('invalid_path', 'Invalid directory move')
  }

  const db: BaseSQLiteDatabase<'async', unknown, typeof import('./schema')> = connectDB(env)
  const withinSource = and(eq(markdown.userId, userId), isNull(markdown.deletedAt), sql`instr(${markdown.path}, ${source}) = 1`)
  const targetName = destination.slice(0, -1)
  const occupied = sql`exists (select 1 from markdown target where target.deletedAt is null
    and (target.path = ${targetName} or instr(target.path, ${destination}) = 1))`
  const files = await db.update(markdown).set({
    path: sql`${destination} || substr(${markdown.path}, length(${source}) + 1)`,
    updatedAt: new Date(),
    revision: sql`${markdown.revision} + 1`,
  }).where(and(withinSource, sql`not ${occupied}`)).returning(fileMetadata)
  if (files.length)
    return { files }
  const [remaining] = await db.select({ id: markdown.id }).from(markdown).where(withinSource).limit(1)
  return { error: remaining ? 'path_conflict' as const : 'not_found' as const }
}

export async function trashByIdForOwner(env: Env, id: number, userId: number, baseRevision: number): Promise<SaveFileResult> {
  const [file] = await connectDB(env).update(markdown).set({
    deletedAt: new Date(),
    updatedAt: new Date(),
    revision: sql`${markdown.revision} + 1`,
  }).where(and(
    eq(markdown.id, id),
    eq(markdown.userId, userId),
    eq(markdown.revision, baseRevision),
    isNull(markdown.deletedAt),
  )).returning()
  if (file)
    return { status: 'saved', file, warnings: [] }

  const current = await readAnyById(env, id)
  if (!current || current.userId !== userId)
    return { status: 'not_found' }
  return { status: 'conflict', current }
}

export function readByPrefix(env: Env, prefix: string, userId?: number, scope: 'owned' | 'public' = 'owned') {
  const parsed = parseAbsolutePathPrefix(prefix)
  if (!parsed.ok)
    throw new FileInputError('invalid_path', `Invalid Path Prefix: ${parsed.error.code}`)
  const relativePath = sql<string>`substr(${markdown.path}, length(${parsed.value}) + 1)`
  return connectDB(env).query.markdown.findMany({
    where: and(
      sql`instr(${markdown.path}, ${parsed.value}) = 1`,
      sql`length(${relativePath}) - length(replace(${relativePath}, '/', '')) = 0`,
      scope === 'public'
        ? and(isNull(markdown.deletedAt), eq(markdown.private, false))
        : userId ? eq(markdown.userId, userId) : undefined,
    ),
    orderBy: desc(markdown.createdAt),
  })
}

export async function readVisiblePathPrefix(env: Env, prefix: string, viewerId?: number): Promise<PathPrefixListing> {
  const parsed = parseAbsolutePathPrefix(prefix)
  if (!parsed.ok)
    throw new FileInputError('invalid_path', `Invalid Path Prefix: ${parsed.error.code}`)

  const descendants = await connectDB(env).query.markdown.findMany({
    columns: {
      path: true,
      updatedAt: true,
    },
    where: and(
      isNull(markdown.deletedAt),
      sql`instr(${markdown.path}, ${parsed.value}) = 1`,
      viewerId !== undefined
        ? or(eq(markdown.private, false), eq(markdown.userId, viewerId))
        : eq(markdown.private, false),
    ),
    orderBy: asc(markdown.path),
  })

  const files: PathPrefixFileEntry[] = []
  const prefixes = new Set<AbsolutePathPrefix>()

  for (const file of descendants) {
    const relativePath = file.path.slice(parsed.value.length)
    const separatorIndex = relativePath.indexOf('/')
    if (separatorIndex === -1) {
      files.push(file)
      continue
    }

    prefixes.add(`${parsed.value}${relativePath.slice(0, separatorIndex)}/` as AbsolutePathPrefix)
  }

  return {
    files,
    prefixes: [...prefixes].sort(),
  }
}

export function readAllPublic(env: Env) {
  return connectDB(env).query.markdown.findMany({
    where: and(
      or(eq(markdown.source, MarkdownSource.Memo), eq(markdown.source, MarkdownSource.Post)),
      isNull(markdown.deletedAt),
      eq(markdown.private, false),
    ),
    orderBy: desc(markdown.createdAt),
  })
}

export async function readActivePaths(env: Env, userId?: number) {
  const files = await connectDB(env).query.markdown.findMany({
    columns: { path: true },
    where: and(
      isNull(markdown.deletedAt),
      or(eq(markdown.private, false), userId ? eq(markdown.userId, userId) : undefined),
    ),
  })
  return files.map(file => file.path)
}

export function justReadAll(env: Env, userId?: number) {
  return connectDB(env).query.markdown.findMany({
    where: userId ? eq(markdown.userId, userId) : undefined,
  })
}
