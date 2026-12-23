import { spawnSync } from 'node:child_process'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { expect, test } from './fixture'
import { E2E_AUTHORIZATION, E2E_BASE_URL } from './test-config'

test('an Agent can search and edit one remote File without a Local Workspace', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'koala-online-'))
  const cli = join(process.cwd(), 'bin/koala.mjs')
  const env = {
    ...process.env,
    FORCE_COLOR: undefined,
    KOALABLOG_URL: E2E_BASE_URL,
    KOALABLOG_BEARER_TOKEN: E2E_AUTHORIZATION.slice('Bearer '.length),
    KOALABLOG_KEYCHAIN: '0',
    KOALABLOG_SITE_ID: 'koala-e2e',
    KOALABLOG_WORKSPACE: join(cwd, 'missing'),
  }
  function run(args: string[], input = '', status = 0) {
    const result = spawnSync(process.execPath, [cli, 'online', ...args], { cwd, env, input, encoding: 'utf8', timeout: 10000 })
    expect(result.status, result.stderr).toBe(status)
    expect(result.stdout + result.stderr).not.toContain(env.KOALABLOG_BEARER_TOKEN)
    return status === 0 ? result.stdout : result.stderr
  }
  try {
    const path = '/项目/设计 & 记录'
    const content = 'DDD 架构设计 #笔记'
    const { file } = JSON.parse(run(['create', path, '--json'], content))
    expect(file).toMatchObject({ path, private: true, revision: 1, content: expect.stringContaining('tags:') })
    const { entries } = JSON.parse(run(['ls', '/项目/', '--json']))
    expect(entries).toMatchObject([{ kind: 'file', path }])
    expect(entries[0]).not.toHaveProperty('content')
    const { matches } = JSON.parse(run(['search', 'ddd', '--prefix', '/项目/', '--limit', '1', '--json']))
    expect(matches).toMatchObject([{ path, snippet: expect.stringContaining(content) }])
    expect(matches[0]).not.toHaveProperty('content')
    const read = JSON.parse(run(['cat', path, '--json']))
    expect(read.file).toEqual(file)
    expect(run(['cat', path])).toBe(file.content)
    const update = ['update', path, '--revision', String(read.file.revision), '--id', String(file.id), '--json']
    expect(JSON.parse(run(update, '', 1)).error).toContain('--allow-empty')
    expect(JSON.parse(run(update, 'second')).file.revision).toBe(2)
    expect(JSON.parse(run(update, 'stale', 1))).toEqual({ status: 409, error: 'source_conflict' })
    expect(JSON.parse(run(['create', path, '--json'], 'duplicate', 1)).error).toBe('path_conflict')
    const moved = '/archive/设计'
    const move = ['mv', path, moved, '--revision', '2', '--id']
    expect(JSON.parse(run([...move, '99999', '--json'], '', 1)).error).toBe('file_mismatch')
    expect(JSON.parse(run([...move, String(file.id), '--json'])).file).toMatchObject({ id: file.id, path: moved, revision: 3 })
    expect(run(['cat', moved])).toBe('second')
    const clear = ['update', moved, '--id', String(file.id), '--revision', '3', '--allow-empty', '--json']
    expect(JSON.parse(run(clear)).file.content).toBe('')
    env.KOALABLOG_SITE_ID = 'different-site'
    expect(JSON.parse(run(['create', path, '--json'], 'wrong site', 1)).error).toBe('site_mismatch')
    expect(await readdir(cwd)).toEqual([])
  }
  finally {
    await rm(cwd, { recursive: true, force: true })
  }
})
