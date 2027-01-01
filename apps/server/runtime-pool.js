import { WORKSPACE_ID, WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check, current } from './data.js'

// Use the same project-scoped presence for the board and for orphan
// resolution. The machine heartbeat belongs to its physical registration,
// not to any specific alias, and stops being visible after withdrawal.
export function runtimeSeen(db,project,clientGroups) {
  if (project===WORKSPACE_SCOPE) {
    const rows=db.query(`SELECT c.binding,d.seen FROM workspace_chat_bindings c JOIN devices d ON d.device=c.device
      JOIN workspace_resources r ON r.id=c.device AND r.owner=c.owner JOIN access_users u ON u.id=r.owner
      WHERE NOT u.disabled AND NOT json_extract(r.body,'$.revoked') AND json_extract(r.body,'$.sharedProjects')`).all()
    return new Map(rows.map(r=>[r.binding,r.seen]))
  }
  const rows = db.query(`SELECT g.binding,g.device,d.seen FROM resource_grants g JOIN devices d ON d.device=g.device
    WHERE g.target=? AND g.revokedAt IS NULL AND g.binding IS NOT NULL AND g.kind IN ('runtime','bot')
      AND (g.binding<>g.device OR (g.kind='runtime' AND g.target=d.project))`).all(project)
  if (clientGroups) {
    // Group aliases only within this response. Never publish a source device ID.
    const groups = new Map()
    for (const {binding,device} of rows) {
      if (!groups.has(device)) groups.set(device,groups.size)
      clientGroups.set(binding,groups.get(device))
    }
  }
  return new Map(rows.map(r=>[r.binding,r.seen]))
}

// A physical Client owns no queue by default. A legacy registration can
// still use its original untagged wire protocol while its runtime grant is
// live. Every other queue requires a separate project-local device handle.
export function runtimePool(db, store, policy, chats) {
  const bindings = db.query(`SELECT g.binding,g.target,max(g.revokedAt IS NULL) enabled,e.body
    FROM resource_grants g LEFT JOIN entities e ON e.project=g.target AND e.kind='device' AND e.id=g.binding
    WHERE g.device=? AND g.binding IS NOT NULL AND g.kind IN ('bot','runtime')
      AND (g.binding<>g.device OR g.kind='runtime')
      AND (g.revokedAt IS NULL OR g.binding=?)
    GROUP BY g.binding,g.target`)
  const original = db.query(`SELECT e.body FROM entities e WHERE e.project=?1 AND e.kind='device' AND e.id=?2
    AND EXISTS (SELECT 1 FROM resource_grants WHERE device=?2 AND binding=?2 AND target=?1
      AND kind='runtime' AND revokedAt IS NULL)`)
  const running = db.query(`SELECT 1 FROM entities WHERE project=? AND json_extract(body,'$.deviceId')=?
    AND kind IN ('assignment','routing','chat-turn') AND json_extract(body,'$.status') IN ('running','unknown') LIMIT 1`)
  const last = new Map()

  function direct({project,device}) {
    if (project===WORKSPACE_ID || device.revoked) return null
    const row = original.get(project,device.id)
    const projection = row && JSON.parse(row.body)
    return projection && !projection.revoked ? {project,device:projection} : null
  }

  function route(op,auth,b,event) {
    const home = auth.device.id
    // Never scan archived projections during idle heartbeat or discovery.
    // Only an in-flight job can need its original (now revoked) handle.
    const job = op==='poll' ? b.executing : b
    const key = job?.bindingId
    const prior = job ? (key===undefined ? home : typeof key==='string' ? key : null) : null
    const scopes = []
    for (const row of bindings.all(home,prior)) {
      const legacy = row.binding===home
      if (row.target===WORKSPACE_ID || (legacy && row.target!==auth.project)) continue
      const device = row.body && JSON.parse(row.body)
      if (!device) continue
      const enabled = !!row.enabled && !device.revoked && !auth.device.revoked
      scopes.push({project:row.target,device,legacy,enabled})
    }
    const lane = (auth.device.sharedProjects || key) && store.resources.binding(home)
    if (lane && (auth.device.sharedProjects || key===lane)) {
      const device = store.get(WORKSPACE_SCOPE,'device',lane)
      scopes.push({project:WORKSPACE_SCOPE,device,legacy:false,enabled:!device.revoked})
    }
    const active = scopes.filter(s=>s.enabled)
    const busy = active.find(s=>running.get(s.project,s.device.id))
    const invoke = (scope,body=b) => {
      if (op!=='poll') Object.assign(event,{project:scope.project,action:op})
      // The binding is a transport field. Progress schemas deliberately
      // reject unknown keys, including this one after routing.
      const {bindingId,...payload} = body
      const result = policy.client(chats.client,op,scope,payload,event)
      if (result.job && !scope.legacy) {
        if (result.job.git) {
          check(scope.device.repositoryKey && !scope.device.repositoryUnavailable &&
            scope.device.git?.repository===result.job.git.repository && scope.device.git.base===result.job.git.base,
            '当前项目未授权此仓库。',409)
          result.job.repositoryKey=scope.device.repositoryKey
        }
        result.job.bindingId = scope.device.id
      }
      return result
    }
    const eligible = s=>s.legacy || (b.sharedProjects===true &&
      (!s.device.git || (Array.isArray(b.gitPool) && !s.device.repositoryUnavailable)) &&
      (s.project!==auth.project || b.sameProjectBindings===true))

    if (op==='poll' && !b.executing) {
      if (busy) return eligible(busy) ? invoke(busy) : {job:null}
      const ready = active.filter(eligible)
      if (!ready.length) return {job:null}
      // Rotate only through grants this Client understands. Start rechecks
      // the physical lock and target permissions in the same transaction.
      const start = (last.get(home)??0)%ready.length
      for (let i=0;i<ready.length;i++) {
        const index = (start+i)%ready.length
        const result = invoke(ready[index])
        if (result.job) { last.set(home,index+1); return result }
      }
      return {job:null}
    }

    const scope = scopes.find(s=>s.legacy ? key===undefined : s.device.id===key)
    check(scope,'当前运行时没有这项绑定。',403)
    check(scope.enabled || op==='poll' || op==='report','共享授权已失效。',403)
    if (!scope.legacy || !scope.enabled) {
      const kind = job.id?.startsWith?.('chat-') ? 'chat-turn' : job.id?.startsWith?.('route-') ? 'routing' : 'assignment'
      const item = store.get(scope.project,kind,job.id)
      check(item.deviceId===scope.device.id,'没有此任务。',404)
      current(item.generation,job.generation)
      if (!scope.enabled || item.authorityLost || (scope.device.repositoryUnavailable && item.git)) {
        if (op==='poll') return {job:{id:item.id,generation:item.generation,projectId:scope.project,
          ...(!scope.legacy && {bindingId:key}),started:true,stopRequested:true,revoked:true,prompt:'',skills:[],mcp:[]}}
        // A previously bound direct execution can still submit its last
        // delivery. The regular handler verifies claim, generation and session.
        if (op==='report' && !item.claimId && b.status==='not_started') return {ok:true}
        if (op==='report' && scope.legacy && item.claimId) return invoke({...scope,device:{...scope.device,revoked:true}})
        if (op==='report' && b.status!=='running' && item.claimId && item.claimId===b.claimId) {
          // Keep the claim and session checks for a previously started detached
          // job. A revoked device can acknowledge a stop or return a receipt,
          // but cannot launch the next workflow step.
          if (scope.project===WORKSPACE_SCOPE || (kind==='chat-turn' && item.cancelled)) return invoke(scope)
          if (kind==='assignment' && item.stopRequest) {
            if (['stopped','not_started','unknown'].includes(b.status)) return invoke(scope)
            // A late delivery proves the interrupted turn has ended. Drain the
            // claim without publishing a result from a withdrawn repository.
            if (b.status==='completed' && item.sessionId && item.git && ['running','unknown'].includes(item.status))
              return invoke(scope,{...b,status:'stopped'})
          }
          return {ok:true}
        }
        check(false,'共享授权已失效。',403)
      }
    }
    if (op==='poll' && !eligible(scope)) return {job:null}
    if (op==='start') check(!busy || busy===scope,'该机器正在处理其他项目。',409)
    return invoke(scope)
  }

  function sync(d) {
    if (d.revoked) return
    for (const row of bindings.all(d.id,null)) {
      if (!row.enabled || !row.body) continue
      const target=JSON.parse(row.body)
      if (target.revoked) continue
      // Discovery updates launcher availability, never project-local Skill
      // grants, MCP grants, the bound workspace, or revocation state.
      const {defaultHarnessId,harnesses,supportsMcp,sharedProjects,supportsRefresh,refreshId,refreshRequestedAt,refreshedAt}=d
      store.put(row.target,'device',{...target,defaultHarnessId,harnesses,supportsMcp,
        ...(row.binding===d.id && {sharedProjects,supportsRefresh,refreshId,refreshRequestedAt,refreshedAt})})
    }
  }
  return {route,sync,direct}
}
