const assert = require('node:assert/strict')
const test = require('node:test')
const { connect } = require('../src/connection.ts')
const { proxyBinding } = require('../src/device-network.ts')

globalThis.window = globalThis
const { createTransport } = require('../src/transport.ts')

test('mobile needs device consent for a synced desktop proxy and reads only its site token', async (t) => {
  const config = { siteUrl: 'https://example.invalid', siteId: '', tokenSecret: 'device', proxyUrl: 'http://localhost:8080', proxyUsername: 'desktop', proxySecret: 'proxy-secret' }
  const secrets = []
  let consent
  const app = { loadLocalStorage: () => consent, secretStorage: { getSecret(key) {
    secrets.push(key)
    return 'test'
  } } }
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({
    siteId: 'mobile-test',
    protocolVersion: 1,
    capabilities: ['files', 'site-bound-writes'],
  }))
  await assert.rejects(connect(app, config, false), /本机网络/)
  assert.equal(fetch.mock.callCount(), 0)
  assert.deepEqual(secrets, [])
  consent = proxyBinding(config)
  const client = await connect(app, config, false)
  assert.deepEqual(secrets, ['device'])
  const [url, init] = fetch.mock.calls[0].arguments
  assert.equal(url.href, 'https://example.invalid/api/sync/site')
  assert.equal(init.redirect, 'error')
  assert.equal(init.credentials, 'omit')
  await client.close()
  await assert.rejects(connect(app, { ...config, proxyUrl: 'http://localhost:9090' }, false), /本机网络/)
})

test('closing the system transport cancels an active write without retrying', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', (_url, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  }))
  const client = await createTransport({ siteUrl: 'https://example.invalid', token: 'test' }, false)
  const write = client.request('/api/sync/files/1', { method: 'PUT', json: { content: 'test' } })
  client.close()
  await assert.rejects(write, { code: 'ABORTED' })
  assert.equal(fetch.mock.callCount(), 1)
})
