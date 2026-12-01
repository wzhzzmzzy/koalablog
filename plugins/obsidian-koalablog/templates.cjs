const { unflatten } = require('devalue')
const { FuzzySuggestModal } = require('obsidian')
const { instantiateTemplateV2, selectTemplateByPrefix } = require('../../src/lib/files/template.ts')

async function readTemplates(plugin, siteId) {
  const { status, data } = await plugin.requestFor(siteId, '/_actions/db.templates.read', { method: 'POST', json: {} })
  if (status !== 200)
    throw new Error(`读取博客模板失败（HTTP ${status}）。`)
  const result = unflatten(data)
  if (result?.status === 'absent')
    return []
  if (result?.status !== 'ready' || !Array.isArray(result.catalog?.templates))
    throw new Error('站点没有返回有效的模板列表。')
  return result.catalog.templates
}

function* creationCandidates(prefix, template) {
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

class TemplatePicker extends FuzzySuggestModal {
  constructor(app, templates, choose) {
    super(app)
    this.templates = templates
    this.choose = choose
    this.setPlaceholder('选择博客模板')
  }

  getItems() { return this.templates }
  getItemText(template) { return `${template.id}  ${template.prefix}` }
  onChooseItem(template) { this.choose(template) }
}

module.exports = { readTemplates, selectTemplateByPrefix, creationCandidates, TemplatePicker }
