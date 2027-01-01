import { canInvoke } from './bot-access.js'

export function describe(resource, read) {
  const {kind,body:r}=resource
  const d=kind==='runtime' ? r : read(r.deviceId)?.body
  // An older or Git-bound Client can still use its explicit, direct runtime
  // permission. It must never receive a new cross-project binding.
  const localOnly = !!d && kind!=='runtime' && (!!d.git || !d.sharedProjects)
  const reason = !d && kind!=='skill' ? '请先绑定工作空间运行时。' :
    d?.revoked ? '运行时已停用。' : localOnly ? '' : d?.git ? 'Git 工作区仅限已绑定的项目。' :
    d && !d.sharedProjects ? '请先连接支持会话隔离的新版 Client。' : ''
  const item={id:r.id,kind,resourceId:resource.id,name:r.name,ownerId:resource.owner,
    revision:r.revision ?? 1,projectId:null,canEdit:true,imported:false,
    ...(d && {deviceId:d.id,deviceName:d.name,harness:d.harness,online:d.online})}
  if (kind==='runtime') Object.assign(item,{harnesses:d.harnesses,defaultHarnessId:d.defaultHarnessId})
  if (kind==='localSkill') item.version=r.version
  if (kind==='mcp') item.tools=r.tools
  if (kind==='skill') item.description=r.description
  if (kind==='bot') Object.assign(item,{
    description:r.description,modelId:r.modelId,personal:r.access?.mode==='private',
    harness:d?.harnesses?.find(h=>h.id===r.harnessId)?.name ?? d?.harness,
    skills:[...(r.projectSkills??[]).map(s=>read(s.id)?.body.versions?.find(v=>v.revision===s.revision)?.name),
      ...(r.skills??[]).map(s=>d?.skills.find(m=>m.id===s.id)?.name)].filter(Boolean),
    mcp:(r.mcp??[]).map(m=>d?.mcp.find(x=>x.id===m.id)?.name).filter(Boolean)})
  const dependent = kind==='bot' && (r.missingBinding || read(r.deviceId)?.owner!==resource.owner ||
    r.projectSkills?.some(pin=>read(pin.id)?.owner!==resource.owner))
  const problem = reason || (dependent ? '请先选择自己管理的运行时和 Skill。' : '')
  return {...item,...(localOnly && {localOnly:true}),canShare:!problem,...(problem && {problem})}
}

export function directory(db,store,access,{projects,user,users}) {
  const managers=projects.filter(p=>access.allowed(user.id,p.id,'manage')).map(p=>p.id)
  const visible=new Set(projects.map(p=>p.id))
  const mine=db.query(`SELECT r.*,d.seen FROM workspace_resources r LEFT JOIN devices d ON d.device=r.id
    WHERE r.owner=? ORDER BY r.rowid`).all(user.id)
  const resources=new Map()
  const result={managers,items:[],devices:[],bots:[],projectSkills:[],canCreate:true}
  for (const row of mine) {
    const body=JSON.parse(row.body)
    if (body.revoked) continue
    if (row.kind==='runtime') {
      body.online=!!row.seen && row.seen>Date.now()-20000
      body.lastSeenAt=row.seen ? new Date(row.seen).toISOString() : null
      result.devices.push(body)
    } else if (row.kind==='skill') result.projectSkills.push(body)
    else if (row.kind==='bot') result.bots.push(body)
    resources.set(row.id,{...row,body})
  }
  // The editor must preserve existing settings without exposing a directory
  // of unrelated people. Resolve only existing allowlist entries and the
  // accounts already visible to this user.
  const members=new Map(users.map(u=>[u.id,u]))
  const member=db.query('SELECT id,name,disabled FROM access_users WHERE id=?')
  for (const bot of result.bots) for (const id of bot.access?.memberIds ?? []) {
    if (members.has(id)) continue
    const u=member.get(id)
    if (u) members.set(id,{id,name:u.name,disabled:!!u.disabled})
  }
  result.members=[...members.values()]
  const rows=new Map()
  for (const r of resources.values()) {
    if (['localSkill','mcp'].includes(r.kind) && !resources.has(r.body.deviceId)) continue
    const item={...describe(r,k=>resources.get(k)),ownerName:user.name,grants:[]}
    result.items.push(item)
    rows.set(r.id,item)
  }
  // A project user only gets the local handle and the fields already visible
  // in that project. Never correlate different projects via a hidden global ID.
  for (const g of db.query('SELECT * FROM resource_grants WHERE revokedAt IS NULL ORDER BY rowid').all()) {
    if (!visible.has(g.target)) continue
    const key=g.direct ? g.resource : g.kind==='bot' ? g.id : g.kind==='runtime' ? g.binding :
      g.kind==='skill' ? JSON.parse(g.refs)[0].id : g.resource
    const grant={id:g.id,projectId:g.target,revision:g.revision,canRevoke:managers.includes(g.target),
      targetDeviceId:g.binding || g.device || null,targetResourceId:key}
    const owned=rows.get(g.resourceId)
    if (owned) {
      owned.grants.push({...grant,canRevoke:true})
      continue
    }
    const item={id:key,resourceId:g.id,kind:g.kind,projectId:null,canShare:false,canEdit:false,imported:true,
      grants:[grant],revision:g.revision,problem:'只有资源所有者可以编辑或授权。'}
    if (g.kind==='skill') {
      const doc=db.query('SELECT name,description FROM project_skill_versions WHERE project=? AND id=? AND revision=?')
        .get(g.target,key,g.revision)
      if (!doc) continue
      Object.assign(item,doc)
    } else {
      const bot=g.kind==='bot' && store.get(g.target,'bot',key)
      if (bot && !canInvoke(bot,user.id) && !managers.includes(g.target)) continue
      const deviceId=bot ? bot.deviceId : g.binding
      const device=deviceId && store.get(g.target,'device',deviceId)
      const body=bot || (g.kind==='runtime' ? device : device?.[g.kind==='mcp'?'mcp':'skills']?.find(m=>m.id===key))
      if (!body || body.revoked) continue
      const stamp=db.query('SELECT seen FROM devices WHERE device=?').get(g.device)?.seen
      Object.assign(item,{name:body.name,deviceId,deviceName:device?.name,harness:device?.harness,
        online:!!stamp && stamp>Date.now()-20000,version:body.version,tools:body.tools})
      if (bot) Object.assign(item,{ownerId:bot.ownerId,ownerName:users.find(u=>u.id===bot.ownerId)?.name,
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
  return result
}
