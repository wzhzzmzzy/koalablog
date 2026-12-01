import type { CatppuccinTheme } from '../const/config'
import type { DoubleLinkPluginOptions } from './double-link-plugin'
import type { FileRecord } from '@/db/types'
import { md, rawMd } from '.'

/** Highlight the body already prepared by the server for the reader. */
export async function highlightArticleBody(source: string, options: Parameters<typeof md>[0]) {
  const renderer = await md(options)
  return renderer.disable(['meta', 'obsidian-comments']).render(source)
}

export async function renderIt(
  raw: boolean,
  article?: FileRecord,
  themeConfig?: { light: CatppuccinTheme, dark: CatppuccinTheme },
  allFilePaths?: DoubleLinkPluginOptions['allFilePaths'],
) {
  if (!raw) {
    const renderer = (await md({ themeConfig, allFilePaths }))
    return {
      content: article ? renderer.render(article.content ?? '') : '',
    }
  }

  const renderer = rawMd({ tex: true, allFilePaths })
  let readerSource = ''
  // Share exactly the input the block parser sees after frontmatter and comments are removed.
  renderer.core.ruler.before('block', 'capture-article-body', (state) => {
    readerSource = state.src
  })
  const content = article ? renderer.render(article.content ?? '') : ''
  return { content, readerSource, renderLangSet: renderer.renderLangSet }
}
