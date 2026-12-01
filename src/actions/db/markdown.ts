import type { FileRecord } from '@/db/types'
import { ActionError, defineAction } from 'astro:actions'
import { z } from 'astro:schema'
import { getMarkdownSourceKey, MarkdownSource } from '@/db'
import { createFile } from '@/db/file-create'
import {
  batchAdd,
  emptyTrash as emptyTrashDB,
  justReadAll,
  purge as purgeFile,
  readAll,
  readByPrefix,
  readOwnedFilePaths,
  restore as restoreFile,
  trash as trashFile,
} from '@/db/markdown'
import { authInterceptor } from '@/lib/auth'
import { parseAbsoluteFilePath, parseAbsolutePathPrefix } from '@/lib/files/path'
import { RENDERER_MODE } from '@/lib/files/types'
import { authGuard, loginGuard, ownerGuard } from '../utils/auth'

export interface AllCollection {
  posts?: FileRecord[]
  pages?: FileRecord[]
  memos?: FileRecord[]
  wikis?: FileRecord[]
  home?: FileRecord
  nav?: FileRecord
}

export const paths = defineAction({
  handler: async (_, ctx) => {
    await loginGuard(ctx)
    return readOwnedFilePaths(ctx.locals.runtime?.env || {}, ctx.locals.session.userId!)
  },
})

export const create = defineAction({
  accept: 'json',
  input: z.object({
    targetPrefix: z.string().superRefine((prefix, ctx) => {
      const parsed = parseAbsolutePathPrefix(prefix)
      if (!parsed.ok)
        ctx.addIssue({ code: 'custom', message: `Invalid target Prefix: ${parsed.error.code}` })
    }),
  }).strict(),
  handler: async (input, ctx) => {
    await loginGuard(ctx)
    const result = await createFile(ctx.locals.runtime?.env, { ...input, userId: ctx.locals.session.userId! })
    if (result.status === 'path_conflict') {
      throw new ActionError({
        code: 'CONFLICT',
        message: JSON.stringify({ code: 'path_conflict', path: result.path }),
      })
    }
    if (result.status === 'catalog_absent') {
      throw new ActionError({
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Template Catalog is not initialized',
      })
    }
    return result.file
  },
})

export const all = defineAction({
  input: z.optional(z.object({
    source: z.enum(['all', 'post', 'memo']).default('all'),
    includeTrash: z.boolean().default(false),
  })).default({}),
  handler: async (input, ctx) => {
    await loginGuard(ctx)
    const userId = ctx.locals.session.userId ?? undefined
    if (input.source !== 'all' && !input.includeTrash) {
      const source = input.source === 'post' ? MarkdownSource.Post : MarkdownSource.Memo
      return { [getMarkdownSourceKey(source)!]: await readAll(ctx.locals.runtime?.env, source, userId) }
    }

    const files = await justReadAll(ctx.locals.runtime?.env, userId)
    return files.reduce((collection, file) => {
      if (file.deletedAt && !input.includeTrash)
        return collection
      if (input.includeTrash && !collection.recycleBin)
        collection.recycleBin = {}

      const key = getMarkdownSourceKey(file.source)
      const sourceType = (key === 'posts' || key === 'memos') ? key : null
      const singularSourceType = sourceType?.slice(0, -1)
      if (!sourceType || (input.source !== 'all' && input.source !== singularSourceType))
        return collection

      if (!collection[sourceType])
        collection[sourceType] = []
      if (file.deletedAt) {
        if (!collection.recycleBin![sourceType])
          collection.recycleBin![sourceType] = []
        collection.recycleBin![sourceType].push(file)
      }
      else {
        collection[sourceType].push(file)
      }
      return collection
    }, {} as AllCollection & { recycleBin?: AllCollection })
  },
})

export const byPrefix = defineAction({
  input: z.object({
    prefix: z.string().superRefine((prefix, ctx) => {
      const parsed = parseAbsolutePathPrefix(prefix)
      if (!parsed.ok)
        ctx.addIssue({ code: 'custom', message: `Invalid Path Prefix: ${parsed.error.code}` })
    }).default('/'),
    scope: z.enum(['owned', 'public']).default('owned'),
  }).default({ prefix: '/', scope: 'owned' }),
  handler: async ({ prefix, scope }, ctx) => {
    if (scope === 'public') {
      // Identify an optional session without requiring login. Public reads must
      // never broaden their visibility when the visitor happens to be an Owner.
      await authInterceptor(ctx)
      const viewerId = ctx.locals.session.userId
      const { publicMarkdownFields } = await import('@/lib/files/analysis')
      const files = await readByPrefix(ctx.locals.runtime?.env, prefix, undefined, 'public')
      return files.map(file => ({
        ...file,
        ...(file.renderer === RENDERER_MODE.Markdown ? publicMarkdownFields(file) : {}),
        // Incoming references can originate in private Files.
        incoming_links: null,
        userId: null,
        canEdit: viewerId != null && file.userId === viewerId,
      }))
    }
    await loginGuard(ctx)
    return readByPrefix(ctx.locals.runtime?.env, prefix, ctx.locals.session.userId ?? undefined)
  },
})

export const trash = defineAction({
  input: z.object({ id: z.number().int().positive() }),
  handler: async ({ id }, ctx) => {
    await ownerGuard(ctx, id)
    return trashFile(ctx.locals.runtime?.env || {}, id)
  },
})

export const restore = defineAction({
  input: z.object({
    id: z.number().int().positive(),
    renameOnConflict: z.boolean().default(false),
  }),
  handler: async ({ id, renameOnConflict }, ctx) => {
    await ownerGuard(ctx, id)
    return restoreFile(ctx.locals.runtime?.env || {}, id, renameOnConflict)
  },
})

export const purge = defineAction({
  input: z.object({ id: z.number().int().positive() }),
  handler: async ({ id }, ctx) => {
    await ownerGuard(ctx, id)
    return purgeFile(ctx.locals.runtime?.env || {}, id)
  },
})

export const emptyTrash = defineAction({
  handler: async (_, ctx) => {
    await loginGuard(ctx)
    return emptyTrashDB(ctx.locals.runtime?.env || {}, ctx.locals.session.userId ?? undefined)
  },
})

export const batchImport = defineAction({
  input: z.array(z.object({
    path: z.string().superRefine((path, ctx) => {
      const parsed = parseAbsoluteFilePath(path)
      if (!parsed.ok)
        ctx.addIssue({ code: 'custom', message: `Invalid File Path: ${parsed.error.code}` })
    }),
    renderer: z.enum([RENDERER_MODE.Markdown, RENDERER_MODE.Svelte]),
    content: z.string(),
  }).strict()),
  accept: 'json',
  handler: async (input, ctx) => {
    await authGuard(ctx)
    const paths = new Set<string>()
    const files = input.map((file) => {
      const parsed = parseAbsoluteFilePath(file.path)
      if (!parsed.ok) {
        throw new ActionError({
          code: 'BAD_REQUEST',
          message: `Invalid File Path: ${parsed.error.code}`,
        })
      }
      if (paths.has(parsed.value)) {
        throw new ActionError({
          code: 'BAD_REQUEST',
          message: `Duplicate imported File Path: ${parsed.value}`,
        })
      }
      paths.add(parsed.value)
      return {
        path: parsed.value,
        renderer: file.renderer,
        content: file.content,
        // Content Exchange imports are intentionally private regardless of Path.
        private: true,
        userId: ctx.locals.session.userId!,
      }
    })
    return batchAdd(ctx.locals.runtime?.env, files)
  },
})
