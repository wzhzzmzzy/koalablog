import { Buffer } from 'node:buffer'
import { ProxyAgent } from 'undici'
import { endpoint, failure } from './endpoint'

export function desktopProxy(proxyUrl: string, proxyUsername: string, proxyPassword: string) {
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
