import type { App } from 'obsidian'
import type { RequestOptions } from './protocol'
import type { Config } from './settings'
import { mobileConsentKey, proxyBinding } from './device-network'
import { directory, handshake, readArticle, readMetadata, record, responseError } from './protocol'
import { createTransport } from './transport'

class SiteMismatch extends Error {
  readonly code = 'SITE_MISMATCH'
}

export async function connect(app: App, config: Config, desktop: boolean, allowMobileNetwork = false) {
  if (!config.siteUrl || !config.tokenSecret)
    throw new Error('请先在 Koalablog 插件设置中连接站点。')
  if (!desktop && config.proxyUrl && !allowMobileNetwork && app.loadLocalStorage(mobileConsentKey) !== proxyBinding(config))
    throw new Error('此站点配置了桌面代理，请在插件设置中确认此设备使用本机网络。')
  const proxyUrl = desktop ? config.proxyUrl : ''
  const secrets = app.secretStorage
  const token = secrets?.getSecret(config.tokenSecret)
  const proxyPassword = proxyUrl && config.proxySecret && secrets?.getSecret(config.proxySecret)
  if (!token || (proxyUrl && config.proxySecret && !proxyPassword))
    throw new Error('找不到指定的密钥，请检查 Obsidian 密钥库。')
  const client = await createTransport({ ...config, proxyUrl, token, proxyPassword: proxyPassword || undefined }, desktop)
  try {
    const { status, data } = await client.request('/api/sync/site')
    if (status !== 200)
      throw responseError(status)
    const parsed = handshake.safeParse(data)
    if (!parsed.success || !['files', 'site-bound-writes'].every(cap => parsed.data.capabilities.includes(cap)))
      throw new Error('站点尚未支持 koalablog 文件接口。')
    const { siteId, capabilities } = parsed.data
    if (config.siteId && siteId !== config.siteId)
      throw new SiteMismatch('站点标识已改变，请重新核对连接设置。')
    return Object.assign(client, { siteId, capabilities })
  }
  catch (error) {
    await client.close()
    throw error
  }
}

export class SiteFiles {
  constructor(private readonly connection: () => ReturnType<typeof connect>) {}

  async request(siteId: string, route: string, options?: RequestOptions) {
    const client = await this.connection()
    if (client.siteId !== siteId)
      throw new SiteMismatch('当前站点已切换，请重新打开目录。')
    const result = await client.request(route, { ...options, siteId })
    if (result.status === 409 && record(result.data).error === 'site_mismatch')
      throw new SiteMismatch('站点标识已改变，请重新测试并保存连接。')
    return result
  }

  async listDirectory(siteId: string, prefix: string, cursor: string) {
    const params = new URLSearchParams({ prefix, order: 'folders-first' })
    if (cursor)
      params.set('cursor', cursor)
    const { status, data } = await this.request(siteId, `/api/sync/files?${params}`)
    if (status !== 200)
      throw responseError(status)
    return directory.parse(data)
  }

  async readFile(siteId: string, id: number) {
    const { status, data } = await this.request(siteId, `/api/sync/files/${id}`)
    if (status !== 200)
      throw responseError(status)
    return readArticle(data, id)
  }

  async lookup(siteId: string, path: string) {
    const { status, data } = await this.request(siteId, `/api/sync/files?${new URLSearchParams({ path })}`)
    if (status === 200)
      return readMetadata(data)
    if (status !== 404 && !(status === 400 && record(data).error === 'invalid_path'))
      throw responseError(status)
  }
}
