import type { SvelteDependencyManifestEntry } from '../lib/svelte/contracts'
import { sql } from 'drizzle-orm'
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { RENDERER_MODE } from '../lib/files/types'

export const markdown = sqliteTable('markdown', {
  id: integer().primaryKey({ autoIncrement: true }),
  source: integer().notNull(),
  path: text().notNull(),
  title: text().notNull(),
  renderer: text({ enum: [RENDERER_MODE.Markdown, RENDERER_MODE.Svelte] }).default(RENDERER_MODE.Markdown).notNull(),
  content: text().notNull(),
  sourceHash: text().notNull(),
  // format:
  // tag1,tag2,tag3
  tags: text(),
  // JSON arrays of absolute File Paths.
  incoming_links: text(),
  outgoing_links: text(),
  private: integer({ mode: 'boolean' }).default(false).notNull(),
  revision: integer().default(1).notNull(),
  createdAt: integer({ mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
  updatedAt: integer({ mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
  deletedAt: integer({ mode: 'timestamp' }),
  userId: integer(),
}, table => [
  uniqueIndex('markdown_active_path_unique').on(table.path).where(sql`${table.deletedAt} IS NULL`),
  index('markdown_deleted_at_idx').on(table.deletedAt),
])

export const user = sqliteTable('user', {
  id: integer().primaryKey({ autoIncrement: true }),
  username: text().notNull(),
  passwordHash: text().notNull(),
  passwordSalt: text().notNull(),
  role: text({ enum: ['admin', 'member'] }).default('member').notNull(),
  createdAt: integer({ mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
  updatedAt: integer({ mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
}, table => [
  uniqueIndex('user_username_unique').on(table.username),
])

export const apiToken = sqliteTable('api_token', {
  id: integer().primaryKey({ autoIncrement: true }),
  userId: integer().notNull().references(() => user.id, { onDelete: 'cascade' }),
  tokenHash: text().notNull(),
  label: text(),
  createdAt: integer({ mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
}, table => [
  uniqueIndex('api_token_hash_unique').on(table.tokenHash),
])

export const markdownRender = sqliteTable('markdown_render', {
  fileId: integer().primaryKey().references(() => markdown.id, { onDelete: 'cascade' }),
  schemaVersion: integer().notNull(),
  renderer: text({ enum: [RENDERER_MODE.Svelte] }).notNull(),
  svelteVersion: text().notNull(),
  unocssVersion: text().notNull(),
  unocssConfigHash: text().notNull(),
  sourceHash: text().notNull(),
  dependencies: text({ mode: 'json' }).$type<SvelteDependencyManifestEntry[]>().notNull(),
  artifactHash: text().notNull(),
  javascriptResourceHash: text().notNull(),
  cssResourceHash: text().notNull(),
  javascript: text().notNull(),
  css: text().notNull(),
  javascriptKey: text(),
  cssKey: text(),
  createdAt: integer({ mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer({ mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
})

export const ossAccess = sqliteTable('oss_access', {
  id: integer().primaryKey({ autoIncrement: true }),
  date: text().notNull().unique(),
  readTimes: integer().default(0),
  operateTimes: integer().default(0),
})

export const creationTemplateCatalog = sqliteTable('creation_template_catalog', {
  key: text().primaryKey(),
  schemaVersion: integer().notNull(),
  revision: integer().notNull(),
  payload: text().notNull(),
  createdAt: integer({ mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
  updatedAt: integer({ mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
})

// #if !CF_PAGES
export const blobStorage = sqliteTable('blob_storage', {
  id: integer().primaryKey({ autoIncrement: true }),
  key: text().notNull().unique(),
  contentType: text().notNull(),
  size: integer().notNull(),
  data: text({ mode: 'json' }).notNull(), // base64 encoded blob data
  metadata: text({ mode: 'json' }), // custom metadata as JSON
  uploadedAt: integer({ mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
  updatedAt: integer({ mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
})
// #endif

export const adminSite = sqliteTable('admin_site', {
  id: integer().primaryKey(),
  siteId: text().notNull(),
})

export const adminSession = sqliteTable('admin_session', {
  sessionHash: text().primaryKey(),
  userId: integer().notNull().references(() => user.id, { onDelete: 'cascade' }),
  expiresAt: integer().notNull(),
})

export const adminOperation = sqliteTable('admin_operation', {
  userId: integer().notNull().references(() => user.id, { onDelete: 'cascade' }),
  clientHash: text().notNull(),
  operationId: text().notNull(),
  requestHash: text().notNull(),
  snapshot: text(),
  expiresAt: integer().notNull(),
}, table => [
  primaryKey({ columns: [table.userId, table.clientHash, table.operationId] }),
  index('admin_operation_expiry_idx').on(table.expiresAt).where(sql`${table.snapshot} IS NOT NULL`),
])
