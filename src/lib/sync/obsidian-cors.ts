const origins = new Set(['app://obsidian.md', 'capacitor://localhost', 'http://localhost', 'https://localhost'])
const requestHeaders = ['authorization', 'content-type', 'x-koala-site-id']

function methods(path: string) {
  if (path === '/api/sync/site')
    return ['GET']
  if (path === '/api/sync/files')
    return ['GET', 'POST']
  if (/^\/api\/sync\/files\/\d+$/.test(path))
    return ['GET', 'PUT', 'PATCH', 'DELETE']
  if (path === '/api/sync/directory')
    return ['PATCH']
  if (path.startsWith('/api/sync/attachments/'))
    return ['GET', 'PUT']
  if (path.startsWith('/api/oss/attachments_'))
    return ['GET', 'HEAD']
  if (path === '/_actions/db.templates.read' || path === '/_actions/db.markdown.paths')
    return ['POST']
}

export async function obsidianCors(request: Request, path: string, next: () => Promise<Response>) {
  const allowed = methods(path)
  if (!allowed)
    return next()
  const origin = request.headers.get('Origin') || ''
  const fromPlugin = origins.has(origin) && origin !== new URL(request.url).origin
  if (fromPlugin && request.method === 'OPTIONS') {
    const method = request.headers.get('Access-Control-Request-Method') || ''
    const headers = (request.headers.get('Access-Control-Request-Headers') || '').toLowerCase().split(',').map(h => h.trim()).filter(Boolean)
    if (!allowed.includes(method) || !headers.every(h => requestHeaders.includes(h)))
      return new Response(null, { status: 403 })
    return new Response(null, { status: 204, headers: {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': allowed.join(', '),
      'Access-Control-Allow-Headers': requestHeaders.join(', '),
      'Vary': 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers',
    } })
  }
  let response: Response
  if (fromPlugin && (!allowed.includes(request.method) || request.headers.has('Cookie') || !request.headers.get('Authorization')?.startsWith('Bearer '))) {
    response = new Response(null, { status: 403 })
  }
  else {
    response = await next()
  }
  const result = new Response(response.body, response)
  result.headers.append('Vary', 'Origin')
  if (fromPlugin) {
    result.headers.set('Access-Control-Allow-Origin', origin)
    result.headers.set('Cache-Control', 'private, no-store')
  }
  return result
}
