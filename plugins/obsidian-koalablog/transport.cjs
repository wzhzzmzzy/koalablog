const { Buffer } = require('node:buffer')
const { ProxyAgent } = require('undici')

const DEFAULT_PROXY_URL = 'http://127.0.0.1:17890'

function failure(code, message) {
  return Object.assign(new Error(message), { code })
}

function endpoint(value, protocols, label) {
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

function connectionError(error) {
  const cause = error.cause || error
  if (error.code?.startsWith('UND_ERR_SOCKS5_AUTH') || error.message?.includes('Proxy response (407)'))
    return failure('PROXY_AUTH', '代理拒绝凭据，请检查代理用户名和密码。')
  if (/CERT|ISSUER|SELF_SIGNED|TLS_ALTNAME/.test(cause.code || ''))
    return failure('TLS_CERTIFICATE', '无法验证站点或代理的 TLS 证书。')
  return failure('CONNECTION_FAILED', '无法通过指定代理连接站点。')
}

function createTransport({
  siteUrl,
  proxyUrl = DEFAULT_PROXY_URL,
  token,
  proxyUsername = '',
  proxyPassword = '',
}) {
  const site = endpoint(siteUrl, ['https:'], '站点')
  const proxy = endpoint(proxyUrl, ['http:', 'https:', 'socks5:', 'socks5h:'], '代理')
  if (!token || /[\r\n]/.test(token))
    throw failure('INVALID_CONFIGURATION', '缺少有效的站点令牌。')
  if (proxyPassword && !proxyUsername)
    throw failure('INVALID_CONFIGURATION', '请填写代理用户名。')
  // Undici sends the destination hostname in the SOCKS5 CONNECT handshake.
  if (proxy.protocol === 'socks5h:')
    proxy.protocol = 'socks5:'
  const options = { uri: proxy.href }
  if (proxyUsername) {
    if (proxy.protocol === 'socks5:') {
      options.username = proxyUsername
      options.password = proxyPassword
    }
    else {
      options.token = `Basic ${Buffer.from(`${proxyUsername}:${proxyPassword}`).toString('base64')}`
    }
  }
  const agent = new ProxyAgent(options)
  const lifetime = new AbortController()

  async function request(
    path,
    { method = 'GET', json, body, contentType, responseType = 'json', operationId, signal } = {},
  ) {
    if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || path.includes('\\'))
      throw failure('INVALID_PATH', '请求路径必须位于已绑定站点。')
    let target = new URL(path, site)
    const headers = { authorization: `Bearer ${token}` }
    if (operationId)
      headers['idempotency-key'] = operationId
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
          if (!['GET', 'HEAD'].includes(method) || !response.headers.location || redirects >= 3)
            throw failure('UNSAFE_REDIRECT', '站点请求被重定向，未重新提交。')
          target = new URL(response.headers.location, target)
          continue
        }
        const status = response.statusCode
        const bytes = Buffer.from(await response.body.arrayBuffer())
        if (responseType === 'bytes' && status < 400)
          return { status, data: bytes, contentType: response.headers['content-type'] }
        let data = null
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
      if (['UNSAFE_REDIRECT', 'INVALID_RESPONSE'].includes(error.code))
        throw error
      throw connectionError(error)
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

module.exports = { createTransport, DEFAULT_PROXY_URL }
