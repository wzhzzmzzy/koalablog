import type { PaneType } from 'obsidian'
import type { RemoteNote } from './note'
import { Notice, parseLinktext } from 'obsidian'
import { message } from './protocol'
import { articleUrl, decoded } from './urls'

async function followLink(view: RemoteNote, raw: string | null | undefined, destination?: PaneType | false, wiki = false) {
  if (!view.draft || !raw)
    return
  try {
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(raw)) {
      const url = new URL(raw, view.plugin.config.siteUrl)
      if (['https:', 'http:', 'mailto:'].includes(url.protocol))
        await view.plugin.openExternal(url.href)
      return
    }
    const lookup = (path: string) => view.plugin.site.lookup(view.siteId, path)
    // A suggested absolute wiki path identifies a blog file even if the Vault has its namesake.
    const blogPath = wiki && raw.startsWith('/')
    const text = blogPath ? raw : decoded(raw)
    let file = blogPath ? await lookup(text) : undefined
    const { path, subpath } = file ? { path: text, subpath: '' } : parseLinktext(text)
    if (!file && blogPath && subpath && path)
      file = await lookup(path)
    const local = view.app.metadataCache.getFirstLinkpathDest(path, view.path)
    if (!file && path && local?.extension === 'md') {
      await view.app.workspace.openLinkText(local.path + subpath, '', destination || 'tab')
      return
    }
    let target = view
    if (path) {
      const base = new URL(articleUrl(view.plugin.config.siteUrl, view.draft.file, false))
      const absolute = decodeURIComponent(new URL(path.split('/').map(encodeURIComponent).join('/'), base).pathname)
      const candidates = new Set([absolute.replace(/\.md$/i, ''), `/${path.replace(/^\.?\//, '').replace(/\.md$/i, '')}`])
      for (const candidate of candidates) {
        if (file)
          break
        file = await lookup(candidate)
      }
      if (file?.renderer === 'svelte' && blogPath) {
        await view.plugin.openExternal(articleUrl(view.plugin.config.siteUrl, file, true))
        return
      }
      if (!file || file.renderer !== 'markdown')
        throw new Error(`找不到可打开的文档 · ${path}`)
      const leaf = await view.plugin.openFile(view.siteId, file.id, destination)
      if (leaf.view.getViewType() !== view.getViewType())
        return
      target = leaf.view as RemoteNote
    }
    if (subpath) {
      const heading = subpath.slice(1).trim()
      if (target.getMode() === 'preview') {
        const node = [...target.contentEl.querySelectorAll('.koala-reading :is(h1,h2,h3,h4,h5,h6)')]
          .find(el => el.textContent === heading)
        node?.scrollIntoView({ block: 'start' })
      }
      else {
        const line = target.draft?.text.split('\n').findIndex(s => /^#{1,6}\s/.test(s) && s.replace(/^#{1,6}\s+/, '').trim() === heading)
        if (line !== undefined && line >= 0)
          target.editor.setCursor({ line, ch: 0 })
      }
    }
  }
  catch (error) {
    void new Notice(message(error))
  }
}

export { followLink }
