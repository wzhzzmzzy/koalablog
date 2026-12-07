const assert = require('node:assert/strict')
const { expect } = require('@playwright/test')

// Obsidian's mobile UI reloads the app. Only the temporary Vault is affected.
async function checkMobileLayout(page) {
  await page.setViewportSize({ width: 393, height: 852 })
  await Promise.all([page.waitForEvent('domcontentloaded'), page.evaluate(() => window.app.emulateMobile(true))])
  await page.waitForFunction(() => window.app?.isMobile && window.app.workspace?.layoutReady && window.app.plugins?.plugins?.koalablog)

  const geometry = () => page.evaluate(() => {
    const view = window.app.workspace.activeLeaf.view
    const scroller = window.noteScroller()
    const { top, bottom, width } = scroller.getBoundingClientRect()
    return { top, bottom, width, outerOverflow: getComputedStyle(view.contentEl).overflowY }
  })
  // Exercise the two host insets independently, including a late safe-area reset.
  const keyboard = (height, inset) => page.evaluate(([height, inset]) => {
    document.documentElement.style.setProperty('--keyboard-height', `${height}px`)
    document.body.style.setProperty('--safe-area-inset-bottom', `${inset}px`)
  }, [height, inset])

  await page.evaluate(async () => {
    const { vault, workspace, plugins } = window.app
    window.noteScroller = () => {
      const view = workspace.activeLeaf.view
      return view.getMode() === 'source' ? view.editMode.cm.scrollDOM : view.previewMode.containerEl
    }
    const content = Array.from({ length: 100 }, (_, i) => `Paragraph ${i}`).join('\n\n')
    const leaf = workspace.getLeaf('tab')
    await leaf.openFile(await vault.create('mobile.md', content), { active: true })
    const plugin = plugins.plugins.koalablog
    plugin.connection = async () => ({ siteId: 'layout-test' })
    plugin.site.readFile = async (_, id) => {
      await new Promise((resolve) => {
        window.finishRead = resolve
      })
      return { id, path: '/mobile', content, revision: 1, renderer: 'markdown' }
    }
  })
  const native = await geometry()
  await keyboard(320, 320)
  const reduced = await geometry()
  assert.ok(reduced.bottom < native.bottom)
  await page.evaluate(() => {
    window.blogOpen = window.app.plugins.plugins.koalablog.openFile('layout-test', 101, false, true)
  })
  await page.waitForFunction(() => window.finishRead)
  assert.deepEqual(await geometry(), reduced)
  const editorFocused = () => page.evaluate(() => window.app.workspace.activeLeaf.view.editor.hasFocus())
  await page.evaluate(() => window.app.workspace.activeLeaf.view.editor.focus())
  assert.equal(await editorFocused(), false, 'the empty editor must not accept input during loading')
  await page.evaluate(async () => {
    window.finishRead()
    window.blogLeaf = await window.blogOpen
  })
  assert.equal(await editorFocused(), false, 'opening an article must not raise the mobile keyboard')
  assert.deepEqual(await geometry(), reduced)
  await keyboard(0, 320)
  assert.deepEqual(await geometry(), native, 'the old inset must not leave a keyboard-sized gap')
  await keyboard(0, 34)
  assert.deepEqual(await geometry(), native)

  await page.locator('.workspace-leaf.mod-active .cm-line').first().click()
  await expect.poll(editorFocused).toBe(true)
  await keyboard(320, 320)
  await page.keyboard.type('hello')
  await expect.poll(() => page.evaluate(() => window.blogLeaf.view.draft.text)).toContain('hello')
  await page.evaluate(() => document.activeElement.blur())
  await keyboard(0, 34)
  await expect.poll(geometry).toEqual(native)

  for (const mode of ['source', 'preview']) {
    if (mode === 'preview') {
      await page.evaluate(async () => {
        const leaf = window.blogLeaf
        const state = leaf.getViewState()
        await leaf.setViewState({ ...state, state: { ...state.state, mode: 'preview' } })
      })
      await expect.poll(geometry).toEqual(native)
    }
    for (const top of [560, 0]) {
      await page.evaluate((top) => {
        window.noteScroller().scrollTop = top
      }, top)
      await expect.poll(() => page.evaluate(() => document.body.classList.contains('is-hidden-nav')), { message: `${mode} scroll to ${top}` }).toBe(top > 0)
    }
  }
}

module.exports = { checkMobileLayout }
