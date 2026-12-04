export function failure(code: string, message: string) {
  return Object.assign(new Error(message), { code })
}

export function endpoint(value: string, protocols: string[], label: string) {
  const invalid = () => failure('INVALID_CONFIGURATION', `${label}地址无效，请单独配置凭据。`)
  let url: URL
  try {
    url = new URL(value)
  }
  catch {
    throw invalid()
  }
  if (
    !protocols.includes(url.protocol)
    || !url.hostname
    || url.username
    || url.password
    || (url.pathname && url.pathname !== '/')
    || url.search
    || url.hash
  ) {
    throw invalid()
  }
  return url
}
