import type { Config } from './settings'

export const mobileConsentKey = 'koalablog-mobile-system-network'

export function proxyBinding(config: Config) {
  return JSON.stringify([config.siteUrl, config.proxyUrl, config.proxyUsername, config.proxySecret, config.tokenSecret])
}
