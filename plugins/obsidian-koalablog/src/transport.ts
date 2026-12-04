import type { desktopProxy } from './desktop-proxy'
import type { Request } from './protocol'
import { endpoint, failure } from './endpoint'
import { code, message, record } from './protocol'

function connectionError(error: unknown, usingProxy: boolean) {
  const cause = record(error).cause || error
  if (code(error).startsWith('UND_ERR_SOCKS5_AUTH') || message(error).includes('Proxy response (407)'))
    return failure('PROXY_AUTH', '代理拒绝凭据，请检查代理用户名和密码。')
  if (/CERT|ISSUER|SELF_SIGNED|TLS_ALTNAME/.test(code(cause)))
    return failure('TLS_CERTIFICATE', '无法验证站点或代理的 TLS 证书。')
  return failure('CONNECTION_FAILED', usingProxy ? '无法通过指定代理连接站点。' : '无法连接博客站点。')
}

function createTransport({
  siteUrl,
  proxyUrl = '',
  token,
  proxyUsername = '',
  proxyPassword = '',
}: { siteUrl: string, proxyUrl?: string, token: string, proxyUsername?: string, proxyPassword?: string }, desktop: boolean) {
  const site = endpoint(siteUrl, ['https:'], '站点')
  if (!token || /[\r\n]/.test(token))
    throw failure('INVALID_CONFIGURATION', '缺少有效的站点令牌。')
  if (proxyUrl && !desktop)
    throw failure('INVALID_CONFIGURATION', '本设备无法使用桌面代理，请在设置中确认使用本机网络。')
  const agent = proxyUrl
    // eslint-disable-next-line ts/no-require-imports -- Obsidian Mobile cannot initialize Node modules.
    ? (require('./desktop-proxy') as { desktopProxy: typeof desktopProxy }).desktopProxy(proxyUrl, proxyUsername, proxyPassword)
    : undefined
  let closed = false
  const active = new Set<AbortController>()

  const request: Request = async (
    path,
    { method = 'GET', json, body, contentType, responseType = 'json', siteId, signal } = {},
  ) => {
    if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || path.includes('\\'))
      throw failure('INVALID_PATH', '请求路径必须位于已绑定站点。')
    let target = new URL(path, site)
    const headers: Record<string, string> = { authorization: `Bearer ${token}` }
    if (siteId)
      headers['x-koala-site-id'] = siteId
    if (json !== undefined) {
      body = JSON.stringify(json)
      contentType = 'application/json'
    }
    if (contentType)
      headers['content-type'] = contentType
    if (closed || signal?.aborted)
      throw failure('ABORTED', '请求已取消。')
    const controller = new AbortController()
    const abort = () => controller.abort()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      abort()
    }, 30000)
    active.add(controller)
    signal?.addEventListener('abort', abort, { once: true })
    try {
      for (let redirects = 0; ; redirects++) {
        if (target.origin !== site.origin || target.username || target.password)
          throw failure('UNSAFE_REDIRECT', '已阻止跨站跳转。')
        let status: number
        let bytes: ArrayBuffer
        let mime: string
        if (agent) {
          const response = await agent.request({
            origin: site.origin,
            path: target.pathname + target.search,
            method,
            headers,
            body: body instanceof ArrayBuffer ? new Uint8Array(body) : body,
            signal: controller.signal,
            idempotent: false,
          })
          status = response.statusCode
          if ([301, 302, 303, 307, 308].includes(status)) {
            response.body.on('error', () => {})
            response.body.destroy()
            if (!['GET', 'HEAD'].includes(method) || typeof response.headers.location !== 'string' || redirects >= 3)
              throw failure('UNSAFE_REDIRECT', '站点请求被重定向，未重新提交。')
            target = new URL(response.headers.location, target)
            continue
          }
          mime = String(response.headers['content-type'] ?? '')
          bytes = await response.body.arrayBuffer()
        }
        else {
          const response = await fetch(target, { method, headers, body, signal: controller.signal, credentials: 'omit', redirect: 'error', cache: 'no-store' })
          status = response.status
          mime = response.headers.get('content-type') || ''
          bytes = await response.arrayBuffer()
        }
        if (responseType === 'bytes' && status < 400)
          return { status, data: new Uint8Array(bytes), contentType: mime }
        let data: unknown = null
        if (bytes.byteLength) {
          try {
            data = JSON.parse(new TextDecoder().decode(bytes))
          }
          catch {
            if (status < 400)
              throw failure('INVALID_RESPONSE', '站点未返回有效的 JSON。')
          }
        }
        return { status, data }
      }
    }
    catch (error) {
      if (controller.signal.aborted) {
        throw timedOut
          ? failure('TIMEOUT', '请求超时，写入结果待确认。')
          : failure('ABORTED', '请求已取消。')
      }
      if (['UNSAFE_REDIRECT', 'INVALID_RESPONSE'].includes(code(error)))
        throw error
      throw connectionError(error, Boolean(proxyUrl))
    }
    finally {
      clearTimeout(timer)
      active.delete(controller)
      signal?.removeEventListener('abort', abort)
    }
  }

  return {
    request,
    close() {
      closed = true
      for (const controller of active) controller.abort()
      return agent?.destroy()
    },
  }
}

export { createTransport }
