function articleUrl(base, file, editor) {
  const url = new URL('/', base)
  if (editor) {
    url.pathname = '/dashboard/edit'
    url.searchParams.set('id', String(file.id))
  }
  else {
    url.pathname = file.path.split('/').map(encodeURIComponent).join('/')
  }
  return url.href
}

function decoded(value) {
  try {
    return decodeURIComponent(value)
  }
  catch {
    return value
  }
}

async function followLink(view, raw, destination, wiki = false) {
  const { Notice, parseLinktext } = require('obsidian')
  if (!view.draft || !raw)
    return
  try {
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(raw)) {
      const url = new URL(raw, view.plugin.config.siteUrl)
      if (['https:', 'http:', 'mailto:'].includes(url.protocol))
        await view.plugin.openExternal(url.href)
      return
    }
    const lookup = async (path) => {
      const { status, data } = await view.request(`/api/sync/files?${new URLSearchParams({ path })}`)
      if (status === 200)
        return data.file
      if (status !== 404 && !(status === 400 && data?.error === 'invalid_path'))
        throw new Error(`读取链接目标失败（HTTP ${status}）。`)
    }
    // A suggested absolute wiki path identifies a blog file even if the Vault has its namesake.
    const blogPath = wiki && raw.startsWith('/')
    const text = blogPath ? raw : decoded(raw)
    let file = blogPath && await lookup(text)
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
        await view.plugin.openExternal(articleUrl(view.plugin.config.siteUrl, file, false))
        return
      }
      if (!file || file.renderer !== 'markdown')
        throw new Error(`找不到可打开的文档 · ${path}`)
      target = (await view.plugin.openFile(view.siteId, file.id, destination)).view
    }
    if (subpath) {
      const heading = subpath.slice(1).trim()
      if (target.getMode() === 'preview') {
        const node = [...target.contentEl.querySelectorAll('.koala-reading :is(h1,h2,h3,h4,h5,h6)')]
          .find(el => el.textContent === heading)
        node?.scrollIntoView({ block: 'start' })
      }
      else {
        const line = target.draft.text.split('\n').findIndex(s => /^#{1,6}\s/.test(s) && s.replace(/^#{1,6}\s+/, '').trim() === heading)
        if (line >= 0)
          target.editor.setCursor({ line, ch: 0 })
      }
    }
  }
  catch (error) {
    void new Notice(error.message)
  }
}

module.exports = { articleUrl, decoded, followLink }
