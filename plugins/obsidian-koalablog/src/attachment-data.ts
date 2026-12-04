import type { Request } from './protocol'
import { record } from './protocol'

const privatePrefix = '/api/sync/attachments/'
const imageExtensions = new Map([
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/gif', '.gif'],
  ['image/webp', '.webp'],
  ['image/avif', '.avif'],
  ['image/bmp', '.bmp'],
])

async function uploadAttachment(request: Request, file: File) {
  const imageExtension = imageExtensions.get(file.type)
  const extension = imageExtension || file.name.match(/\.[a-z0-9]{1,12}$/i)?.[0] || ''
  const key = `obsidian/${crypto.randomUUID()}${extension}`
  const route = privatePrefix + key
  const { status, data } = await request(route, {
    method: 'PUT',
    contentType: file.type || 'application/octet-stream',
    body: await file.arrayBuffer(),
  })
  if (status !== 201 || record(data).path !== key || record(data).size !== file.size)
    throw new Error('未取得附件上传回执，未插入链接。')
  const label = (file.name || '附件').replace(/[\r\n]+/g, ' ').replace(/[\\[\]]/g, '\\$&')
  return `${imageExtension ? '!' : ''}[${label}](${route})`
}

function attachmentRoute(value: string, siteUrl: string) {
  try {
    const url = new URL(value, siteUrl)
    if (url.origin !== new URL(siteUrl).origin || url.username || url.password)
      return null
    if (
      ![privatePrefix, '/attachments/', '/api/oss/attachments_'].some(
        prefix => url.pathname.startsWith(prefix) && url.pathname.length > prefix.length,
      )
    ) {
      return null
    }
    if (url.pathname.startsWith('/attachments/'))
      return `/api/oss/attachments_${url.pathname.slice('/attachments/'.length)}${url.search}`
    return url.pathname + url.search
  }
  catch {
    return null
  }
}

function listAttachments(text: string, siteUrl: string) {
  const paths = new Map<string, string>()
  // Recognize standard Markdown attachment links. Unresolved embeds stay as source text.
  for (const match of text.matchAll(
    /!?\[((?:\\.|[^\]\\\n])*)\]\((?:<([^>\n]+)>|([^\s)]+))(?:\s+["'][^\n]*?["'])?\)/g,
  )) {
    const route = attachmentRoute(match[2] || match[3], siteUrl)
    if (route && !paths.has(route))
      paths.set(route, match[1].replace(/\\([\\[\]])/g, '$1') || route)
  }
  return paths
}

async function readImage(request: Request, route: string, signal: AbortSignal) {
  const { status, data, contentType } = await request(route, { responseType: 'bytes', signal })
  if (status !== 200)
    throw new Error(`无法读取附件，站点返回 HTTP ${status}`)
  const type = (contentType || '').split(';')[0].trim().toLowerCase()
  if (!(data instanceof Uint8Array) || !imageExtensions.has(type))
    throw new Error('此格式暂不支持图片预览。')
  return { data: new Uint8Array(data), type }
}

export { attachmentRoute, listAttachments, readImage, uploadAttachment }
