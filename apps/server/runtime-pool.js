import { check, current } from './data.js'

// A Client authenticates only as its original machine. Scope every receipt by
// a server-issued binding owned by that machine, never by a caller's projectId.
export function runtimePool(db, store, policy, chats) {
  const bindings = db.query(`SELECT binding,target, MAX(revokedAt IS NULL) enabled
    FROM resource_grants WHERE device=? AND binding IS NOT NULL GROUP BY binding,target`)
  const running = db.query(`SELECT id FROM entities WHERE project=? AND json_extract(body,'$.deviceId')=?
    AND kind IN ('assignment','routing','chat-turn') AND json_extract(body,'$.status') IN ('running','unknown') LIMIT 1`)
  const last = new Map()
  function route(op,auth,b,event) {
    const home = auth.device.id
    const links = bindings.all(home)
    const key = op==='poll' ? b.executing?.bindingId : b.bindingId
    const invoke = (scope) => {
      const result = policy.client(chats.client,op,scope,b,event)
      if (result.job && scope!==auth) {
        check(!result.job.git,'共享设备不允许使用原项目仓库。',409)
        result.job.bindingId = scope.device.id
      }
      return result
    }
    if (!links.length && key===undefined) return invoke(auth)
    const resolve = row => ({project:row.target,device:store.get(row.target,'device',row.binding)})
    const scopes = [auth,...links.filter(row=>row.enabled).map(resolve)]
    const busy = scopes.find(s=>running.get(s.project,s.device.id))
    if (key!==undefined) {
      const link = links.find(row=>row.binding===key)
      check(link,'当前运行时没有这项绑定。',403)
      const scope = resolve(link)
      const job = op==='poll' ? b.executing : b
      const kind = job.id?.startsWith?.('chat-') ? 'chat-turn' : job.id?.startsWith?.('route-') ? 'routing' : 'assignment'
      const item = store.get(scope.project,kind,job.id)
      check(item.deviceId===key,'没有此任务。',404)
      current(item.generation,job.generation)
      if (!link.enabled || scope.device.revoked || item.authorityLost) {
        if (op==='poll') return {job:{id:item.id,generation:item.generation,projectId:scope.project,
          bindingId:key,started:true,stopRequested:true,revoked:true,prompt:'',skills:[],mcp:[]}}
        if (op==='report' && !item.claimId && b.status==='not_started') return {ok:true}
        if (op==='report' && b.status!=='running' && item.claimId && item.claimId===b.claimId) {
          if (kind==='assignment' && item.stopRequest && ['stopped','not_started'].includes(b.status)) return invoke(scope)
          return {ok:true}
        }
        check(false,'共享授权已失效。',403)
      }
      if (op==='start') check(!busy || busy.device.id===key,'该机器正在处理其他项目。',409)
      if (op!=='poll') event.project=scope.project
      return invoke(scope)
    }
    if (op!=='poll') {
      if (op==='start') check(!busy || busy===auth,'该机器正在处理其他项目。',409)
      return invoke(auth)
    }
    if (b.executing) return invoke(auth)
    if (busy) return busy===auth || b.sharedProjects===true ? invoke(busy) : {job:null}
    if (b.sharedProjects!==true) return invoke(auth)
    // Rotate after an offer. Start still rechecks the physical machine lock
    // and the destination's live role, capacity, workflow, and grant.
    const start = (last.get(home)??0)%scopes.length
    for (let i=0;i<scopes.length;i++) {
      const index = (start+i)%scopes.length
      const result = invoke(scopes[index])
      if (result.job) { last.set(home,index+1); return result }
    }
    return {job:null}
  }
  function sync(d) {
    for (const row of bindings.all(d.id)) {
      if (!row.enabled) continue
      const target=store.get(row.target,'device',row.binding)
      store.put(row.target,'device',{...target,defaultHarnessId:d.defaultHarnessId,
        harnesses:d.harnesses,supportsMcp:d.supportsMcp})
    }
  }
  return {route,sync}
}
