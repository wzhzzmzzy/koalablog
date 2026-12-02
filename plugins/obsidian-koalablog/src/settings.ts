import type Koalablog from './main'
import { Notice, PluginSettingTab, Setting } from 'obsidian'
import { message } from './protocol'
import { DEFAULT_PROXY_URL } from './transport'

export const defaults = {
  siteUrl: '',
  siteId: '',
  proxyUrl: DEFAULT_PROXY_URL,
  proxyUsername: '',
  tokenSecret: '',
  proxySecret: '',
}

export type Config = typeof defaults

export class BlogSettings extends PluginSettingTab {
  constructor(private readonly plugin: Koalablog) {
    super(plugin.app, plugin)
  }

  display() {
    const root = this.containerEl
    root.empty()
    const values = { ...this.plugin.config }
    const field = (key: keyof Config, title: string, description: string, placeholder = '') => {
      const setting = new Setting(root).setName(title)
      if (description)
        setting.setDesc(description)
      setting.addText(input =>
        input
          .setValue(values[key])
          .setPlaceholder(placeholder)
          .onChange((value) => {
            values[key] = value.trim()
          }),
      )
    }
    field('siteUrl', '博客地址', '填写站点的 HTTPS 根地址。', 'https://blog.example.com')
    field('tokenSecret', '站主令牌的密钥名称', '先在 Obsidian 设置的密钥库中添加设备令牌，在这里填它的名称。')
    field('proxyUrl', '代理地址', '支持 HTTP、HTTPS 和 SOCKS5。', DEFAULT_PROXY_URL)
    field('proxyUsername', '代理用户名', '需要认证时填写。')
    field('proxySecret', '代理密码的密钥名称', '需要密码时填写其在密钥库中的名称。')
    new Setting(root).addButton(button =>
      button
        .setButtonText('测试并保存连接')
        .setCta()
        .onClick(async () => {
          button.setDisabled(true)
          try {
            await this.plugin.configure(values)
            void new Notice('站主连接已验证。')
          }
          catch (error) {
            void new Notice(message(error))
          }
          finally {
            button.setDisabled(false)
          }
        }),
    )
  }
}
