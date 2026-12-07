const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { randomBytes } = require('node:crypto')
const { once } = require('node:events')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const process = require('node:process')
const { setTimeout: delay } = require('node:timers/promises')
const { chromium, expect } = require('@playwright/test')
const { checkMobileLayout, checkMobileTree } = require('./mobile-layout.cjs')

// Markers are visible text. Compare their actual glyph boxes, including the lines
// immediately before and after each construct, in two equally wide active tabs.
const cases = {
  headings: ['# m01', '## m02', '### m03', '#### m04', '##### m05', '###### m06'],
  quotes: ['> m01', '> > m02', '>', '> m03', '', '> m04'],
  inline: ['**m01** *m02* ~~m03~~ `m04`', '', '[m05](/post) and [[Doc|m06]]', '', '[m07][ref]', '', '[ref]: /post', '', 'm08[^1]', '', '[^1]: m09'],
  lists: ['1. m01', '2. m02', '   1. m03', '      continuation m04', '', '- [ ] m05', '  - m06'],
  code: ['```js', 'const m01 = 42', 'const m02 = m01', '```', '', '---', '', 'm03'],
  callout: ['> [!note] m01', '> m02', '> **m03**'],
  table: ['| m01 | m02 |', '| --- | --- |', '| m03 | m04 |'],
}
async function measure(page, remote, activeLine, themed) {
  return page.evaluate(async ({ remote, activeLine, themed }) => {
    const leaf = remote ? window.blogLeaf : window.vaultLeaf
    await window.app.workspace.revealLeaf(leaf)
    window.app.workspace.setActiveLeaf(leaf, { focus: true })
    document.body.classList.toggle('layout-test-theme', themed)
    const view = leaf.view
    view.editor.focus()
    view.editor.setCursor({ line: activeLine, ch: 0 })
    await document.fonts.ready
    await new Promise(resolve => setTimeout(resolve, 300))
    const area = view.editMode.cm.contentDOM
    const origin = area.getBoundingClientRect()
    const result = {}
    const rect = box => [box.left - origin.left, box.top - origin.top, box.width, box.height].map(Math.round)
    const title = view.contentEl.querySelector('.inline-title')
    if (title?.offsetHeight)
      result.title = rect(title.getBoundingClientRect())
    const walker = document.createTreeWalker(area, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const node = walker.currentNode
      for (const match of node.textContent.matchAll(/\b(?:begin|m\d\d|end)\b/g)) {
        const range = document.createRange()
        range.setStart(node, match.index)
        range.setEnd(node, match.index + match[0].length)
        if (range.getBoundingClientRect().width)
          (result[match[0]] ??= []).push(rect(range.getBoundingClientRect()))
      }
    }
    return result
  }, { remote, activeLine, themed })
}

async function checkResources(page) {
  const requests = []
  page.on('request', (request) => {
    if (new URL(request.url()).hostname === 'external.example.invalid')
      requests.push(request.url())
  })
  await page.route('https://external.example.invalid/**', route => route.abort())
  await page.evaluate(async () => {
    const plugin = window.app.plugins.plugins.koalablog
    window.openedLinks = []
    window.blockRenders = 0
    plugin.openExternal = async href => window.openedLinks.push(href)
    plugin.registerMarkdownCodeBlockProcessor('layout-check', () => {
      window.blockRenders++
    })
    const source = [
      'start',
      '',
      '[reference][ref]',
      '',
      '[ref]: https://koalablog.invalid/target',
      '',
      '![outside](https://external.example.invalid/a.png)',
      '',
      '> [!note] callout with image',
      '> ![nested](https://external.example.invalid/b.png)',
      '',
      '| column |',
      '| --- |',
      '| ![cell](https://external.example.invalid/c.png) |',
      '',
      '```layout-check',
      'plain sample',
      '```',
      '',
      '> [!note] linked callout',
      '> [open sample](https://koalablog.invalid/callout)',
      '',
      'end',
    ].join('\n')
    window.article = { id: 99, path: '/resources', content: source, renderer: 'markdown', revision: 1 }
    window.blogLeaf = await plugin.openFile('layout-test', 99, 'tab')
    if (!window.blogLeaf.view.editor.hasFocus())
      throw new Error('Opening an article should focus the desktop editor')
    window.blogLeaf.view.editor.setCursor({ line: 0, ch: 0 })
  })
  const area = page.locator('.workspace-leaf.mod-active .cm-content').first()
  await expect(area.locator('[data-koala-image]')).toHaveCount(3)
  await expect(area.getByText('plain sample', { exact: false }).first()).toBeVisible()
  const link = area.locator('.cm-link').filter({ hasText: 'reference' }).last()
  await link.click()
  await expect.poll(() => page.evaluate(() => window.openedLinks)).toEqual(['https://koalablog.invalid/target'])
  await page.evaluate(() => {
    const editor = window.blogLeaf.view.editor
    const pos = { line: editor.lastLine(), ch: 0 }
    editor.scrollIntoView({ from: pos, to: pos }, true)
  })
  await area.locator('a').filter({ hasText: 'open sample' }).click({ timeout: 7000 })
  await expect.poll(() => page.evaluate(() => window.openedLinks.at(-1))).toBe('https://koalablog.invalid/callout')
  assert.equal(await page.evaluate(() => window.blockRenders), 0)
  assert.deepEqual(requests, [])
  assert.equal(await page.evaluate(() => window.blogLeaf.view.draft.unsaved), false)
}

async function main() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'koalablog-layout-')))
  const vault = path.join(root, 'Vault')
  const profile = path.join(root, 'profile')
  const plugin = path.join(vault, '.obsidian/plugins/koalablog')
  let child, browser
  try {
    await fs.mkdir(plugin, { recursive: true })
    await fs.mkdir(profile)
    const dist = process.env.KOALA_PLUGIN_DIST || path.resolve(__dirname, '../dist/koalablog')
    for (const file of ['main.js', 'manifest.json', 'styles.css'])
      await fs.copyFile(path.join(dist, file), path.join(plugin, file))
    const theme = process.env.KOALA_TEST_THEME
    if (theme) {
      const name = path.basename(path.resolve(theme))
      const target = path.join(vault, '.obsidian/themes', name)
      await fs.mkdir(target, { recursive: true })
      await fs.copyFile(path.join(theme, 'manifest.json'), path.join(target, 'manifest.json'))
      const css = await fs.readFile(path.join(theme, 'theme.css'), 'utf8')
      await fs.writeFile(path.join(target, 'theme.css'), `${css}\nbody { --koala-test-theme-loaded: yes }`)
      await fs.writeFile(path.join(vault, '.obsidian/appearance.json'), JSON.stringify({ cssTheme: name }))
    }
    await fs.writeFile(path.join(vault, '.obsidian/community-plugins.json'), '["koalablog"]')
    await fs.writeFile(path.join(profile, 'obsidian.json'), JSON.stringify({
      updateDisabled: true,
      vaults: { [randomBytes(8).toString('hex')]: { path: vault, ts: Date.now(), open: true } },
    }))
    const packages = path.join(os.homedir(), 'Library/Application Support/obsidian')
    const builds = (await fs.readdir(packages).catch(() => []))
      .filter(name => /^obsidian-\d+\.\d+\.\d+\.asar$/.test(name))
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    if (builds.length)
      await fs.copyFile(path.join(packages, builds.at(-1)), path.join(profile, builds.at(-1)))
    child = spawn(process.env.OBSIDIAN_BINARY || '/Applications/Obsidian.app/Contents/MacOS/Obsidian', [
      `--user-data-dir=${profile}`,
      '--disable-background-networking',
      '--lang=en-US',
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
    ], { stdio: 'ignore' })
    const ready = path.join(profile, 'DevToolsActivePort')
    await expect.poll(() => fs.readFile(ready, 'utf8').catch(() => ''), { timeout: 30000 }).toContain('/devtools/')
    const [port, socket] = (await fs.readFile(ready, 'utf8')).trim().split('\n')
    browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}${socket}`)
    const context = browser.contexts()[0]
    let page
    await expect.poll(() => {
      page = context.pages().find(p => p.url().startsWith('app://obsidian.md/index.html'))
      return Boolean(page)
    }, { timeout: 25000 }).toBe(true)
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.waitForFunction(v => window.app?.vault?.adapter.getBasePath() === v, vault)
    const trust = page.getByRole('button', { name: /trust.*author|trust.*plugins/i }).first()
    if (await trust.waitFor({ timeout: 5000 }).then(() => true, () => false))
      await trust.click()
    await page.waitForFunction(() => window.app.plugins.plugins.koalablog)
    await page.bringToFront()
    if (theme)
      await page.waitForFunction(() => getComputedStyle(document.body).getPropertyValue('--koala-test-theme-loaded').trim() === 'yes')
    await page.evaluate(async () => {
      window.app.setting.close()
      const style = document.createElement('style')
      style.textContent = '.layout-test-theme { --line-height-normal: 1.8; --h2-size: 1.75em; --list-indent: 2.5em; --p-spacing: 2rem; }'
      document.head.appendChild(style)
      window.app.workspace.leftSplit.collapse()
      await window.app.vault.createFolder('blog')
      window.vaultLeaf = window.app.workspace.getLeaf('tab')
      const p = window.app.plugins.plugins.koalablog
      // Stub only the network boundary. Both editors open through their usual entry points.
      p.connection = async () => ({ siteId: 'layout-test' })
      p.config.siteUrl = 'https://koalablog.invalid'
      const network = p.site ?? p // Accept the 0.1.10 baseline through KOALA_PLUGIN_DIST.
      network.readFile = async () => window.article
    })
    const failures = []
    let id = 0
    for (const [name, lines] of Object.entries(cases)) {
      const source = ['begin', '', ...lines, '', 'end'].join('\n')
      await page.evaluate(async ({ name, source, id }) => {
        const file = await window.app.vault.create(`blog/${name}.md`, source)
        await window.vaultLeaf.openFile(file)
        window.article = { id, path: `/blog/${name}`, content: source, revision: 1, renderer: 'markdown' }
        window.blogLeaf = await window.app.plugins.plugins.koalablog.openFile('layout-test', id, 'tab')
      }, { name, source, id: ++id })
      for (const [activeLine, themed] of [[0, false], [2, false], [0, true]]) {
        const native = await measure(page, false, activeLine, themed)
        const remote = await measure(page, true, activeLine, themed)
        assert.ok(native.begin && native.end && Object.keys(native).some(k => k.startsWith('m')), name)
        for (const key of new Set([...Object.keys(native), ...Object.keys(remote)])) {
          if (JSON.stringify(native[key]) !== JSON.stringify(remote[key]))
            failures.push({ name, activeLine, themed, key, native: native[key], remote: remote[key] })
        }
      }
      await page.evaluate(() => window.blogLeaf.detach())
    }
    if (failures.length)
      console.error(JSON.stringify(failures.slice(0, 20), null, 1))
    await checkResources(page)
    await checkMobileLayout(page)
    await checkMobileTree(page)
    process.stdout.write('Verified focus, keyboard insets, scrolling and tree alignment in Obsidian mobile emulation\n')
    assert.deepEqual(errors, [])
    assert.equal(failures.length, 0, 'native layout differences')
    process.stdout.write(`Matched native text positions and dimensions for ${Object.keys(cases).join(', ')}\n`)
  }
  finally {
    await browser?.close()
    if (child && child.exitCode === null && child.signalCode === null) {
      const done = once(child, 'exit')
      child.kill('SIGTERM')
      await Promise.race([done, delay(3000)])
    }
    await fs.rm(root, { recursive: true, force: true })
  }
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
