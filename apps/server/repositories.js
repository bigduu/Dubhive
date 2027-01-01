import { gitPool } from './git-pool.js'
import { check, current, distinct, field, list, now, requireRole } from './data.js'

// Git roots, credentials, remote names and executable paths stay on each Client.
// The project chooses from registrations, never a path or a command to run.
export function repositoryFor(store,p,alias) {
  return store.all(p,'repository').find(r=>r.id===alias)
}

export function assertMapping(store,p,d) {
  if(!d.git) return
  const r=repositoryFor(store,p,d.git.repository)
  check(!d.repositoryUnavailable && (!d.shared || (d.repositoryKey && d.checkoutId && r)),'请重新确认项目仓库映射。',409)
  if(!r) return
  check(r.deviceIds.includes(d.id) && r.base===d.git.base &&
    (!d.git.branch || d.git.branch===r.branch),'请核对项目仓库的设备授权、分支与基准提交。',409)
}

export function repositories(store,access,rules,db) {
  const local=gitPool(db,store)
  function save({projectId:p,user,permissions},input) {
    requireRole(permissions,'manage')
    return store.once(p,user.id,'repositories',input,()=>{
      const alias=field(input.alias,'仓库标识',100)
      check(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(alias),'仓库标识无效。')
      const previous=repositoryFor(store,p,alias)
      current(previous?.revision??0,input.revision)
      const branch=field(input.branch,'基准分支',120)
      check(branch.split('/').every(s=>/^[a-zA-Z0-9_][\w.-]*$/.test(s) && !s.includes('..') && !s.endsWith('.') && !s.endsWith('.lock')),'分支名无效。')
      const requested=distinct(list(input.deviceIds,'设备',128),'设备').map(k=>store.get(p,'device',k))
      check(requested.length || previous?.deviceIds.length && previous.deviceIds.every(k=>store.get(p,'device',k).shared),
        '请至少选择一台已登记的设备。')
      const devices=local.configure(p,alias,previous,requested,input.repositoryKeys)
      const base=devices.length ? devices[0].git?.base : previous.base
      current(base,input.base)
      for(const d of devices) check(!d.revoked && d.git?.repository===alias && d.git.base===base &&
        (!d.git.branch||d.git.branch===branch),'设备已停用或仓库、分支、基准提交不匹配。',409)
      check(!rules.waiting(p).some(r=>r.publisher?.alias===alias),'请先等待此仓库的自动发布规则结束，或取消相应等待。',409)
      return store.put(p,'repository',{id:alias,name:field(input.name,'仓库名称',100),branch,base,
        deviceIds:devices.map(d=>d.id),revision:input.revision+1,updatedAt:now(),updatedBy:user.name})
    })
  }

  function enable(p,r,c,a,revision){
    check(access.allowed(r.actor,p,'manage'),'仅项目管理员可以启用自动发布。',403)
    const d=store.get(p,'device',a.deviceId)
    const repo=repositoryFor(store,p,c.alias)
    const target=d.git?.publish
    check(repo && !d.revoked && d.checkoutId===a.checkoutId && target && target.repo===c.repo && target.prefix===c.prefix,
      '请先在开发机授权此仓库和分支前缀，并保存项目仓库映射。',409)
    current(repo.revision,revision)
    assertMapping(store,p,d)
    r.publisher={alias:c.alias,deviceId:d.id,deviceName:d.name,transport:target.transport,revision}
  }

  function eligible(r) {
    return !!r.publisher && r.status==='waiting' && r.phase!=='repairing' && r.deadline>now() &&
      r.publication?.sha!==r.sha
  }
  function offer({project:p,device:d}) {
    if(!d.git?.publish || d.revoked || d.repositoryUnavailable || store.all(p,'intake')[0]?.paused) return
    const r=rules.waiting(p).reverse().find(item=>eligible(item) && item.publisher.deviceId===d.id)
    if(!r || !access.allowed(r.actor,p,'manage')) return
    const a=store.get(p,'assignment',r.assignmentId)
    const repo=repositoryFor(store,p,r.publisher.alias)
    if(!repo || repo.revision!==r.publisher.revision || !repo.deviceIds.includes(d.id) ||
      a.deviceId!==d.id || a.checkoutId!==d.checkoutId || a.git?.head!==r.sha || a.git?.mode!=='write' || !a.git.ref ||
      a.git.base!==repo.base || a.git.repository!==repo.id || a.authorityLost || a.handoffStopped) return
    return {projectId:p,ruleId:r.id,assignmentId:a.id,ref:a.git.ref,sha:r.sha,
      repository:repo.id,repo:r.repository,branch:r.branch,runId:a.git.runId}
  }
  function acknowledge({project:p,device},input) {
    const r=rules.get(p,field(input.ruleId,'规则编号'))
    current(r.publisher?.deviceId,device.id)
    current(r.assignmentId,input.assignmentId)
    current(r.sha,input.sha)
    check(['published','failed'].includes(input.status),'发布状态无效。')
    if(r.publication?.sha===r.sha) {
      current(r.publication.status,input.status)
      return {ok:true}
    }
    // A fast CI callback may arrive before the local push acknowledgement.
    if(r.status==='waiting' || r.status==='fired'){
      r.publication={sha:r.sha,at:now(),status:input.status}
      rules.save(p,r)
    }
    return {ok:true}
  }
  function retry({projectId:p,user,permissions},input) {
    requireRole(permissions,'manage')
    return store.once(p,user.id,'repositories/retry',input,()=>{
      const r=rules.get(p,field(input.ruleId,'规则编号'))
      current(r.revision,input.revision)
      check(r.publisher && r.status==='waiting' && r.phase!=='repairing' && r.publication?.sha===r.sha &&
        r.publication.status==='failed' && r.deadline>now(),'当前没有可重试的发布。',409)
      delete r.publication
      rules.save(p,r)
      return {ok:true}
    })
  }
  function publication(auth,original,input,event) {
    if (input.bindingId===undefined) {
      check(original && input.repositoryKey===undefined,'没有可用的 Git 工作区授权。',403)
      return acknowledge(original,input)
    }
    const scope=local.publishers(auth.device.id).find(s=>s.device.id===input.bindingId)
    check(scope && scope.device.repositoryKey===input.repositoryKey,'此运行时没有对应的发布授权。',403)
    event.project=scope.project
    return acknowledge(scope,input)
  }
  function nextPublication(auth,original,input) {
    const direct=original && offer(original)
    if (direct) return direct
    if (!Array.isArray(input.gitPool) || !input.sharedProjects) return
    for(const scope of local.publishers(auth.device.id)) {
      if (scope.project===auth.project && input.sameProjectBindings!==true) continue
      const request=offer(scope)
      if (request) return {...request,bindingId:scope.device.id,repositoryKey:scope.device.repositoryKey}
    }
  }
  return {save,enable,offer,acknowledge,retry,publication,nextPublication,options:local.options,refresh:local.refresh}
}
