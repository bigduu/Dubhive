import { createViewStore } from './storage/view.js'
import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check, current, field, id } from './data.js'

const edits = ['name', 'visibility', 'definition', 'sharedProjects']

function encode(store, value) {
  check(value && typeof value === 'object' && !Array.isArray(value), '视图定义必须是 JSON 对象。')
  let text
  try { text = JSON.stringify(value) } catch { check(false, '视图定义层级过多。') }
  check(Buffer.byteLength(text) <= 65536, '视图定义不能超过 64 KiB。')
  check(store.validDefinition(text), '视图定义层级过多。')
  return text
}

// References to a specific entity cannot be shared with a wider audience.
// Filters like "unassigned" or "no project" resolve locally on every board.
const entityKeys = new Set(['project','assignee','creator','bot','workflow','goal','parent','leadId'])
function portable(node,depth=0) {
  if (!node) return true
  if (depth>4) return false
  if (Array.isArray(node.nodes)) return node.nodes.every(child=>portable(child,depth+1))
  return !entityKeys.has(node.key) || (Array.isArray(node.values) && node.values.every(v=>v==='without'))
}

export function createViews(db, access) {
  const store = createViewStore(db)

  function snapshot(userId) {
    return store.visible(userId).map(row => ({ ...row, definition: JSON.parse(row.definition), canEdit: row.ownerId === userId }))
  }

  function command(user, key, remove, input, event) {
    check(user, '请先登录。', 401)
    const previous = key && store.read(user.id, key)
    const keys = Object.keys(input)
    if (key) {
      check(previous, '找不到该视图。', 404)
      check(previous.ownerId === user.id, '只有视图创建者可以修改或删除。', 403)
      check(Number.isSafeInteger(input.revision) && input.revision > 0, '视图版本无效。')
      current(previous.revision, input.revision)
      check(remove ? keys.length === 1 : keys.length > 1 && keys.every(k => k === 'revision' || edits.includes(k)),
        '请选择要更新的视图字段。')
    } else {
      check(keys.every(k => k === 'scope' || k === 'projectId' || edits.includes(k)), '视图字段无效。')
      check(['board', 'issues', 'projects'].includes(input.scope), '视图范围无效。')
      if (input.scope === 'board') {
        check(typeof input.projectId === 'string' && input.projectId, '请选择项目。')
        check(input.projectId !== WORKSPACE_SCOPE && access.allowed(user.id, input.projectId, 'view'), '找不到该项目。', 404)
      } else check(input.projectId == null, '跨项目视图不能绑定项目。')
    }

    const viewId = key ?? id()
    const revision = (previous?.revision ?? 0) + 1
    const { projectId = null, visibility = 'private' } = { ...previous, ...input }
    const portfolio = !projectId && visibility==='shared'
    const targets = portfolio ? input.sharedProjects ?? previous?.sharedProjects : []
    check(portfolio || input.sharedProjects===undefined,'请先选择跨项目共享。')
    if (portfolio) {
      check(Array.isArray(targets) && targets.length>=2 && targets.length<=100 &&
        targets.every(t=>typeof t==='string') && new Set(targets).size===targets.length,
        '请选择 2 到 100 个不同项目。')
      for (const p of targets) check(access.allowed(user.id,p,'manage'),'只能共享自己管理的项目。',403)
    }
    if (portfolio || previous?.sharedProjects) {
      event.projects = [...new Set([...targets,...previous?.sharedProjects??[]])]
    } else if (visibility === 'shared' || previous?.visibility === 'shared') {
      check(access.allowed(user.id, projectId, 'manage'), '只有项目管理员可以共享视图。', 403)
      Object.assign(event, { project: projectId, action: 'views' })
    }
    if (remove) {
      store.remove(user.id, viewId)
    } else {
      check(['private', 'shared','workspace'].includes(visibility), '请选择视图可见范围。')
      const name = field(input.name === undefined ? previous?.name : input.name, '视图名称', 80)
      const definition = previous && input.definition === undefined ? previous.definition : encode(store, input.definition)
      if (visibility==='workspace') {
        check(!projectId,'项目看板只能向本项目共享。')
        check(portable(JSON.parse(definition).tree),
          '请移除指定项目、人员或资源的筛选和隐藏项，或改为共同项目成员共享。')
      }
      const view = {id:viewId, scope:input.scope, projectId, name, visibility, revision, definition}
      check(store.save(user.id, view, targets), '找不到该视图。', 404)
    }
    return { id: viewId, revision }
  }

  return { snapshot, command, unshareDeparted:store.unshareDeparted }
}
