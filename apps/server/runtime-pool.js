import { nativeInventory, nativeStatus } from './native-projects.js'
import { jobKind } from './job-kind.js'
import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check, current, id } from './data.js'
import { runtimeBindings } from './storage/runtime.js'

function eligible({ legacy, device, project }, home, poll) {
  if (legacy) return true
  return poll.sharedProjects === true && (project !== home || poll.sameProjectBindings === true) &&
    (!device.git || (Array.isArray(poll.gitPool) && !device.repositoryUnavailable))
}

function attachBinding(scope, result) {
  const { job } = result
  if (!job) return result
  const { device } = scope
  const selected = device.harnesses?.find(h => h.id === job.harnessId)
  if (!job.revoked && selected?.pluginRevision) job.pluginRevision = selected.pluginRevision
  if (!job.revoked && selected?.pluginVersion) job.pluginVersion = selected.pluginVersion
  const key = device.nativeBindings?.[job.harnessId]
  if (key && !job.revoked) job.nativeProjectKey = key
  if (scope.legacy) return result
  if (job.git) {
    check(device.repositoryKey && !device.repositoryUnavailable &&
      device.git?.repository === job.git.repository && device.git.base === job.git.base,
      '当前项目未授权此仓库。',409)
    job.repositoryKey = device.repositoryKey
  }
  job.bindingId = device.id
  return result
}

// Revoked bindings may drain a known claim. Never offer another prompt or
// turn a late Git completion into a delivery from a withdrawn repository.
function drain(scope, item, op, body, invoke) {
  if (op === 'poll') return attachBinding(scope, { job:{
    id:item.id, generation:item.generation, projectId:scope.project, started:true,
    stopRequested:true, revoked:true, prompt:'', skills:[], mcp:[],
  } })
  check(op === 'report', '共享授权已失效。',403)
  if (!item.claimId && body.status === 'not_started') return { ok:true }
  if (scope.legacy && item.claimId) return invoke({ ...scope, device:{...scope.device, revoked:true} })
  check(body.status !== 'running' && item.claimId && item.claimId === body.claimId, '共享授权已失效。',403)
  const kind = jobKind(item.id)
  if (scope.project === WORKSPACE_SCOPE || (kind === 'chat-turn' && item.cancelled)) return invoke(scope)
  if (kind === 'assignment' && item.stopRequest) {
    if (['stopped','not_started','unknown'].includes(body.status)) return invoke(scope)
    if (body.status === 'completed' && item.sessionId && item.git && ['running','unknown'].includes(item.status))
      return invoke(scope, { ...body, status:'stopped' })
  }
  return { ok:true }
}

export function runtimePool(db, store, client) {
  const bindings = runtimeBindings(db)
  const last = new Map()

  // Include an archived projection only for the exact job being reported.
  function scopesFor(device, job) {
    const key = job?.bindingId
    const prior = job ? (key === undefined ? device.id : typeof key === 'string' ? key : null) : null
    const scopes = bindings.forDevice(device, prior)
    const lane = (device.sharedProjects || key) && store.resources.binding(device.id)
    if (lane && (device.sharedProjects || key === lane)) {
      const handle = store.get(WORKSPACE_SCOPE, 'device', lane)
      scopes.push({ project:WORKSPACE_SCOPE, device:handle, legacy:false, enabled:!handle.revoked })
    }
    return scopes
  }

  function poll(home, ready, invoke) {
    if (!ready.length) return { job:null }
    const start = (last.get(home) ?? 0) % ready.length
    for (let i = 0; i < ready.length; i++) {
      const index = (start + i) % ready.length
      const result = invoke(ready[index])
      if (result.job) {
        last.set(home, index + 1)
        return result
      }
    }
    return { job:null }
  }

  function route(op, auth, body, event) {
    const job = op === 'poll' ? body.executing : body
    const scopes = scopesFor(auth.device, job)
    const active = scopes.filter(s => s.enabled)
    const invoke = (scope, request = body) => {
      if (op !== 'poll') Object.assign(event, { project:scope.project, action:op })
      const { bindingId, ...payload } = request
      return attachBinding(scope, client(op, {...scope,physicalId:auth.device.id}, payload, event))
    }
    if (op === 'poll' && !job) {
      const busy = active.find(bindings.busy)
      if (busy) return eligible(busy, auth.project, body) ? invoke(busy) : { job:null }
      return poll(auth.device.id, active.filter(s => eligible(s, auth.project, body)), invoke)
    }

    const scope = scopes.find(s => s.legacy ? job.bindingId === undefined : s.device.id === job.bindingId)
    check(scope, '当前运行时没有这项绑定。',403)
    check(scope.enabled || op === 'poll' || op === 'report', '共享授权已失效。',403)
    if (!scope.legacy || !scope.enabled) {
      const item = store.get(scope.project, jobKind(job.id), job.id)
      check(item.deviceId === scope.device.id, '没有此任务。',404)
      current(item.generation, job.generation)
      if (!scope.enabled || item.authorityLost || (scope.device.repositoryUnavailable && item.git))
        return drain(scope, item, op, body, invoke)
    }
    if (op === 'poll' && !eligible(scope, auth.project, body)) return { job:null }
    if (op === 'start') {
      const plugin = body.harnessId ?? scope.device.defaultHarnessId
      const selected = scope.device.harnesses?.find(h => h.id === plugin)
      current(body.pluginVersion,selected?.pluginVersion)
      if (selected?.pluginVersion) current(body.pluginRevision,selected.pluginRevision)
      current(body.nativeProjectKey,scope.device.nativeBindings?.[plugin])
      check(scope.legacy || auth.device.sharedProjects, '当前 Client 不支持隔离工作目录。',403)
      check(!active.some(s => s !== scope && bindings.busy(s)), '该机器正在处理其他项目。',409)
    }
    return invoke(scope)
  }

  function sync(d, advertised, changed) {
    if (d.revoked) return []
    // An admin policy update carries no new Client grants.
    const inventory = advertised === undefined ? null : nativeInventory(d,advertised)
    const affected = new Set()
    for (const {project,device:target,legacy,enabled} of bindings.forDevice(d)) {
      if (!enabled) continue
      const nativeProjects = inventory === null ? target.nativeProjects ?? [] : inventory.filter(row => row.projectId === project)
        .map(({ harnessId, key, name }) => ({ harnessId, key, name }))
      if (!changed && JSON.stringify(target.nativeProjects ?? []) === JSON.stringify(nativeProjects)) continue
      // Discovery updates launcher availability, never project-local Skill
      // grants, MCP grants, the bound workspace, or revocation state.
      const {defaultHarnessId,harnesses,supportsMcp,sharedProjects,supportsRefresh,refreshId,refreshRequestedAt,refreshedAt}=d
      const next = {...target,defaultHarnessId,harnesses,supportsMcp,
        ...(legacy && {sharedProjects,supportsRefresh,refreshId,refreshRequestedAt,refreshedAt})}
      if (nativeProjects.length || target.nativeProjects) next.nativeProjects = nativeProjects
      for (const plugin of Object.keys(target.nativeBindings ?? {})) {
        const previous = target.harnesses?.find(h => h.id === plugin)
        const current = harnesses?.find(h => h.id === plugin)
        if (nativeStatus(target,previous).bound && !nativeStatus(next,current).bound)
          next.nativeVersions = { ...next.nativeVersions, [plugin]:id() }
      }
      store.put(project,'device',next)
      affected.add(project)
    }
    return affected
  }
  return {route,sync,direct:bindings.direct}
}
