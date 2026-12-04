import type { Request } from './protocol'
import { Buffer } from 'node:buffer'
import { Agent, ProxyAgent } from 'undici'
import { code, message, record } from './protocol'

function failure(code: string, message: string) {
  return Object.assign(new Error(message), { code })
}

function endpoint(value: string, protocols: string[], label: string) {
  let url
  try {
    url = new URL(value)
  }
  catch {}
  if (
    !url
    || !protocols.includes(url.protocol)
    || !url.hostname
    || url.username
    || url.password
    || (url.pathname && url.pathname !== '/')
    || url.search
    || url.hash
  ) {
    throw failure('INVALID_CONFIGURATION', `${label}地址无效，请单独配置凭据。`)
  }
  return url
}

function connectionError(error: unknown, usingProxy: boolean) {
  const cause = record(error).cause || error
  if (code(error).startsWith('UND_ERR_SOCKS5_AUTH') || message(error).includes('Proxy response (407)'))
    return failure('PROXY_AUTH', '代理拒绝凭据，请检查代理用户名和密码。')
  if (/CERT|ISSUER|SELF_SIGNED|TLS_ALTNAME/.test(code(cause)))
    return failure('TLS_CERTIFICATE', '无法验证站点或代理的 TLS 证书。')
  return failure('CONNECTION_FAILED', usingProxy ? '无法通过指定代理连接站点。' : '无法连接博客站点。')
}

function connectionAgent(proxyUrl: string, proxyUsername: string, proxyPassword: string) {
  if (!proxyUrl)
    return new Agent()
  const proxy = endpoint(proxyUrl, ['http:', 'https:', 'socks5:', 'socks5h:'], '代理')
  if (proxyPassword && !proxyUsername)
    throw failure('INVALID_CONFIGURATION', '请填写代理用户名。')
  // Undici sends the destination hostname in the SOCKS5 CONNECT handshake.
  if (proxy.protocol === 'socks5h:')
    proxy.protocol = 'socks5:'
  const options: ProxyAgent.Options & { username?: string, password?: string } = { uri: proxy.href }
  if (proxyUsername) {
    if (proxy.protocol === 'socks5:') {
      options.username = proxyUsername
      options.password = proxyPassword
    }
    else {
      options.token = `Basic ${Buffer.from(`${proxyUsername}:${proxyPassword}`).toString('base64')}`
    }
  }
  return new ProxyAgent(options)
}

function createTransport({
  siteUrl,
  proxyUrl = '',
  token,
  proxyUsername = '',
  proxyPassword = '',
}: { siteUrl: string, proxyUrl?: string, token: string, proxyUsername?: string, proxyPassword?: string }) {
  const site = endpoint(siteUrl, ['https:'], '站点')
  if (!token || /[\r\n]/.test(token))
    throw failure('INVALID_CONFIGURATION', '缺少有效的站点令牌。')
  const agent = connectionAgent(proxyUrl, proxyUsername, proxyPassword)
  const lifetime = new AbortController()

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
    const timeout = AbortSignal.timeout(30000)
    const signals = [lifetime.signal, timeout]
    if (signal)
      signals.push(signal)
    const combined = AbortSignal.any(signals)
    try {
      for (let redirects = 0; ; redirects++) {
        if (target.origin !== site.origin || target.username || target.password)
          throw failure('UNSAFE_REDIRECT', '已阻止跨站跳转。')
        const response = await agent.request({
          origin: site.origin,
          path: target.pathname + target.search,
          method,
          headers,
          body,
          signal: combined,
          idempotent: false,
        })
        if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
          response.body.on('error', () => {})
          response.body.destroy()
          if (!['GET', 'HEAD'].includes(method) || typeof response.headers.location !== 'string' || redirects >= 3)
            throw failure('UNSAFE_REDIRECT', '站点请求被重定向，未重新提交。')
          target = new URL(response.headers.location, target)
          continue
        }
        const status = response.statusCode
        const bytes = Buffer.from(await response.body.arrayBuffer())
        if (responseType === 'bytes' && status < 400)
          return { status, data: bytes, contentType: String(response.headers['content-type'] ?? '') }
        let data: unknown = null
        if (bytes.length) {
          try {
            data = JSON.parse(bytes.toString('utf8'))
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
      if (combined.aborted) {
        throw timeout.aborted
          ? failure('TIMEOUT', '请求超时，写入结果待确认。')
          : failure('ABORTED', '请求已取消。')
      }
      if (['UNSAFE_REDIRECT', 'INVALID_RESPONSE'].includes(code(error)))
        throw error
      throw connectionError(error, Boolean(proxyUrl))
    }
  }

  return {
    request,
    close() {
      lifetime.abort()
      return agent.destroy()
    },
  }
}

export { createTransport }
