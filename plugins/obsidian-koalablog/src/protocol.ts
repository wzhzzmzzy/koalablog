import { unflatten } from 'devalue'
import * as z from 'zod/mini'

export interface RequestOptions {
  method?: 'GET' | 'HEAD' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  siteId?: string
  json?: unknown
  body?: ArrayBuffer | string
  responseType?: 'json' | 'bytes'
  contentType?: string
  signal?: AbortSignal
}
export type Request = (route: string, options?: RequestOptions) => Promise<{ status: number, data: unknown, contentType?: string }>

export const metadata = z.object({
  id: z.int().check(z.positive()),
  path: z.string().check(z.startsWith('/')),
  renderer: z.enum(['markdown', 'svelte']),
  revision: z.int().check(z.positive()),
  private: z.optional(z.boolean()),
})
export const article = z.extend(metadata, { content: z.string() })
const entry = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('directory'), path: z.string().check(z.endsWith('/')) }),
  z.extend(metadata, { kind: z.literal('file') }),
])
export const directory = z.object({ entries: z.array(entry), nextCursor: z.nullable(z.string()) })
export const movedFiles = z.object({ files: z.array(metadata) })
export const handshake = z.object({ protocolVersion: z.literal(1), siteId: z.string().check(z.minLength(1)), capabilities: z.array(z.string()) })
export type FileMetadata = z.infer<typeof metadata>
export type Article = z.infer<typeof article>
export type Entry = z.infer<typeof entry>
export type Candidate = Pick<Article, 'path' | 'renderer' | 'content'>

export function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {}
}
export function readMetadata(data: unknown, id?: number) {
  const file = metadata.parse(record(data).file)
  if (id !== undefined && file.id !== id)
    throw new Error('站点返回了其他文章。')
  return file
}
export function readArticle(data: unknown, id: number) {
  const file = article.parse(record(data).file)
  if (file.id !== id)
    throw new Error('站点返回了其他文章。')
  return file
}
export function message(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}
export function code(error: unknown) {
  const value = record(error).code
  return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
}
export function responseError(status: number) {
  if (status === 401 || status === 403)
    return new Error('站点凭据无效或没有站主权限。')
  if (status === 404)
    return new Error('远端文件或接口不存在。')
  return new Error(`站点返回 HTTP ${status}`)
}

export function actionResult(data: unknown): unknown {
  if (!Array.isArray(data))
    throw new Error('站点返回了无效的 Action 响应。')
  return unflatten(data)
}
