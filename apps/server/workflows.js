import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check, current, id } from './data.js'
import { workflowBindings } from './workflow-bindings.js'
import { workflowDefinition, fields, presets } from './workflow-definition.js'

// Projects have non-empty IDs. Only explicitly published templates use this namespace.
const space = ''

export function createWorkflows(store, db, authorize) {
  const bindings = workflowBindings(store, db)
  const { reviewers, list:listFlows, lookup, resolve } = bindings

  function settings(p, flows) {
    const row = p && store.all(p,'workflow-settings')[0]
    const revision = row?.revision ?? 0
    if (p && p !== WORKSPACE_SCOPE && (!row || row.inherit)) {
      const shared = store.all(WORKSPACE_SCOPE,'workflow-settings')[0]
      if (shared || row) {
        const active = shared?.defaultId && (flows ?? listFlows(p)).some(f=>f.id===shared.defaultId)
        return {revision:revision+(shared?.revision ?? 0), defaultId:active ? shared.defaultId : null, inherited:true}
      }
    }
    const defaultId = row?.defaultId ?? null
    // An explicit project default may also reference a shared workflow whose grant was withdrawn.
    if (defaultId && !(flows ?? listFlows(p)).some(flow => flow.id === defaultId)) return { revision, defaultId:null }
    return { revision, defaultId }
  }

  // Compose may list a plan only when all of its agents are callable here.
  // Resolve reviewer, checkout and revision changes with the same checks as dispatch.
  function dispatchChoices(p, bots) {
    const workflows = listFlows(p).filter(flow => {
      if (!flow.steps.every(step => bots.has(step.botId))) return false
      try {
        if (!flow.workspace) bindings.verify(p,flow)
        return true
      } catch (error) {
        if (error.status === 404 || error.status === 409) return false
        throw error
      }
    })
    return { workflows, workflowSettings:settings(p,workflows) }
  }

  function snapshot(p, manage = false, actor) {
    const flows = bindings.visible(p, manage, actor)
    return {
      ...(p && manage && { workflowReviewers:reviewers(p) }),
      workflowTemplates: p ? [...structuredClone(presets), ...store.all(space, 'workflow-template')] : [],
      workflows: flows,
      workflowSettings: settings(p,flows),
    }
  }

  function setDefault(p, revision, defaultId) {
    current(settings(p).revision, revision)
    if (defaultId !== null) bindings.active(p, defaultId)
    const next = { revision: revision + 1, defaultId }
    store.put(p, 'workflow-settings', { id: 'settings', ...next })
    return next
  }

  function disable(p, data) {
    // A broken binding must never prevent an administrator from stopping a workflow.
    fields(data, ['operationId', 'id', 'revision', 'disabled'])
    const flow = store.get(p, 'workflow', data.id)
    current(flow.revision, data.revision)
    const selected = settings(p)
    if (selected.defaultId === flow.id) setDefault(p, selected.revision, null)
    return store.put(p, 'workflow', { ...flow, revision: flow.revision + 1, disabled: true })
  }

  function save(p, data, publish, author) {
    const definition = workflowDefinition(data, publish)
    const kind = publish ? 'workflow-template' : 'workflow'
    const prior = data.id === undefined ? null : store.get(p, kind, data.id)
    current(prior?.revision, data.revision)
    const entry = { id:prior?.id ?? id(), revision:(prior?.revision ?? 0) + 1, ...definition }
    if (!publish) {
      if (p === WORKSPACE_SCOPE) check(entry.steps[0].mode !== 'write', 'Git 工作流需要项目仓库。', 409)
      bindings.verify(p, entry, author)
    }
    return store.put(p, kind, entry)
  }

  function command(scope, path, input) {
    const { projectId:p, user } = scope
    check(p, '未找到项目。', 404)
    authorize(scope, 'manage')
    const publish = path === 'workflows/templates'
    if (publish) {
      check(user.admin === true, '仅空间管理员可发布模板。', 403)
      if (p !== WORKSPACE_SCOPE) authorize({ ...scope, projectId:WORKSPACE_SCOPE }, 'manage')
    }
    return store.once(p, user.id, path, input, () => {
      if (path === 'workflows/default') {
        if (input.inherit === true) {
          fields(input,['operationId','revision','inherit'])
          check(p !== WORKSPACE_SCOPE,'工作空间无上级工作流。')
          current(settings(p).revision,input.revision)
          store.put(p,'workflow-settings',{id:'settings',inherit:true,revision:input.revision+1})
          return settings(p)
        }
        fields(input, ['operationId', 'revision', 'defaultId'])
        return setDefault(p, input.revision, input.defaultId)
      }
      check(path === 'workflows' || publish, '操作不存在。', 404)
      if (!publish && input.disabled === true) return disable(p, input)
      return save(publish ? space : p, input, publish, user.id)
    })
  }

  return { snapshot, command, resolve, list:listFlows, lookup, settings, dispatchChoices }
}
