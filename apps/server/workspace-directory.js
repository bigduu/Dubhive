import { modelProfiles } from './storage/model-profiles.js'
import { pluginDevice } from './native-projects.js'
import { agentActivity, ownedResources, listedMember, visibleGrants, skillSummary } from './storage/workspace-directory.js'
import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { runtimeOnline, runtimePresence, runtimeSeen } from './storage/runtime.js'
import { canInvoke, canChat } from './bot-access.js'
import { sharingPolicy } from './workspace-grants.js'

function describe(resource, read) {
  const {kind,body:r}=resource
  const { device:d, localOnly, problem }=sharingPolicy(resource,read)
  const item={id:r.id,kind,resourceId:resource.id,name:r.name,ownerId:resource.owner,
    revision:r.revision ?? 1,projectId:null,canEdit:true,imported:false,
    ...(d && {deviceId:d.id,deviceName:d.name,harness:d.harness,online:d.online})}
  if (kind==='runtime') Object.assign(item,{harnesses:d.harnesses,defaultHarnessId:d.defaultHarnessId})
  if (kind==='localSkill') item.version=r.version
  if (kind==='mcp') item.tools=r.tools
  if (kind==='skill') item.description=r.description
  if (kind==='bot') Object.assign(item,{
    avatar:r.avatar,description:r.description,modelId:r.modelId,sharingRevision:r.sharingRevision??0,workspaceShared:r.workspaceShared===true,allowChat:r.allowChat===true,personal:r.access?.mode==='private',
    harness:d?.harnesses?.find(h=>h.id===r.harnessId)?.name ?? d?.harness,
    skills:[...(r.projectSkills??[]).map(s=>read(s.id)?.body.versions?.find(v=>v.revision===s.revision)?.name),
      ...(r.skills??[]).map(s=>d?.skills.find(m=>m.id===s.id)?.name)].filter(Boolean),
    mcp:(r.mcp??[]).map(m=>d?.mcp.find(x=>x.id===m.id)?.name).filter(Boolean)})
  return {...item,...(localOnly && {localOnly:true}),canShare:!problem,...(problem && {problem})}
}

// Only the same callable subset as the workspace queue belongs in the
// directory. Do not put another owner's recipe in the studio's editable list.
function sharedAgents(db,store,bots,user) {
  const agents=bots.filter(bot=>bot.ownerId!==user.id &&
    (canInvoke(bot,user.id) || canChat(bot,user.id)))
  if (!agents.length) return []
  const seen=runtimeSeen(db,WORKSPACE_SCOPE)
  return agents.map(bot=>{
    const device=store.get(WORKSPACE_SCOPE,'device',bot.deviceId)
    const selected=device.harnesses?.find(h=>h.id===(bot.harnessId ?? device.defaultHarnessId))
    return {id:bot.id,resourceId:bot.id,kind:'bot',name:bot.name,avatar:bot.avatar,description:bot.description,
      ownerId:bot.ownerId,ownerName:bot.ownerName,revision:bot.revision,
      deviceName:device.name,harness:selected?.name ?? device.harness,online:runtimeOnline(seen.get(device.id)),
      projectId:null,grants:[],workspaceShared:bot.workspaceShared,allowChat:canChat(bot,user.id),canInvoke:canInvoke(bot,user.id),canEdit:false,canShare:false}
  })
}

// Use only the caller's *visible* grants. A bot authorized to a project
// runs under its local binding, which is distinct from the workspace ID.
// The activity feed never includes conversations or raw assignment payloads.
function activity(db,item) {
  const bindings = item.grants.map(g=>[g.projectId,g.targetResourceId])
  if (!item.imported && (item.canEdit || item.canInvoke)) bindings.push([WORKSPACE_SCOPE,item.id])
  return agentActivity(db,bindings)
}

export function directory(db,store,access,{projects,user,users},agent) {
  if (user.guest) return {managers:[],items:[],devices:[],bots:[],members:[],projectSkills:[],canCreate:false}
  const permissions=access.projectPermissions(user.id)
  const visible=projects.filter(p=>permissions.has(p.id)).map(p=>p.id)
  const managers=visible.filter(id=>permissions.get(id).includes('manage'))
  const resources=new Map()
  const profiles=modelProfiles(db)
  const result={managers,items:[],devices:[],bots:[],projectSkills:[],canCreate:true}
  for (const row of ownedResources(db,user.id)) {
    const body=row.body
    if (body.revoked) continue
    if (row.kind==='runtime') {
      Object.assign(body,runtimePresence(row.seen))
      const device=pluginDevice(body)
      for (const harness of device.harnesses ?? []) {
        if (harness.status!=='ready') continue
        const options=profiles.available(user.id,device.id,harness.id)
        if (!options.length) continue
        device.modelProfiles ??= {}
        device.modelProfiles[harness.id]=options
      }
      result.devices.push(device)
    } else if (row.kind==='skill') result.projectSkills.push(body)
    else if (row.kind==='bot') result.bots.push(body)
    resources.set(row.id,row)
  }
  for (const [key,r] of store.resources.use.forMember(user.id)) {
    resources.set(key,r)
    if (r.kind==='runtime') result.devices.push({...pluginDevice(r.body),borrowed:true})
    if (r.kind==='skill') result.projectSkills.push({...r.body,borrowed:true})
  }
  // The editor must preserve existing settings without exposing a directory
  // of unrelated people. Resolve only existing allowlist entries and the
  // accounts already visible to this user.
  const members=new Map(users.filter(u=>!u.guest).map(u=>[u.id,u]))
  for (const bot of result.bots) for (const id of bot.access?.memberIds ?? []) {
    if (members.has(id)) continue
    const u=listedMember(db,id)
    if (u) members.set(id,{id,name:u.name,disabled:!!u.disabled})
  }
  result.members=[...members.values()]
  const rows=new Map()
  const devices=new Map(result.devices.map(d=>[d.id,d]))
  for (const r of resources.values()) {
    if (['localSkill','mcp'].includes(r.kind) && !resources.has(r.body.deviceId)) continue
    const item={...describe(r,k=>resources.get(k)),ownerName:user.name,grants:[]}
    if (r.kind==='bot' && r.owner===user.id && r.body.modelProfileId) {
      const {deviceId,harnessId,modelProfileId}=r.body
      const profile=devices.get(deviceId)?.modelProfiles?.[harnessId]?.find(p=>p.id===modelProfileId)
      if (profile) item.modelLabel=profile.name+' · '+profile.model
      else {
        item.canShare=false
        item.problem='工作空间模型配置不可用，请重新选择。'
        item.modelLabel='配置不可用'
      }
    }
    if (r.owner!==user.id) Object.assign(item,{canShare:false,canEdit:false,borrowed:true,ownerName:r.ownerName,
      problem:'已获个人使用权。可绑定自己的智能体，不能编辑或再授权。'})
    else if (r.kind!=='bot') item.recipients=store.resources.use.recipients(r.id)
    result.items.push(item)
    rows.set(r.id,item)
  }
  const callable = store.all(WORKSPACE_SCOPE,'bot')
  result.runnable = callable.filter(bot=>canInvoke(bot,user.id)).map(bot=>bot.id)
  for (const item of sharedAgents(db,store,callable,user)) {
    result.items.push(item)
    rows.set(item.id,item)
  }
  // Combine grants only when the underlying resource is visible in its own
  // right. Project-only access never reveals the workspace identity.
  for (const g of visibleGrants(db,visible)) {
    const key=g.direct ? g.resource : g.kind==='bot' ? g.id : g.kind==='runtime' ? g.binding :
      g.kind==='skill' ? g.refs[0].id : g.resource
    const grant={id:g.id,projectId:g.target,revision:g.revision,canRevoke:managers.includes(g.target),
      targetDeviceId:g.binding || g.device || null,targetResourceId:key}
    const visibleRow=rows.get(g.resourceId)
    if (visibleRow) {
      visibleRow.grants.push({...grant,canRevoke:visibleRow.canEdit || grant.canRevoke})
      continue
    }
    const item={id:key,resourceId:g.id,kind:g.kind,projectId:null,canShare:false,canEdit:false,imported:true,
      grants:[grant],revision:g.revision,problem:'只有资源所有者可以编辑或授权。'}
    if (g.kind==='skill') {
      const doc=skillSummary(db,g.target,key,g.revision)
      if (!doc) continue
      Object.assign(item,doc)
    } else {
      const bot=g.kind==='bot' && store.get(g.target,'bot',key)
      if (bot && !canInvoke(bot,user.id) && !managers.includes(g.target)) continue
      const deviceId=bot ? bot.deviceId : g.binding
      const device=deviceId && store.get(g.target,'device',deviceId)
      const body=bot || (g.kind==='runtime' ? device : device?.[g.kind==='mcp'?'mcp':'skills']?.find(m=>m.id===key))
      if (!body || body.revoked) continue
      Object.assign(item,{name:body.name,deviceId,deviceName:device?.name,harness:device?.harness,
        online:runtimeOnline(g.seen),version:body.version,tools:body.tools})
      if (bot) Object.assign(item,{avatar:bot.avatar,ownerId:bot.ownerId,ownerName:users.find(u=>u.id===bot.ownerId)?.name,
        personal:bot.access?.mode==='private',modelId:bot.modelId})
      grant.targetDeviceId=deviceId
    }
    result.items.push(item)
  }
  for (const item of result.items) {
    if (!item.localOnly) continue
    item.allowedProjects=rows.get(item.deviceId)?.grants.filter(g=>g.targetDeviceId===item.deviceId).map(g=>g.projectId) ?? []
    if (!item.allowedProjects.length) {
      item.canShare=false
      item.problem='当前运行时需要有效的直连授权，或更换支持跨项目执行的 Client。'
    }
  }
  const selected = agent && result.items.find(item=>item.kind==='bot' && item.resourceId===agent)
  if (selected) selected.activity=activity(db,selected)
  return result
}
