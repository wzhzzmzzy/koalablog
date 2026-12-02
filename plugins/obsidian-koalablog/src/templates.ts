import type { App } from 'obsidian'
import type { AbsolutePathPrefix, CreationTemplateV2 } from '../../../src/lib/files/types'
import type Koalablog from './main'
import type { Candidate } from './protocol'
import { FuzzySuggestModal } from 'obsidian'
import { instantiateTemplateV2, selectTemplateByPrefix, validateTemplateV2 } from '../../../src/lib/files/template'
import { actionResult, record } from './protocol'

async function readTemplates(plugin: Koalablog, siteId: string): Promise<CreationTemplateV2[]> {
  const { status, data } = await plugin.site.request(siteId, '/_actions/db.templates.read', { method: 'POST', json: {} })
  if (status !== 200)
    throw new Error(`读取博客模板失败（HTTP ${status}）。`)
  const result = record(actionResult(data))
  const templates = record(result.catalog).templates
  if (result?.status === 'absent')
    return []
  if (result?.status !== 'ready' || !Array.isArray(templates))
    throw new Error('站点没有返回有效的模板列表。')
  return templates.map((value: unknown) => {
    const parsed = validateTemplateV2(value)
    if (!parsed.ok)
      throw new Error('站点返回了无效的模板。')
    return parsed.value
  })
}

function* creationCandidates(prefix: AbsolutePathPrefix, template: CreationTemplateV2 | null): Generator<Candidate> {
  const now = new Date()
  const limit = template ? (template.titlePattern.includes('{{uniqueSuffix}}') ? 100 : 1) : Infinity
  for (let i = 0; i < limit; i++) {
    if (!template) {
      yield { path: prefix + (i ? `未命名 ${i}` : '未命名'), renderer: 'markdown', content: '' }
      continue
    }
    const result = instantiateTemplateV2(template, { targetPrefix: prefix, now, uniqueSuffix: i ? `-${i}` : '' })
    if (!result.ok)
      throw new Error(result.error.map(error => error.message).join(' · '))
    const { path, content, renderer } = result.value
    yield { path, content, renderer }
  }
}

class TemplatePicker extends FuzzySuggestModal<CreationTemplateV2> {
  constructor(app: App, readonly templates: CreationTemplateV2[], readonly choose: (template: CreationTemplateV2) => void) {
    super(app)
    this.setPlaceholder('选择博客模板')
  }

  getItems() { return this.templates }
  getItemText(template: CreationTemplateV2) { return `${template.id}  ${template.prefix}` }
  onChooseItem(template: CreationTemplateV2) { this.choose(template) }
}

export { creationCandidates, readTemplates, selectTemplateByPrefix, TemplatePicker }
