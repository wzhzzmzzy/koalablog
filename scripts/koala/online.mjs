import { execFileSync } from 'node:child_process'
import process from 'node:process'
import { buffer } from 'node:stream/consumers'
import { parseArgs } from 'node:util'
import { KoalaSyncClient, SyncClientError } from './client.mjs'

export const onlineUsage = `  koala online ls [prefix] [--limit N] [--cursor path]
  koala online search <query> [--prefix /path/] [--limit N] [--cursor path]
  koala online cat <path>
  koala online create <path> [--renderer markdown|svelte] < source
  koala online update <path> --revision N [--id N] [--allow-empty] < source
  koala online mv <path> <destination> [--revision N] [--id N]
  Add --json to any online command. Use KOALABLOG_URL and KOALABLOG_BEARER_TOKEN.`

const string = { type: 'string' }
const page = { limit: string, cursor: string }
const version = { revision: string, id: string }
const options = {
  ls: page,
  search: { ...page, prefix: string },
  cat: {},
  create: { renderer: string },
  update: { ...version, 'allow-empty': { type: 'boolean' } },
  mv: version,
}

function positiveInteger(value, flag) {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1)
    throw new Error(`--${flag} requires a positive integer`)
  return Number(value)
}

function parseOnline(command, args) {
  if (!Object.hasOwn(options, command))
    throw new Error(onlineUsage)
  const { values, positionals } = parseArgs({ args, options: options[command], allowPositionals: true })
  if (command === 'ls' && !positionals.length)
    positionals.push('/')
  const [target, destination] = positionals
  if (!target || positionals.length !== (command === 'mv' ? 2 : 1))
    throw new Error(onlineUsage)
  if (command !== 'search' && !target.startsWith('/'))
    throw new Error('Expected an absolute Koalablog path')
  if (command === 'mv' && !destination.startsWith('/'))
    throw new Error('Expected an absolute destination path')
  if (values.renderer !== undefined && !['markdown', 'svelte'].includes(values.renderer))
    throw new Error('--renderer must be markdown or svelte')
  if (values.limit !== undefined)
    values.limit = positiveInteger(values.limit, 'limit')
  if (command === 'update' || values.revision !== undefined)
    values.revision = positiveInteger(values.revision, 'revision')
  if (values.id !== undefined)
    values.id = positiveInteger(values.id, 'id')
  return { target, destination, values }
}

function onlineClient() {
  if (!URL.canParse(process.env.KOALABLOG_URL))
    throw new Error('Set KOALABLOG_URL to the site URL')
  const url = new URL(process.env.KOALABLOG_URL)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' && !(local && url.protocol === 'http:')))
    throw new Error('Set KOALABLOG_URL to an HTTPS site URL or a local HTTP test site')
  const base = url.toString().replace(/\/$/, '')
  let token = process.env.KOALABLOG_BEARER_TOKEN
  if (process.env.KOALABLOG_KEYCHAIN === '1') {
    try {
      token = execFileSync('/usr/bin/security', ['find-generic-password', '-s', 'koalablog', '-a', base, '-w'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
    }
    catch {
      throw new Error('Cannot read the koalablog password for KOALABLOG_URL from macOS Keychain')
    }
  }
  return new KoalaSyncClient({ url: base, token, fetch: (url, init) => fetch(url, { ...init, redirect: 'error' }) })
}

async function execute(client, command, { target, destination, values }, content) {
  if (command === 'ls')
    return client.listFiles({ prefix: target, order: 'folders-first', ...values })
  if (command === 'search')
    return client.search({ query: target, ...values })
  if (command === 'create')
    return client.saveFile(null, { path: target, renderer: values.renderer ?? 'markdown', content })

  const { file } = await client.listFiles({ path: target })
  if (file.path !== target || (values.id !== undefined && file.id !== values.id))
    throw new SyncClientError('file_mismatch', 409)
  if (command === 'cat') {
    const current = await client.getFile(file.id)
    if (current.path !== target)
      throw new SyncClientError('file_mismatch', 409)
    return { file: current }
  }
  const baseRevision = values.revision ?? file.revision
  if (command === 'mv')
    return client.renameFile(file.id, { path: destination, baseRevision })
  return client.saveFile(file.id, { content, baseRevision })
}

export async function runOnline([command, ...args]) {
  const input = parseOnline(command, args)
  const client = onlineClient()
  let content
  if (command === 'create' || command === 'update') {
    if (process.stdin.isTTY)
      throw new Error('Provide the full File Source on stdin')
    content = (await buffer(process.stdin)).toString('utf8')
    if (command === 'update' && !content && !input.values['allow-empty'])
      throw new Error('Empty stdin. Use --allow-empty to clear a File intentionally.')
  }
  const site = await client.bindSite(process.env.KOALABLOG_SITE_ID)
  if (command === 'search' && !site.capabilities.includes('search'))
    throw new Error('This site does not support online search. Upgrade Koalablog first.')
  return { siteId: site.siteId, ...await execute(client, command, input, content) }
}
