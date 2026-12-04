import type { SettingDefinitionItem } from 'obsidian'
import type Koalablog from './main'
import { Notice, Platform, PluginSettingTab } from 'obsidian'
import { message } from './protocol'

export const defaults = {
  siteUrl: '',
  siteId: '',
  proxyUrl: '',
  proxyUsername: '',
  tokenSecret: '',
  proxySecret: '',
}

export type Config = typeof defaults

export class BlogSettings extends PluginSettingTab {
  constructor(private readonly plugin: Koalablog) {
    super(plugin.app, plugin)
  }

  private pending: Partial<Config> = {}
  private allowMobileNetwork = false
  private testing = false

  getControlValue(key: keyof Config | 'allowMobileNetwork') {
    return key === 'allowMobileNetwork' ? this.allowMobileNetwork : this.pending[key] ?? this.plugin.config[key]
  }

  setControlValue(key: keyof Config | 'allowMobileNetwork', value: unknown) {
    if (key === 'allowMobileNetwork')
      this.allowMobileNetwork = value === true
    else if (Object.hasOwn(defaults, key) && typeof value === 'string')
      this.pending[key] = value.trim()
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    const text = (key: keyof Config, name: string, desc: string, placeholder = ''): SettingDefinitionItem =>
      ({ name, desc, control: { type: 'text', key, placeholder } })
    const definitions = [
      text('siteUrl', '博客地址', '填写站点的 HTTPS 根地址。', 'https://blog.example.com'),
      text('tokenSecret', '站主令牌的密钥名称', '先在 Obsidian 密钥库中添加设备令牌，在这里填它的名称。'),
    ]
    if (Platform.isDesktopApp) {
      definitions.push(
        text('proxyUrl', '代理地址', '留空时使用本机网络。支持 HTTP、HTTPS 和 SOCKS5 代理。'),
        text('proxyUsername', '代理用户名', '需要认证时填写。'),
        text('proxySecret', '代理密码的密钥名称', '需要密码时填写其在密钥库中的名称。'),
      )
    }
    else {
      definitions.push({
        name: '此设备使用本机网络',
        desc: '此仓库配置了桌面代理。确认后，手机通过本机 Wi-Fi 或 VPN 连接博客。',
        visible: () => Boolean(this.plugin.config.proxyUrl),
        control: { type: 'toggle', key: 'allowMobileNetwork' },
      })
    }
    definitions.push({
      name: '测试并保存连接',
      disabled: () => this.testing,
      action: () => void this.testConnection(),
    })
    return definitions
  }

  private async testConnection() {
    if (this.testing)
      return
    this.testing = true
    this.refreshDomState()
    try {
      await this.plugin.configure({ ...this.plugin.config, ...this.pending }, this.allowMobileNetwork)
      void new Notice('站主连接已验证。')
    }
    catch (error) {
      void new Notice(message(error))
    }
    finally {
      this.testing = false
      this.refreshDomState()
    }
  }

  hide() {
    super.hide()
    this.pending = {}
    this.allowMobileNetwork = false
  }
}
