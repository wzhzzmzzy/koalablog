import type { Locator, Page } from '@playwright/test'
import type { RendererMode } from '../../src/lib/files/types'
import { Buffer } from 'node:buffer'
import { eq, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/libsql'
import { markdown } from '../../src/db/schema'
import { calculateSourceHash } from '../../src/lib/files/source-hash'
import { expect, test } from './fixture'

const onePixelPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nJ8AAAAASUVORK5CYII=',
  'base64',
)

async function editorText(source: Locator) {
  return source.evaluate((element) => {
    // CodeMirror renders each logical line in a separate element.
    // eslint-disable-next-line unicorn/prefer-dom-node-text-content
    return (element as HTMLElement).innerText
  })
}

async function expectEditorText(source: Locator, expected: string) {
  await expect.poll(() => editorText(source)).toBe(expected)
}

async function editorSelectionStart(source: Locator) {
  return source.evaluate((element) => {
    const selection = document.getSelection()
    if (!selection?.anchorNode || !element.contains(selection.anchorNode))
      return -1
    const beforeSelection = document.createRange()
    beforeSelection.selectNodeContents(element)
    beforeSelection.setEnd(selection.anchorNode, selection.anchorOffset)
    return beforeSelection.toString().length
  })
}

async function expectEditorSelectionStart(source: Locator, expected: number) {
  await expect.poll(() => editorSelectionStart(source)).toBe(expected)
}

async function dispatchImageTransfer(
  source: Locator,
  type: 'paste' | 'drop',
  name: string,
  coordinates?: { x: number, y: number },
) {
  await source.evaluate((element, options) => {
    const binary = atob(options.base64)
    const bytes = Uint8Array.from(binary, character => character.charCodeAt(0))
    const transfer = new DataTransfer()
    transfer.items.add(new File([bytes], options.name, { type: 'image/png' }))
    const event = options.type === 'paste'
      ? new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer })
      : new DragEvent('drop', {
        bubbles: true,
        cancelable: true,
        clientX: options.coordinates?.x,
        clientY: options.coordinates?.y,
        dataTransfer: transfer,
      })
    element.dispatchEvent(event)
  }, { type, name, coordinates, base64: onePixelPng.toString('base64') })
}

async function replaceServerRendererAndSourceState(id: number, content: string, renderer?: RendererMode) {
  const database = drizzle({ connection: { url: 'file:.playwright/local.db' } })
  const [current] = await database.select({ renderer: markdown.renderer })
    .from(markdown)
    .where(eq(markdown.id, id))
  if (!current) {
    database.$client.close()
    throw new Error(`Missing File ${id}`)
  }
  const nextRenderer = renderer ?? current.renderer
  const [updated] = await database.update(markdown).set({
    renderer: nextRenderer,
    content,
    sourceHash: await calculateSourceHash(nextRenderer, content),
    revision: sql`${markdown.revision} + 1`,
  }).where(eq(markdown.id, id)).returning({ revision: markdown.revision })
  database.$client.close()
  return updated.revision
}

async function storedEditBuffer(page: Page, fileId: number) {
  return page.evaluate(({ key, id }) => {
    const stored = localStorage.getItem(key)
    if (!stored)
      return null
    const value = JSON.parse(stored) as { buffers?: Array<{ fileId?: number }> }
    return value.buffers?.find(buffer => buffer.fileId === id) ?? null
  }, { key: 'koala-editor-edit-buffers', id: fileId })
}

async function gateUpload(page: Page) {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/_actions/oss.upload/', async (route) => {
    await gate
    await route.continue()
  })
  return release
}

async function chooseMoreAction(page: Page, name: string) {
  await page.getByRole('button', { name: 'More File actions' }).click()
  await page.getByRole('menuitem', { name }).click()
}

async function chooseRenderer(page: Page, renderer: 'Markdown' | 'Svelte') {
  await page.getByRole('button', { name: 'More File actions' }).click()
  await page.getByRole('menuitemradio', { name: renderer }).click()
}

async function expectRenderer(page: Page, renderer: 'Markdown' | 'Svelte') {
  await page.getByRole('button', { name: 'More File actions' }).click()
  await expect(page.getByRole('menuitemradio', { name: renderer })).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('Escape')
}

async function chooseUpload(page: Page) {
  await chooseMoreAction(page, 'Upload Image')
}

async function setBufferPath(page: Page, path: string) {
  await page.getByTestId('editor-path-edit').click()
  const input = page.getByRole('textbox', { name: 'File Path' })
  await input.fill(path)
  await input.press('Enter')
}

test('File Path Escape cancels inline editing and restores the path trigger focus', async ({ page }) => {
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const path = page.getByTestId('editor-path-edit')
  await path.click()
  const input = page.getByRole('textbox', { name: 'File Path' })
  await expect(input).toHaveValue('/phase-two')
  await expect(input).toHaveCSS('outline-style', 'none')
  await input.fill('/discarded-path')
  await input.press('Escape')

  await expect(input).toHaveCount(0)
  await expect(path).toHaveText('/phase-two')
  await expect(path).toBeFocused()
})

test('File Path input follows the selected File and renames that File', async ({ page }) => {
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  await page.getByTestId('editor-path-edit').click()
  const input = page.getByRole('textbox', { name: 'File Path' })
  await expect(input).toHaveValue('/phase-two')

  await page.getByRole('button', { name: 'second', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'File Source for /second' })).toBeVisible()
  await expect(input).toHaveValue('/second')

  const saveResponse = page.waitForResponse(response =>
    response.request().method() === 'POST' && response.url().includes('/_actions/form.save'),
  )
  await input.fill('/second-renamed')
  await input.press('Enter')
  await saveResponse
  await expect(page.getByTestId('editor-path-edit')).toHaveText('/second-renamed')
  await expect(page.getByText('Source saved.')).toBeVisible()
  await expect(page.getByText('Unsaved changes')).toBeHidden()
  await expect(page).toHaveURL(/\/dashboard\/edit\?path=%2Fsecond-renamed$/)
})

test('applying a File Path derives the new Title and saves the rename immediately', async ({ page }) => {
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const saveResponse = page.waitForResponse(response =>
    response.request().method() === 'POST' && response.url().includes('/_actions/form.save'),
  )
  await setBufferPath(page, '/renamed-from-path')
  await saveResponse

  await expect(page.getByRole('button', { name: 'renamed-from-path', exact: true })).toBeVisible()
  await expect(page.getByText('Unsaved changes')).toBeHidden()
  await expect(page).toHaveURL(/\/dashboard\/edit\?path=%2Frenamed-from-path$/)

  await page.reload()
  await page.waitForLoadState('networkidle')
  await expect(page.getByTestId('editor-path-edit')).toHaveText('/renamed-from-path')
  await expect(page.getByRole('button', { name: 'renamed-from-path', exact: true })).toBeVisible()
})

test('File Source exposes the stable editor contract', async ({ page }) => {
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  await expectEditorText(source, 'First line\nSecond line')
  await expect(source).toBeEditable()

  await source.focus()
  await source.fill('First line\nSecond line updated')

  await expectEditorText(source, 'First line\nSecond line updated')
})

test('typing while Save is in flight keeps the newer Source, cursor, and saved revision', async ({ page }) => {
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/_actions/form.save/**', async (route) => {
    await gate
    await route.continue()
  })

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  await source.fill('submitted Source')
  await page.getByRole('button', { name: 'Save File' }).click()
  await expect(page.getByRole('button', { name: 'Save File' })).toBeDisabled()

  await source.pressSequentially('\nnewer typing')
  const expectedSource = 'submitted Source\nnewer typing'
  await expectEditorText(source, expectedSource)
  const selectionBeforeResponse = await editorSelectionStart(source)
  release()

  await expect(page.getByText('Source saved.')).toBeVisible()
  await expectEditorText(source, expectedSource)
  await expect(source).toBeFocused()
  await expectEditorSelectionStart(source, selectionBeforeResponse)
  await expect(page.getByText('Unsaved changes')).toBeVisible()

  await expect(page.getByRole('button', { name: 'Save File' })).toBeEnabled()
  await page.getByRole('button', { name: 'Save File' }).click()
  await expect(page.getByText('Unsaved changes')).toBeHidden()
})

test('typing [[ completes a File Reference into its canonical Source form', async ({ page }) => {
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  await source.fill('See ')
  await source.pressSequentially('[[')

  const tooltip = page.locator('.cm-tooltip-autocomplete')
  await expect(tooltip).toBeVisible()
  await expect(tooltip).toContainText('second')
  await expect(tooltip).toContainText('/memo/secret')
  await expect(tooltip).not.toContainText('phase-two')
  await expect(tooltip).not.toContainText('trashed')

  await source.pressSequentially('second')
  await expect(tooltip).toContainText('second')
  await expect(tooltip).not.toHaveClass(/cm-tooltip-autocomplete-disabled/)
  await source.press('Enter')

  await expect(tooltip).toBeHidden()
  await expectEditorText(source, 'See [[/second]]')

  await page.getByRole('button', { name: 'Save File' }).click()
  await expect(page.getByText('Source saved.')).toBeVisible()

  await page.getByRole('button', { name: 'preview' }).click()
  const reference = page.locator('#preview-md a.outgoing-link', { hasText: '/second' })
  await expect(reference).toHaveAttribute('href', '/second')
})

test('a [[ query without matches offers a local empty state', async ({ page }) => {
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  await source.fill('')
  await source.pressSequentially('[[')

  const tooltip = page.locator('.cm-tooltip-autocomplete')
  await expect(tooltip).toBeVisible()

  await source.pressSequentially('zzzzz')
  await expect(tooltip).toContainText('No matching Files')
  await expect(tooltip).not.toHaveClass(/cm-tooltip-autocomplete-disabled/)
  await source.press('Enter')

  await expectEditorText(source, '[[zzzzz]]')
})

test('dirty File keeps the Save icon alongside its label', async ({ page }) => {
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  const saveButton = page.getByRole('button', { name: 'Save File' })
  await source.fill('Unsaved Source')

  await expect(page.getByText('Unsaved changes')).toBeVisible()
  await expect(saveButton).toHaveClass(/editor-tool-button--primary/)
  await expect.poll(async () => (await saveButton.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(76)
  await expect(saveButton.locator('svg')).toBeVisible()
})

test('Renderer Mode changes only the Edit Buffer and survives File switching and reload', async ({ page }) => {
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  const originalSource = await editorText(source)
  await expectRenderer(page, 'Markdown')

  await chooseRenderer(page, 'Svelte')
  await expectRenderer(page, 'Svelte')
  await expectEditorText(source, originalSource)

  await page.getByRole('button', { name: 'second', exact: true }).click()
  await page.getByRole('button', { name: 'phase-two', exact: true }).click()
  await expectRenderer(page, 'Svelte')
  await expectEditorText(source, originalSource)

  await page.reload()
  await page.waitForLoadState('networkidle')
  await expectRenderer(page, 'Svelte')
  await expectEditorText(page.getByRole('textbox', { name: 'File Source for /phase-two' }), originalSource)
})

test('Markdown startup lazy-loads the Svelte language only after Renderer switches', async ({ page }) => {
  const svelteLanguageRequests: string[] = []
  page.on('request', (request) => {
    if (/svelte-language|codemirror-lang-svelte/.test(request.url()))
      svelteLanguageRequests.push(request.url())
  })

  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')
  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  await source.fill('ordinary Markdown edit')
  await expectEditorText(source, 'ordinary Markdown edit')
  expect(svelteLanguageRequests).toHaveLength(0)

  await chooseRenderer(page, 'Svelte')
  await expect.poll(() => svelteLanguageRequests.length).toBeGreaterThan(0)
})

test('Svelte diagnostics are debounced, mapped, and cannot leak into a switched File', async ({ page }) => {
  test.setTimeout(90_000)
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  await chooseRenderer(page, 'Svelte')
  await source.fill('<svelte:head><title>Unsupported</title></svelte:head>')
  await expect.poll(() => page.locator('.cm-lint-marker-error').count(), { timeout: 60_000 }).toBeGreaterThan(0)

  await source.fill('<svelte:head><title>stale</title></svelte:head>')
  await page.getByRole('button', { name: 'second', exact: true }).click()
  const secondSource = page.getByRole('textbox', { name: 'File Source for /second' })
  await expectEditorText(secondSource, 'Second file')
  await page.waitForTimeout(700)
  await expect(page.locator('.cm-lint-marker')).toHaveCount(0)
})

test('Blink IME composition commits once without replacing Source', async ({ page }) => {
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  await source.fill('IME: ')
  await source.press('ArrowLeft')
  await source.press('ArrowRight')

  const client = await page.context().newCDPSession(page)
  await client.send('Input.imeSetComposition', {
    text: 'zhongwen',
    selectionStart: 8,
    selectionEnd: 8,
  })
  await expectEditorText(source, 'IME: zhongwen')
  await client.send('Input.imeSetComposition', {
    text: '中文',
    selectionStart: 2,
    selectionEnd: 2,
  })
  await expectEditorText(source, 'IME: 中文')
  await client.send('Input.insertText', { text: '中文' })
  await client.detach()

  await expectEditorText(source, 'IME: 中文')
  await expect(source).toBeFocused()
  await source.press('Meta+z')
  await expectEditorText(source, 'IME: ')
})

test('FileEditor saves the selected Renderer exactly once while preserving focus', async ({ page }) => {
  const savePayloads: Array<string | null> = []
  const svelteWorkerRequests: string[] = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/_actions/form.save'))
      savePayloads.push(request.postData())
    if (/artifact\.worker/.test(request.url()))
      svelteWorkerRequests.push(request.url())
  })

  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')
  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })

  await source.focus()
  await page.keyboard.press('Control+s')
  expect(savePayloads).toHaveLength(0)

  await source.fill('First line\nSecond line')
  await chooseRenderer(page, 'Svelte')
  await source.focus()
  const saveResponse = page.waitForResponse(response => response.request().method() === 'POST' && response.url().includes('/_actions/form.save'))
  await page.keyboard.press('Meta+s')
  const saveResponseBody = await (await saveResponse).text()
  const flattenedSaveResponse = JSON.parse(saveResponseBody) as unknown[]
  const savedFileReference = flattenedSaveResponse[0] as { sourceHash: number }
  await expect.poll(() => savePayloads.length).toBe(1)
  await expect(source).toBeFocused()
  expect(savePayloads[0]).toMatch(/name="renderer"\r?\n\r?\nsvelte/)
  expect(savePayloads[0]).toMatch(/name="content"\r?\n\r?\nFirst line\r?\nSecond line/)
  expect(flattenedSaveResponse[savedFileReference.sourceHash]).toEqual(expect.stringMatching(/^[0-9a-f]{64}$/))
  await expect.poll(() => svelteWorkerRequests.length, { timeout: 20_000 }).toBeGreaterThan(0)
})

test('Renderer Replacement immediately exposes the retired File in Recycle Bin', async ({ page }) => {
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  await chooseRenderer(page, 'Svelte')
  await source.fill('<h1>Replacement Source</h1>')
  await page.getByRole('button', { name: 'Save File' }).click()
  await expect(page.getByText('Source saved.')).toBeVisible()

  const recycleBin = page.locator('.editor-recycle-bin')
  await expect(recycleBin).toBeVisible()
  await recycleBin.getByRole('button', { name: /Recycle Bin/ }).click()
  await expect(recycleBin.getByRole('button', { name: /phase-two/ })).toBeVisible()
})

test('a recycled File exposes a read-only Source editor', async ({ page }) => {
  await page.goto('/dashboard/edit?id=2')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /trashed' })
  await expectEditorText(source, 'Read-only Source')
  await expect(source).not.toBeEditable()
  await page.getByRole('button', { name: 'More File actions' }).click()
  const svelteRenderer = page.getByRole('menuitemradio', { name: 'Svelte' })
  await expect(svelteRenderer).toBeVisible()
  await expect(svelteRenderer).toBeDisabled()
  await page.keyboard.press('Escape')
  await source.focus()
  await source.pressSequentially(' changed')
  await expectEditorText(source, 'Read-only Source')
})

test('switching Files restores Source, selection, and undo by File ID', async ({ page }) => {
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  let source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  await source.fill('abc')
  await source.press('ArrowLeft')
  await source.press('ArrowLeft')
  await expectEditorSelectionStart(source, 1)
  await chooseRenderer(page, 'Svelte')
  await source.focus()
  await expectEditorSelectionStart(source, 1)

  const secondButton = page.getByRole('button', { name: 'second', exact: true })
  await secondButton.click()
  await expect(page.getByRole('textbox', { name: 'File Source for /second' })).toBeFocused()
  await expectRenderer(page, 'Markdown')
  await expect(page.getByRole('textbox', { name: 'File Source for /second' })).toBeVisible()
  const phaseTwoButton = page.getByRole('button', { name: 'phase-two', exact: true })
  await phaseTwoButton.click()
  await expect(page.getByRole('textbox', { name: 'File Source for /phase-two' })).toBeFocused()
  await expectRenderer(page, 'Svelte')

  source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  await expectEditorSelectionStart(source, 1)
  await page.getByRole('button', { name: 'Preview File' }).click()
  await expect(page.getByTestId('editor-preview-overlay')).toBeVisible()
  await page.getByRole('button', { name: 'Edit Source' }).click()
  await expect(source).toBeFocused()
  await expectEditorSelectionStart(source, 1)
  await source.pressSequentially('X')
  await expectEditorText(source, 'aXbc')

  await source.press('Meta+z')
  await expectEditorText(source, 'abc')
})

test('toolbar inserts a multi-image batch as one undoable action', async ({ page }) => {
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  await source.fill('before')

  const chooserPromise = page.waitForEvent('filechooser')
  await chooseUpload(page)
  const chooser = await chooserPromise
  expect(chooser.isMultiple()).toBe(true)
  await chooser.setFiles([
    { name: 'first.png', mimeType: 'image/png', buffer: onePixelPng },
    { name: 'second.png', mimeType: 'image/png', buffer: onePixelPng },
  ])

  await expect(source).toBeFocused()
  await expect.poll(async () => {
    const text = await editorText(source)
    return text.match(/!\[\]\(\/api\/oss\/[^)]+\)/g)?.length ?? 0
  }).toBe(2)
  expect(await editorText(source)).not.toContain('Uploading')
  const completedBatch = await editorText(source)

  await source.press('Meta+z')
  await expectEditorText(source, 'before')

  await source.press('Meta+Shift+z')
  await expectEditorText(source, completedBatch)
  expect(await editorText(source)).not.toContain('Uploading')
})

test('an image upload keeps its originating Svelte Renderer through a later toggle and redo', async ({ page }) => {
  const releaseUpload = await gateUpload(page)
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  await source.fill('before')
  await chooseRenderer(page, 'Svelte')
  const responsePromise = page.waitForResponse(response => response.url().includes('/_actions/oss.upload'))
  const chooserPromise = page.waitForEvent('filechooser')
  await chooseUpload(page)
  await (await chooserPromise).setFiles({ name: 'svelte.png', mimeType: 'image/png', buffer: onePixelPng })

  await expect.poll(() => editorText(source))
    .toContain('<img src="koala-upload:')
  await expect.poll(() => editorText(source))
    .toContain('alt="Uploading svelte.png…" />')
  await chooseRenderer(page, 'Markdown')

  releaseUpload()
  await responsePromise
  await expect(page.getByText('Uploaded Successfully')).toBeVisible()
  await expect.poll(() => editorText(source))
    .toMatch(/^before<img src="\/api\/oss\/[^"]+" alt="" \/>$/)
  expect(await editorText(source)).not.toContain('![](')
  const completed = await editorText(source)

  await source.press('Meta+z')
  await expectEditorText(source, 'before')
  await source.press('Meta+Shift+z')
  await expectEditorText(source, completed)
})

test('undo during upload discards the late result', async ({ page }) => {
  const releaseUpload = await gateUpload(page)
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  await source.fill('before')
  const responsePromise = page.waitForResponse(response => response.url().includes('/_actions/oss.upload'))
  const chooserPromise = page.waitForEvent('filechooser')
  await chooseUpload(page)
  await (await chooserPromise).setFiles({ name: 'late.png', mimeType: 'image/png', buffer: onePixelPng })

  await expect.poll(() => editorText(source)).toContain('Uploading late.png')
  await expect(page.getByRole('region', { name: 'Image uploads' })).toContainText('late.png')
  await expect(page.getByRole('region', { name: 'Image uploads' })).toContainText(/Uploading|Processing/)
  await expect(page.getByRole('button', { name: 'Save File' })).toBeDisabled()
  await source.press('Meta+z')
  await expectEditorText(source, 'before')

  releaseUpload()
  await responsePromise
  await expect(page.getByText('Uploaded Successfully')).toBeVisible()
  await expectEditorText(source, 'before')
})

test('redo during upload waits for final Markdown without restoring a placeholder', async ({ page }) => {
  const releaseUpload = await gateUpload(page)
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  await source.fill('before')
  const responsePromise = page.waitForResponse(response => response.url().includes('/_actions/oss.upload'))
  const chooserPromise = page.waitForEvent('filechooser')
  await chooseUpload(page)
  await (await chooserPromise).setFiles({ name: 'redo-pending.png', mimeType: 'image/png', buffer: onePixelPng })

  await expect.poll(() => editorText(source)).toContain('Uploading redo-pending.png')
  await source.press('Meta+z')
  await expectEditorText(source, 'before')
  await source.press('Meta+Shift+z')
  await expectEditorText(source, 'before')
  expect(await editorText(source)).not.toContain('Uploading')

  releaseUpload()
  await responsePromise
  await expect(page.getByText('Uploaded Successfully')).toBeVisible()
  await expect.poll(async () => (await editorText(source)).match(/!\[\]\(\/api\/oss\/[^)]+\)/g)?.length ?? 0).toBe(1)
  expect(await editorText(source)).not.toContain('Uploading')
})

test('a new edit branch discards the previous image redo batch', async ({ page }) => {
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  await source.fill('base')

  let chooserPromise = page.waitForEvent('filechooser')
  await chooseUpload(page)
  await (await chooserPromise).setFiles({ name: 'first-branch.png', mimeType: 'image/png', buffer: onePixelPng })
  await expect.poll(async () => (await editorText(source)).includes('![](/api/oss/')).toBe(true)
  await source.press('Meta+z')
  await expectEditorText(source, 'base')

  await source.pressSequentially(' branch')
  chooserPromise = page.waitForEvent('filechooser')
  await chooseUpload(page)
  await (await chooserPromise).setFiles({ name: 'second-branch.png', mimeType: 'image/png', buffer: onePixelPng })
  await expect.poll(async () => (await editorText(source)).includes('![](/api/oss/')).toBe(true)
  const secondBranch = await editorText(source)

  await source.press('Meta+z')
  await expectEditorText(source, 'base branch')
  await source.press('Meta+Shift+z')
  await expectEditorText(source, secondBranch)
})

test('removing a placeholder discards its late upload result', async ({ page }) => {
  const releaseUpload = await gateUpload(page)
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  const responsePromise = page.waitForResponse(response => response.url().includes('/_actions/oss.upload'))
  const chooserPromise = page.waitForEvent('filechooser')
  await chooseUpload(page)
  await (await chooserPromise).setFiles({ name: 'removed.png', mimeType: 'image/png', buffer: onePixelPng })

  await expect.poll(() => editorText(source)).toContain('Uploading removed.png')
  await source.fill('user kept this text')
  releaseUpload()
  await responsePromise
  await expect(page.getByText('Uploaded Successfully')).toBeVisible()

  await expectEditorText(source, 'user kept this text')
})

test('failed image upload retains a retryable placeholder and can recover', async ({ page }) => {
  let failUpload = true
  await page.route('**/_actions/oss.upload/', async (route) => {
    if (failUpload) {
      failUpload = false
      await route.abort('failed')
      return
    }
    await route.continue()
  })
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  await source.fill('before')
  const chooserPromise = page.waitForEvent('filechooser')
  await chooseUpload(page)
  await (await chooserPromise).setFiles({ name: 'failed.png', mimeType: 'image/png', buffer: onePixelPng })

  await expect.poll(() => editorText(source))
    .toMatch(/^before!\[Upload failed: failed\.png\]\(koala-upload-failed:[^)]+\)$/)
  const uploadRegion = page.getByRole('region', { name: 'Image uploads' })
  await expect(uploadRegion).toContainText('Upload failed')
  await expect(uploadRegion.getByRole('button', { name: 'Retry failed.png' })).toBeVisible()
  await expect(uploadRegion.getByRole('button', { name: 'Remove failed.png' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Save File' })).toBeDisabled()

  await uploadRegion.getByRole('button', { name: 'Retry failed.png' }).click()
  await expect.poll(() => editorText(source))
    .toMatch(/^before!\[\]\(\/api\/oss\/[^)]+\)$/)
  await expect(uploadRegion).toHaveCount(0)
})

test('editing a pending placeholder keeps Save blocked after upload success', async ({ page }) => {
  const releaseUpload = await gateUpload(page)
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  await source.fill('before')
  const responsePromise = page.waitForResponse(response => response.url().includes('/_actions/oss.upload'))
  const chooserPromise = page.waitForEvent('filechooser')
  await chooseUpload(page)
  await (await chooserPromise).setFiles({ name: 'edited.png', mimeType: 'image/png', buffer: onePixelPng })

  await expect.poll(() => editorText(source)).toContain('koala-upload:')
  await source.fill((await editorText(source)).replace('Uploading edited.png…', 'Edited pending image'))
  releaseUpload()
  await responsePromise

  await expect.poll(() => editorText(source)).toContain('koala-upload:')
  const uploadRegion = page.getByRole('region', { name: 'Image uploads' })
  await expect(uploadRegion).toContainText('Upload failed')
  await expect(uploadRegion).toContainText('placeholder was changed')
  const saveButton = page.getByRole('button', { name: 'Save File' })
  await expect(saveButton).toHaveAttribute('aria-disabled', 'true')
  await expect(saveButton).toHaveAttribute('aria-describedby', 'editor-save-blocked-reason')
  await expect(page.locator('#editor-save-blocked-reason')).toContainText('image upload')

  await uploadRegion.getByRole('button', { name: 'Remove edited.png' }).click()
  await expect(uploadRegion).toContainText('Remove the temporary image markup manually')
  await expect.poll(() => editorText(source)).toContain('koala-upload:')
  await expect(saveButton).toHaveAttribute('aria-disabled', 'true')
})

test('removing an undone failed upload prevents redo from restoring its marker', async ({ page }) => {
  await page.route('**/_actions/oss.upload/', route => route.abort('failed'))
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  await source.fill('before')
  const chooserPromise = page.waitForEvent('filechooser')
  await chooseUpload(page)
  await (await chooserPromise).setFiles({ name: 'undone.png', mimeType: 'image/png', buffer: onePixelPng })

  await expect.poll(() => editorText(source)).toContain('koala-upload-failed:')
  await source.press('Meta+z')
  await expectEditorText(source, 'before')
  const uploadRegion = page.getByRole('region', { name: 'Image uploads' })
  await uploadRegion.getByRole('button', { name: 'Remove undone.png' }).click()
  await expect(uploadRegion).toHaveCount(0)

  await source.press('Meta+Shift+z')
  await expectEditorText(source, 'before')
  expect(await editorText(source)).not.toContain('koala-upload')
})

test('temporary image markup blocks Save even without an upload queue item', async ({ page }) => {
  let saveRequests = 0
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/_actions/form.save'))
      saveRequests++
  })
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  await source.fill('![orphan](koala-upload:orphan-id)')
  const saveButton = page.getByRole('button', { name: 'Save File' })
  await expect(saveButton).toHaveAttribute('aria-disabled', 'true')
  await expect(saveButton).toHaveAttribute('aria-describedby', 'editor-save-blocked-reason')
  await saveButton.focus()
  await expect(saveButton).toBeFocused()
  await page.keyboard.press('Meta+s')
  await expect(page.getByText('Finish, retry, or remove image uploads before saving.')).toBeVisible()
  expect(saveRequests).toBe(0)
})

test('pasting images with the same filename inserts distinct OSS URLs at the Source selection', async ({ page }) => {
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  await source.fill('before')
  await source.press('End')
  await dispatchImageTransfer(source, 'paste', 'image.png')
  await dispatchImageTransfer(source, 'paste', 'image.png')

  await expect.poll(async () => (await editorText(source)).match(/!\[\]\(\/api\/oss\/[^)]+\)/g)?.length ?? 0).toBe(2)
  const text = await editorText(source)
  expect(text).toMatch(/^before!\[\]\(\/api\/oss\//)
  const [firstImage, secondImage] = text.match(/!\[\]\(\/api\/oss\/[^)]+\)/g) ?? []
  expect(secondImage).not.toBe(firstImage)
  await expect(source).toBeFocused()
})

test('dropping an image uses the drop coordinates instead of the stale selection', async ({ page }) => {
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  await source.fill('first\nsecond')
  await source.press('Control+Home')
  const secondLine = source.locator('.cm-line').nth(1)
  const secondLineBox = await secondLine.boundingBox()
  if (!secondLineBox)
    throw new Error('Second Source line has no bounding box')
  await dispatchImageTransfer(source, 'drop', 'dropped.png', {
    x: secondLineBox.x + Math.min(100, secondLineBox.width - 1),
    y: secondLineBox.y + secondLineBox.height / 2,
  })

  await expect.poll(async () => (await editorText(source)).match(/!\[\]\(\/api\/oss\/[^)]+\)/g)?.length ?? 0).toBe(1)
  const text = await editorText(source)
  expect(text.indexOf('![](')).toBeGreaterThan(text.indexOf('second'))
  await expect(source).toBeFocused()
})

test('Markdown search replaces every match', async ({ page }) => {
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  await source.fill('alpha alpha')
  await source.press('Meta+f')
  const find = page.getByRole('textbox', { name: 'Find' })
  await find.fill('alpha')
  await page.getByRole('button', { name: 'replace', exact: true }).click()
  await page.getByRole('textbox', { name: 'Replace' }).fill('beta')
  await page.getByRole('button', { name: 'replace all', exact: true }).click()

  await expectEditorText(source, 'beta beta')
})

test('Markdown brackets, indentation, and multiple selections remain editable', async ({ page }) => {
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  await source.fill('')
  await source.pressSequentially('(')
  await source.pressSequentially('x')
  await expectEditorText(source, '(x)')

  await source.fill('- item')
  await source.press('Home')
  await source.press('Tab')
  await expectEditorText(source, '  - item')
  await source.press('Shift+Tab')
  await expectEditorText(source, '- item')

  await source.fill('word word')
  await source.press('Home')
  for (let index = 0; index < 4; index++) await source.press('Shift+ArrowRight')
  await source.press('Meta+d')
  await source.pressSequentially('X')
  await expectEditorText(source, 'X X')
})

test('folds, line numbers, and the active line restore by File ID', async ({ page }) => {
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  await source.fill('# Heading\nbody\n\n# Next\nend')
  await expect(page.locator('.cm-lineNumbers')).toBeVisible()
  await expect(page.locator('.cm-lineNumbers .cm-activeLineGutter')).toBeVisible()
  await page.locator('[title="Fold line"]').first().click()
  await expect(page.locator('[title="Unfold line"]:visible').first()).toBeVisible()

  await page.getByRole('button', { name: 'second', exact: true }).click()
  await chooseRenderer(page, 'Svelte')
  await page.getByRole('button', { name: 'phase-two', exact: true }).click()

  await expectRenderer(page, 'Markdown')
  await expect(page.locator('[title="Unfold line"]:visible').first()).toBeVisible()
  await page.locator('[title="Unfold line"]:visible').first().click()
  await expect.poll(async () => (await editorText(source)).replace(/\n{2,}/g, '\n'))
    .toBe('# Heading\nbody\n# Next\nend')
})

test('selection remains visible inside the active CodeMirror line', async ({ page }) => {
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  await source.focus()
  await source.press('Control+Home')
  await source.press('End')
  for (let index = 0; index < 4; index++) await source.press('Shift+ArrowLeft')

  const feedback = await page.locator('.cm-editor').evaluate((editor) => {
    const activeLine = editor.querySelector<HTMLElement>('.cm-activeLine')
    const selection = editor.querySelector<HTMLElement>('.cm-selectionBackground')
    if (!activeLine || !selection)
      throw new Error('Expected an active line and selection layer')

    const activeRect = activeLine.getBoundingClientRect()
    const selectionRect = selection.getBoundingClientRect()
    const selectionBackground = getComputedStyle(selection).backgroundColor
    const alphaMatch = selectionBackground.match(/rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)|\/\s*([\d.]+)/)
    const alpha = Number(
      alphaMatch?.[1]
      ?? alphaMatch?.[2]
      ?? 1,
    )

    return {
      activeLine: activeLine.textContent,
      alpha,
      selectionOverlapsActiveLine: selectionRect.top < activeRect.bottom && selectionRect.bottom > activeRect.top,
    }
  })

  expect(feedback.activeLine).toBe('First line')
  expect(feedback.selectionOverlapsActiveLine).toBe(true)
  expect(feedback.alpha).toBe(0)
})

test('narrow screens hide gutters while keeping Source scrolling and editing', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 640 })
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  const longSource = Array.from({ length: 80 }, (_, index) => `line ${index + 1}`).join('\n')
  await source.fill(longSource)
  await expect(page.locator('.cm-gutters')).toBeHidden()
  await source.press('Control+End')
  await expect.poll(() => page.locator('.cm-scroller').evaluate(element => element.scrollTop)).toBeGreaterThan(0)
  await source.pressSequentially(' mobile')
  await expect.poll(() => editorText(source)).toContain('line 80 mobile')
})

test('desktop Source scroll restores independently from selection by File ID', async ({ page }) => {
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  const scroller = page.locator('.cm-scroller')
  const longSource = Array.from({ length: 120 }, (_, index) => `line ${index + 1}`).join('\n')
  await source.fill(longSource)
  await source.press('Control+Home')
  await scroller.hover()
  await page.mouse.wheel(0, 2400)
  await expect.poll(() => scroller.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
  const savedScrollTop = await scroller.evaluate(element => element.scrollTop)

  await page.getByRole('button', { name: 'second', exact: true }).click()
  await chooseRenderer(page, 'Svelte')
  await page.getByRole('button', { name: 'phase-two', exact: true }).click()

  await expectRenderer(page, 'Markdown')
  await expect.poll(() => scroller.evaluate(element => element.scrollTop)).toBeGreaterThan(savedScrollTop / 2)
})

test('same-ID accepted Source replacement clears stale undo history', async ({ page }) => {
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  await source.fill('locally saved Source')
  await page.getByRole('button', { name: 'Save File' }).click()
  await expect(page.getByText('Source saved.')).toBeVisible()

  await replaceServerRendererAndSourceState(1, 'accepted server Source')
  await page.getByRole('button', { name: 'phase-two', exact: true }).click()
  await expectEditorText(source, 'accepted server Source')

  await source.focus()
  await source.press('Meta+z')
  await expectEditorText(source, 'accepted server Source')
})

test('dirty same-ID refresh retains Source and exposes the newer server conflict', async ({ page }) => {
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  await source.fill('local unsaved Source')
  await replaceServerRendererAndSourceState(1, 'newer server Source')
  await page.getByRole('button', { name: 'phase-two', exact: true }).click()

  await expectEditorText(source, 'local unsaved Source')
  await expect(page.getByText(/Server revision \d+ differs from the Edit Buffer base revision \d+\./)).toBeVisible()
  await expect(page.getByText('The local Source is still intact.', { exact: false })).toBeVisible()
})

test('rebasing a conflict keeps the local Renderer and Source', async ({ page }) => {
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  await source.fill('local Source kept during rebase')
  const serverRevision = await replaceServerRendererAndSourceState(1, 'newer Svelte server Source', 'svelte')
  await page.getByRole('button', { name: 'phase-two', exact: true }).click()

  await expect.poll(() => storedEditBuffer(page, 1)).toMatchObject({
    renderer: 'markdown',
    content: 'local Source kept during rebase',
    conflict: { server: { renderer: 'svelte', content: 'newer Svelte server Source' } },
  })

  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: 'Keep local and rebase' }).click()

  await expectEditorText(source, 'local Source kept during rebase')
  await expect.poll(() => storedEditBuffer(page, 1)).toMatchObject({
    renderer: 'markdown',
    content: 'local Source kept during rebase',
    baseRevision: serverRevision,
    conflict: null,
  })
})

test('using the server version removes the local buffer and restores server Source', async ({ page }) => {
  await page.goto('/dashboard/edit?path=/second')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /second' })
  await source.fill('local Source to discard')
  await replaceServerRendererAndSourceState(3, 'server Svelte Source', 'svelte')
  await page.getByRole('button', { name: 'second', exact: true }).click()

  await expect.poll(() => storedEditBuffer(page, 3)).toMatchObject({
    renderer: 'markdown',
    content: 'local Source to discard',
    conflict: { server: { renderer: 'svelte', content: 'server Svelte Source' } },
  })

  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: 'Use server version' }).click()

  await expectEditorText(source, 'server Svelte Source')
  await expect.poll(() => storedEditBuffer(page, 3)).toBeNull()
})

test('renaming a File preserves Source selection, scroll, folds, and undo', async ({ page }) => {
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  const source = page.getByRole('textbox', { name: 'File Source for /phase-two' })
  const originalSource = await editorText(source)
  const lines = ['# Folded', 'hidden', '', '# Long section', ...Array.from({ length: 100 }, (_, index) => `line ${index + 1}`)]
  await source.fill(lines.join('\n'))
  await source.press('Meta+ArrowUp')
  await page.locator('[title="Fold line"]').first().click()
  await expect(page.locator('[title="Unfold line"]:visible').first()).toBeVisible()

  await source.press('Meta+ArrowDown')
  await source.press('Shift+Home')
  const scroller = page.locator('.cm-scroller')
  await expect.poll(() => scroller.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
  const savedScrollTop = await scroller.evaluate(element => element.scrollTop)

  const saveResponse = page.waitForResponse(response =>
    response.request().method() === 'POST' && response.url().includes('/_actions/form.save'),
  )
  await setBufferPath(page, '/phase-two-renamed')
  await saveResponse
  await expect(page.getByText('Source saved.')).toBeVisible()
  await expect(page).toHaveURL(/\/dashboard\/edit\?path=%2Fphase-two-renamed$/)

  const renamedSource = page.getByRole('textbox', { name: 'File Source for /phase-two-renamed' })
  await expect.poll(() => scroller.evaluate(element => element.scrollTop)).toBeGreaterThan(savedScrollTop / 2)
  await scroller.evaluate((element) => {
    element.scrollTop = 0
  })
  await expect(page.locator('[title="Unfold line"]:visible').first()).toBeVisible()
  await renamedSource.focus()
  await renamedSource.pressSequentially('renamed tail')
  await expect.poll(() => editorText(renamedSource)).toContain('line 99\nrenamed tail')
  await renamedSource.press('Meta+z')
  await expect.poll(() => editorText(renamedSource)).toContain('line 100')
  expect(await editorText(renamedSource)).not.toContain('renamed tail')
  await renamedSource.press('Meta+z')
  await expectEditorText(renamedSource, originalSource)
})

test('permanently deleting the current File selects an active fallback', async ({ page }) => {
  await page.goto('/dashboard/edit?id=2')
  await page.waitForLoadState('networkidle')

  await chooseMoreAction(page, 'Permanently delete')
  const dialog = page.getByRole('dialog', { name: 'Permanently delete?' })
  await dialog.getByRole('button', { name: 'Permanently delete' }).click()

  await expect(page.getByRole('textbox', { name: 'File Source for /phase-two' })).toBeVisible()
  await expect(page.getByText('Permanently deleted', { exact: true })).toBeVisible()
})

test('emptying the recycle bin discards every trashed File and selects a fallback', async ({ page }) => {
  await page.goto('/dashboard/edit?id=4')
  await page.waitForLoadState('networkidle')
  page.once('dialog', dialog => dialog.accept())

  await page.getByRole('button', { name: 'Empty recycle bin' }).click()

  await expect(page.getByText('Permanently deleted 2 File(s)', { exact: true })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'File Source for /phase-two' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Empty recycle bin' })).toHaveCount(0)
})

test('creating a File focuses Source because Path changes are inline', async ({ page }) => {
  await page.goto('/dashboard/edit?path=/phase-two')
  await page.waitForLoadState('networkidle')

  await page.getByRole('button', { name: 'Create new file in memo' }).click()

  const source = page.getByRole('textbox', { name: /^File Source for \/memo\// })
  await expect(source).toBeFocused()
  await expect(page.getByRole('textbox', { name: 'Absolute File Path' })).toHaveCount(0)
})

test('an empty Editor keeps its complete toolbar available', async ({ page }) => {
  await page.goto('/dashboard/edit')
  await page.waitForLoadState('networkidle')

  const toolbar = page.getByTestId('editor-toolbar')
  await expect(toolbar).toBeVisible()
  await expect(toolbar.getByRole('button', { name: 'Toggle sidebar' })).toBeVisible()
  await expect(toolbar.getByRole('button', { name: 'Back to previous File' })).toBeDisabled()
  await expect(toolbar.getByText('Select a File from File Explorer')).toBeVisible()
  await expect(toolbar.getByRole('button', { name: 'Save File' })).toBeDisabled()
  await toolbar.getByRole('button', { name: 'More File actions' }).click()
  await expect(page.getByRole('menuitemradio', { name: 'Markdown' })).toBeDisabled()
  await expect(page.getByRole('menuitem', { name: 'Copy public link' })).toBeDisabled()
})

test('automatic sidebar close does not follow a user back to desktop', async ({ page }) => {
  await page.goto('/dashboard/edit')
  await page.waitForLoadState('networkidle')

  const sidebar = page.getByTestId('editor-sidebar')
  await page.setViewportSize({ width: 375, height: 700 })
  await page.getByRole('button', { name: 'phase-two', exact: true }).click()
  await expect(sidebar).toHaveClass(/\bw-0\b/)
  await expect.poll(() => page.evaluate(() => localStorage.getItem('koala-editor-sidebar-v2'))).toBeNull()

  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/dashboard/edit')
  await page.waitForLoadState('networkidle')
  await expect(page.getByTestId('editor-sidebar')).toHaveClass(/\bw-64\b/)
})

test('a manual sidebar preference is retained while an old automatic value is ignored', async ({ page }) => {
  await page.goto('/dashboard/edit')
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => localStorage.setItem('koala-editor-sidebar', 'false'))
  await page.reload()
  await page.waitForLoadState('networkidle')
  await expect(page.getByTestId('editor-sidebar')).toHaveClass(/\bw-64\b/)

  await page.getByRole('button', { name: 'phase-two', exact: true }).click()
  await page.getByRole('button', { name: 'Toggle sidebar' }).click()
  await expect.poll(() => page.evaluate(() => localStorage.getItem('koala-editor-sidebar-v2'))).toBe('false')

  await page.goto('/dashboard/edit')
  await page.waitForLoadState('networkidle')
  await expect(page.getByTestId('editor-sidebar')).toHaveClass(/\bw-0\b/)
  await expect(page.getByTestId('editor-toolbar').getByRole('button', { name: 'Toggle sidebar' })).toBeVisible()
})
