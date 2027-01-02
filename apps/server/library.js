import { grantStore } from './storage/grant.js'
import { eligibleMember, memberByName } from './storage/workspace-use.js'
import { check, current, id, now } from './data.js'
import { agentLibrary } from './agent-library.js'
import { skillContent } from './project-skills.js'
import { WORKSPACE_ID, WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { directory } from './workspace-directory.js'
import { workspaceGrants } from './workspace-grants.js'

// Project entities are execution handles. A workspace command can be completed
// with zero projects; a grant consults only its destination's current policy.
export function createLibrary(db, store, access, { pair, saveSkill:saveProjectSkill }, recheck) {
  const resources=store.resources
  const manager=(user,p)=>typeof p==='string' && p!==WORKSPACE_SCOPE && access.allowed(user,p,'manage')
  const grants=grantStore(db)
  const rules=workspaceGrants(db,store,grants,recheck)
  const agents=agentLibrary(db, store, {
    allowed:access.allowed,
    eligible:key=>eligibleMember(db,key), byResource:grants.byResource, revokeAll:rules.revokeAll, recheck,
  })

  function own(user,key,kind) {
    const row=resources.read(key)
    check(row && row.owner===user.id && (!kind || row.kind===kind) && !row.body.revoked,'找不到工作空间资源。',404)
    return row
  }

  function registered(owner,p,d) {
    const workspace=p===WORKSPACE_ID
    resources.addDevice(owner,workspace ? null : p,d)
  }

  function saveSkill(user,data) {
    const prior=data.id===undefined ? null : own(user,data.id,'skill').body
    current(prior?.revision,data.revision)
    const {files,...content}=skillContent(data,data.files===undefined ? prior?.files : data.files)
    const version={...content,revision:(prior?.revision??0)+1,createdAt:now(),...(files.length && {files})}
    const skill={id:prior?.id??id(),...version,versions:[...(prior?.versions??[]),version]}
    resources.save('skill',user.id,skill)
    return skill
  }

  // A discovery request belongs to the physical runtime. Mirror only the
  // request metadata to a direct project handle, never another grant's tools.
  function requestRefresh(row, project, projection) {
    const d = row.body
    check(!d.revoked && d.supportsRefresh && d.harnesses,'请更新 Client 并启用自动发现。',409)
    if (!d.refreshId) {
      check(!d.refreshRequestedAt || Date.now()-Date.parse(d.refreshRequestedAt)>=30000,'刚刚请求过重新发现，请稍后重试。',429)
      const request = { refreshId:id(), refreshRequestedAt:now() }
      resources.save('runtime',row.owner,{...d,...request})
      if (projection) store.put(project,'device',{...projection,...request})
    }
    return {ok:true}
  }

  function disable(device,event) {
    resources.save('runtime',device.owner,{...device.body,revoked:true,revokedAt:now()})
    resources.use.invalidate()
    event.projects=rules.revokeAll(grants.byDevice(device.id))
    recheck(WORKSPACE_SCOPE)
    return {ok:true}
  }

  function command(user,action,data,event,origin) {
    check(user,'请先登录。',401)
    check(!user.guest && eligibleMember(db,user.id),'当前账号不能管理工作空间资源。',403)
    // A personal agent can be shared before either member joins a project.
    // Resolve only a known workspace name, never a prefix or a project roster.
    if (action==='member') {
      const name=typeof data.name==='string' && data.name.trim().normalize('NFC')
      check(name && [...name].length<=100 && !/[\p{Cc}\p{Cs}]/u.test(name),'请输入完整的成员名称。')
      const member=memberByName(db,name,user.id)
      return {member}
    }
    if (action==='pair') return pair(user,origin)
    const device=/^devices\/([^/]+)\/(refresh|revoke)$/.exec(action)
    const row=device && own(user,device[1],'runtime')
    const g=action==='revoke' && typeof data.grantId==='string' && grants.get(data.grantId)
    if (action==='revoke') check(g && (manager(user.id,g.target) || resources.read(g.resourceId)?.owner===user.id),
      '不能撤销该授权。',403)
    let resource
    if (action==='grant') {
      check(manager(user.id,data.targetId),'需要管理目标项目。',403)
      resource=own(user,data.resourceId)
    }
    const run=()=>{
      if (action==='use' || action==='unuse') {
        const result=resources.use.change(action,own(user,data.resourceId),data)
        event.project=WORKSPACE_SCOPE
        if (action==='unuse') recheck(WORKSPACE_SCOPE)
        return result
      }
      if (action==='grant') {
        event.projects=[data.targetId]
        return rules.grant(user,resource,data.targetId,data.revision)
      }
      if (action==='revoke') {
        event.projects=[g.target]
        if (!g.revokedAt) rules.withdraw(g)
        return {ok:true}
      }
      if (action==='skills') return saveSkill(user,data)
      if (action==='bots') {
        const prior=data.id==null ? null : own(user,data.id,'bot').body
        return agents.saveWorkspace(user,prior,data,event)
      }
      if (device) {
        if (device[2]==='revoke') return disable(row,event)
        return requestRefresh(row)
      }
      check(false,'操作不存在。',404)
    }
    if (data.operationId===undefined && ['skills','bots'].includes(action)) return run()
    return store.once(WORKSPACE_ID,user.id,'library/'+action,data,run)
  }

  // Project forms create the resource and its grant atomically.
  function projectCommand(scope,path,data,origin,event) {
    const p=scope.projectId, user=scope.user
    const device=/^devices\/([^/]+)\/(refresh|revoke)$/.exec(path)
    check(device || ['bots','skills','pair'].includes(path),'此操作不存在。',404)
    check(p!==WORKSPACE_SCOPE,'只能在项目中管理此授权。',403)
    access.authorize(scope,'manage')
    if (path==='pair') return pair(user,origin,p,scope.profile.name)

    const key=device?.[1] ?? data.id
    const resource=key && resources.read(key)
    const projection=device && store.get(p,'device',key)
    if (projection?.revoked) {
      check(device[2]==='revoke','该运行时已停用。',409)
      return {ok:true}
    }
    if (resource) {
      check(grants.byResource(key).some(g=>g.target===p && g.direct),'此项目找不到该资源。',404)
      check(resource.owner===user.id,'请由工作空间资源所有者编辑。',403)
    }
    if (path==='bots') return agents.saveProject(scope,resource?.body,data,event)
    if (path==='skills') {
      const saved=saveProjectSkill(p,user,data)
      check(saved,'此项目找不到该资源。',404)
      if (!resource || resource.body.revision<saved.revision) resources.attach(user.id,p,'skill',saved)
      return saved
    }
    check(resource?.kind==='runtime' && !projection.shared,'共享运行时请在工作空间管理。',403)
    if (device[2]==='revoke') {
      check(!grants.byDevice(key).some(g=>g.target!==p),'运行时正在跨项目使用，请在工作空间中管理授权。',409)
      return disable(resource,event)
    }
    check(Object.keys(data).every(k=>k==='operationId'),'重新发现不接受任何参数。')
    return store.once(p,user.id,path,data,()=>requestRefresh(resource,p,projection))
  }

  function invalidate() {
    resources.use.invalidate()
    const dead=grants.revokedOwner()
    const invalid=grants.delegated()
      .filter(g=>!manager(g.actor,g.target))
    rules.revokeAll([...dead,...invalid])
  }
  return {command,registered,projectCommand,invalidate,snapshot:(state,agent)=>directory(db,store,access,state,agent)}
}
