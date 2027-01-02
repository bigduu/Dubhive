import { createProjectStore } from './storage/project.js'
import { check, current, field } from './data.js'

const statuses = ['planned', 'in_progress', 'paused', 'completed', 'cancelled']
export const priorities = ['urgent', 'high', 'medium', 'low', 'none']
const defaults = { overview: '', status: 'planned', priority: 'none', startDate: null, targetDate: null }

export function date(value) {
  if (value === null) return null
  const valid = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !value.startsWith('0000') &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value
  check(valid, '请输入有效的日期，格式为 YYYY-MM-DD。')
  return value
}

function values({ overview, status, priority, startDate, targetDate }) {
  check(statuses.includes(status), '无效的项目状态。')
  check(priorities.includes(priority), '无效的优先级。')
  check(typeof overview === 'string', '请填写项目概述或留空。')
  const start = date(startDate)
  const target = date(targetDate)
  check(!start || !target || start <= target, '目标日期不能早于开始日期。')
  return [field(overview, '项目概述', 4000, true), status, priority, start, target]
}

export function createProjectProfiles(db) {
  const store = createProjectStore(db)

  function create(projectId, creatorId, data) {
    store.create(projectId, creatorId, values({ ...defaults, ...data }))
  }

  function write(projectId, data, saved) {
    const { revision, leadId } = data
    check(Number.isSafeInteger(revision) && revision > 0, '项目版本无效。')
    current(saved.revision, revision)
    const eligible = leadId === null || (typeof leadId === 'string' &&
      store.hasAccess(projectId, leadId))
    check(eligible, '负责人必须是可以查看本项目的成员。')
    store.replace(projectId, leadId, values(data))
    return revision + 1
  }

  function replace(projectId, data) {
    return write(projectId, data, store.profile(projectId))
  }

  function updateField(projectId, data) {
    const { revision, field: key, value } = data
    check(Object.keys(data).length === 3 && ['revision', 'field', 'value'].every(k => Object.hasOwn(data, k)),
      '请提交项目版本、要更新的字段和新值。')
    check(['status', 'priority', 'leadId', 'targetDate'].includes(key), '不支持单独修改该项目字段。')
    // Merge inside the profile write transaction. Cards never need the overview.
    const saved = store.profile(projectId)
    return write(projectId, { ...saved, revision, [key]: value }, saved)
  }

  const { list, forCommand, details, renamed, clearDepartedLeads } = store
  return { list, forCommand, details, create, replace, updateField, renamed, clearDepartedLeads }
}
