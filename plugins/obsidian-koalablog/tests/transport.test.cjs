const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const { execFileSync, spawnSync } = require('node:child_process')
const { once } = require('node:events')
const fs = require('node:fs')
const http = require('node:http')
const https = require('node:https')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const process = require('node:process')
const { test } = require('node:test')

globalThis.window = globalThis
const { createTransport } = require('../src/transport.ts')

// Node loads additional trusted certificates only at process startup.
if (process.argv[2] !== '--trusted-child') {
  test('isolated HTTPS origin behind HTTP, HTTPS and SOCKS5 proxies', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koala-transport-'))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-subj',
        '/CN=koala-transport-test',
        '-addext',
        'subjectAltName=DNS:blog.invalid,DNS:localhost,IP:127.0.0.1',
        '-keyout',
        path.join(dir, 'key.pem'),
        '-out',
        path.join(dir, 'cert.pem'),
      ],
      { stdio: 'ignore' },
    )
    const env = { ...process.env, NODE_EXTRA_CA_CERTS: path.join(dir, 'cert.pem') }
    delete env.NODE_TEST_CONTEXT
    const result = spawnSync(process.execPath, ['--import', 'tsx', __filename, '--trusted-child', dir], {
      env,
      encoding: 'utf8',
      timeout: 60000,
    })
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stdout + result.stderr)
  })
}
else {
  const certs = {
    key: fs.readFileSync(path.join(process.argv[3], 'key.pem')),
    cert: fs.readFileSync(process.env.NODE_EXTRA_CA_CERTS),
  }
  for (const kind of ['http', 'https', 'socks5']) {
    test(`${kind} proxy carries requests for directory, save, upload and download`, async (t) => {
      const fixture = await network(t, kind, certs)
      const client = await fixture.client()
      const directory = '/api/sync/files'
      const picture = '/api/sync/attachments/picture.png'
      const bytes = Buffer.from([0, 128, 255, 9])
      assert.deepEqual((await client.request(directory)).data, { files: [] })
      await client.request(`${directory}/7`, {
        method: 'PUT',
        json: { baseRevision: 1, content: '更改' },
        siteId: 'expected-site',
      })
      await client.request(picture, { method: 'PUT', body: Uint8Array.from(bytes).buffer, contentType: 'image/png' })
      const read = await client.request(picture, { responseType: 'bytes' })
      assert.deepEqual(read.data, new Uint8Array(bytes))
      assert.equal(read.contentType, 'image/png')
      assert.deepEqual(
        fixture.requests.map(({ method, url }) => [method, url]),
        [
          ['GET', directory],
          ['PUT', `${directory}/7`],
          ['PUT', picture],
          ['GET', picture],
        ],
      )
      assert.equal(fixture.requests[1].headers['x-koala-site-id'], 'expected-site')
      assert.deepEqual(JSON.parse(fixture.requests[1].body), { baseRevision: 1, content: '更改' })
      assert.equal(fixture.requests[2].headers['content-type'], 'image/png')
      assert.ok(
        fixture.requests.every(
          r => r.headers.authorization === 'Bearer site-token' && !r.headers['proxy-authorization'],
        ),
      )
      assert.ok(fixture.targets.length > 0)
      assert.ok(fixture.targets.every(host => host === 'blog.invalid'))

      const rejected = await fixture.client({ proxyPassword: 'wrong' })
      await assert.rejects(rejected.request(directory), { code: 'PROXY_AUTH' })
      assert.equal(fixture.requests.length, 4)
      assert.equal((await (await fixture.client({ token: 'wrong' })).request(directory)).status, 401)

      const badCert = await fixture.client({ siteUrl: fixture.siteUrl.replace('blog.invalid', 'wrong.invalid') })
      await assert.rejects(badCert.request(directory), { code: 'TLS_CERTIFICATE' })
      await assert.rejects(client.request('/redirect'), { code: 'UNSAFE_REDIRECT' })
      await assert.rejects(client.request('/redirect', { method: 'PUT', json: {} }), { code: 'UNSAFE_REDIRECT' })
      assert.ok(!fixture.targets.includes('other.invalid'))
      const lostReceipt = { method: 'PUT', json: { baseRevision: 1 }, siteId: 'lost-ack' }
      await assert.rejects(client.request('/lost-receipt', lostReceipt), { code: 'CONNECTION_FAILED' })
      assert.equal(fixture.requests.filter(r => r.headers['x-koala-site-id'] === 'lost-ack').length, 1)

      await fixture.stopProxy()
      const count = fixture.requests.length
      // This separate URL is directly reachable on loopback. A fail-open fallback would write to it.
      const reachable = await fixture.client({ siteUrl: fixture.siteUrl.replace('blog.invalid', '127.0.0.1') })
      await assert.rejects(reachable.request(`${directory}/7`, lostReceipt), { code: 'CONNECTION_FAILED' })
      await assert.rejects(client.request(directory), { code: 'CONNECTION_FAILED' })
      assert.equal(fixture.requests.length, count)
    })
  }

  test('connects directly when the proxy is omitted or cleared', async (t) => {
    const fixture = await network(t, 'http', certs)
    await fixture.stopProxy()
    for (const proxyUrl of [undefined, '']) {
      const siteUrl = fixture.siteUrl.replace('blog.invalid', '127.0.0.1')
      const client = await fixture.client({ siteUrl, proxyUrl })
      assert.deepEqual((await client.request('/api/sync/files')).data, { files: [] })
    }
    assert.equal(fixture.requests.length, 2)
    assert.deepEqual(fixture.targets, [])
    assert.ok(fixture.requests.every(req => !req.headers['proxy-authorization']))
  })

  test('HTTPS proxy certificate is validated before a tunnel opens', async (t) => {
    const fixture = await network(t, 'https', certs)
    // The certificate has a SAN for 127.0.0.1, but none for ::ffff:127.0.0.1.
    const proxyUrl = fixture.proxyUrl.replace('127.0.0.1', '[::ffff:127.0.0.1]')
    await assert.rejects((await fixture.client({ proxyUrl })).request('/api/sync/files'), { code: 'TLS_CERTIFICATE' })
    assert.deepEqual(fixture.targets, [])
    assert.deepEqual(fixture.requests, [])
  })
}

async function listen(t, server) {
  const sockets = new Set()
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  async function stop() {
    if (!server.listening)
      return
    const closed = new Promise(resolve => server.close(resolve))
    for (const socket of sockets) socket.destroy()
    await closed
  }
  t.after(stop)
  return stop
}

async function network(t, kind, certs) {
  const requests = []
  const targets = []
  const clients = []
  let picture
  const origin = https.createServer(certs, async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks)
    requests.push({ method: req.method, url: req.url, headers: req.headers, body })
    if (req.headers.authorization !== 'Bearer site-token') {
      res.writeHead(401).end('{}')
    }
    else if (req.url === '/redirect') {
      res.writeHead(307, { location: 'https://other.invalid/outside' }).end()
    }
    else if (req.url === '/lost-receipt') {
      res.socket.destroy()
    }
    else if (req.url === '/api/sync/attachments/picture.png' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'image/png' }).end(picture)
    }
    else {
      if (req.url === '/api/sync/attachments/picture.png')
        picture = body
      res.end(req.method === 'GET' ? '{"files":[]}' : '{}')
    }
  })
  await listen(t, origin)
  const port = origin.address().port
  function tunnel(socket, host, requestedPort, ok) {
    targets.push(host)
    if (!['blog.invalid', 'wrong.invalid'].includes(host) || requestedPort !== port)
      return socket.destroy()
    const peer = net.connect(port, '127.0.0.1', () => {
      socket.write(ok)
      socket.pipe(peer).pipe(socket)
    })
    socket.on('close', () => peer.destroy())
    peer.on('error', () => socket.destroy())
    socket.on('error', () => peer.destroy())
  }

  let proxy
  if (kind === 'socks5') {
    proxy = net.createServer((socket) => {
      async function negotiate() {
        const greeting = await readBytes(socket, 2)
        const methods = await readBytes(socket, greeting[1])
        assert.equal(greeting[0], 5)
        assert.ok(methods.includes(2))
        socket.write(Buffer.from([5, 2]))
        const auth = await readBytes(socket, 2)
        const username = await readBytes(socket, auth[1])
        const length = await readBytes(socket, 1)
        const password = await readBytes(socket, length[0])
        if (username.toString() !== 'proxy-user' || password.toString() !== 'proxy-pass')
          return socket.end(Buffer.from([1, 1]))
        socket.write(Buffer.from([1, 0]))
        const command = await readBytes(socket, 5)
        assert.deepEqual([...command.subarray(0, 4)], [5, 1, 0, 3]) // domain-name address
        const host = (await readBytes(socket, command[4])).toString()
        const requestedPort = (await readBytes(socket, 2)).readUInt16BE()
        tunnel(socket, host, requestedPort, Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]))
      }
      negotiate().catch(() => socket.destroy())
    })
  }
  else {
    proxy = kind === 'https' ? https.createServer(certs) : http.createServer()
    proxy.on('connect', (req, socket) => {
      if (
        req.headers.authorization
        || req.headers['proxy-authorization'] !== `Basic ${Buffer.from('proxy-user:proxy-pass').toString('base64')}`
      ) {
        // A rejecting client can reset the TLS socket before the 407 finishes flushing.
        socket.on('error', (error) => {
          if (error.code !== 'ECONNRESET')
            throw error
        })
        return socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n')
      }
      const [host, requestedPort] = req.url.split(':')
      tunnel(socket, host, Number(requestedPort), 'HTTP/1.1 200 Connection established\r\n\r\n')
    })
  }
  const stopProxy = await listen(t, proxy)
  const siteUrl = `https://blog.invalid:${port}`
  const proxyUrl = `${kind}://127.0.0.1:${proxy.address().port}`
  t.after(() => Promise.all(clients.map(c => c.close())))
  return {
    siteUrl,
    proxyUrl,
    stopProxy,
    requests,
    targets,
    async client(overrides) {
      const client = await createTransport({
        siteUrl,
        proxyUrl,
        token: 'site-token',
        proxyUsername: 'proxy-user',
        proxyPassword: 'proxy-pass',
        ...overrides,
      }, true)
      clients.push(client)
      return client
    },
  }
}

async function readBytes(socket, length) {
  let chunk = socket.read(length)
  while (chunk === null) {
    await once(socket, 'readable')
    chunk = socket.read(length)
  }
  return chunk
}
