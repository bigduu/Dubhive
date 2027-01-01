import { check, current, id, now } from './data.js'
import { isDeepStrictEqual } from 'node:util'
import { defineBot, WORKSPACE_ID } from './catalog.js'
import { skillContent, validatePins } from './project-skills.js'
import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { directory } from './workspace-directory.js'
import { workspaceGrants } from './workspace-grants.js'

// Compare server-validated values only. The member list denotes a set.
function recipe({avatar,starters,revision,updatedAt,workspaceShared,allowChat,chatRevision,sharingRevision,access,...config}) {
  return {...config,access:{...access,memberIds:[...access.memberIds].sort()}}
}

// Project entities are execution handles. A workspace command can be completed
// with zero projects; a grant consults only its destination's current policy.
export function createLibrary(db, store, access, catalog, recheck) {
  const resources=store.resources
  const rules=workspaceGrants(db,store,resources,recheck)
  const manager=(user,p)=>typeof p==='string' && p!==WORKSPACE_SCOPE && access.allowed(user,p,'manage')
  const enabled=db.query('SELECT 1 FROM access_users WHERE id=? AND NOT disabled AND NOT guest')
  const getGrant=db.query('SELECT * FROM resource_grants WHERE id=?')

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

  // A cosmetic change must never restart a running agent or revoke project grants.
  const profile = ({avatar,starters}) => ({avatar,starters})
  function updateProfiles(links,bot) {
    for (const link of links) {
      const existing = store.get(link.target,'bot',link.direct ? link.resource : link.id)
      store.put(link.target,'bot',{...existing,...profile(bot),...(link.direct && {sharingRevision:bot.sharingRevision})})
    }
  }

  function saveBot(user,data,event) {
    const prior=data.id==null ? null : own(user,data.id,'bot').body
    // A sharing change does not invalidate recipe pins, but it must still
    // serialize with concurrent edits (including an off/on round trip).
    const sharingRevision=prior?.sharingRevision ?? 0
    if (prior) current(sharingRevision,data.sharingRevision ?? 0)
    const {device,receipts,skill}=resources.use.bind(user.id,data)
    const members={allowed:key=>!!enabled.get(key)}
    const bot=defineBot(members,{user},prior,data,device,pins=>validatePins(pins,pin=>{
      const doc=skill(pin)
      const version=doc.versions.find(v=>v.revision===pin.revision)
      check(version,'找不到指定的 Skill 版本。',409)
      return {id:doc.id,...version}
    }))
    bot.ownerId=user.id
    bot.workspaceShared=data.workspaceShared===undefined ? prior?.workspaceShared ?? false : data.workspaceShared
    check(typeof bot.workspaceShared==='boolean','请选择是否允许工作空间成员使用。')
    bot.allowChat=data.allowChat===undefined ? prior?.allowChat ?? false : data.allowChat
    check(typeof bot.allowChat==='boolean','请选择是否允许个人对话。')
    if (receipts.length) {
      check(!bot.workspaceShared && !bot.allowChat,'使用他人授权资源的智能体仅限本人调用。',403)
      bot.access={mode:'private',memberIds:[]}
      bot.useReceipts=receipts.sort()
    }
    if (bot.workspaceShared || bot.allowChat) {
      check(bot.access.mode!=='private','仅自己可用的智能体不能共享到工作空间。')
      check(device?.sharedProjects,'请先绑定支持隔离工作目录的 Client。',409)
    }
    const chatChanged=prior && bot.allowChat !== (prior.allowChat ?? false)
    bot.chatRevision=(prior?.chatRevision ?? 0)+(chatChanged ? 1 : 0)
    const profileChanged=prior && !isDeepStrictEqual(profile(bot),profile(prior))
    const changed=profileChanged || chatChanged || (prior && bot.workspaceShared !== (prior.workspaceShared ?? false))
    bot.sharingRevision=sharingRevision+(changed ? 1 : 0)
    if (prior) {
      const links=rules.byResource.all(bot.id)
      if (isDeepStrictEqual(recipe(prior),recipe(bot))) {
        if (!changed) return prior
        bot.revision=prior.revision
        if (profileChanged) updateProfiles(links,bot)
        // Project aliases have independent invocation policies. Re-check
        // inherited workflows immediately without invalidating those aliases.
        event.projects=links.map(link=>link.target)
      } else event.projects=rules.revokeAll(links)
    }
    resources.save('bot',user.id,bot)
    if (bot.workspaceShared || prior?.workspaceShared || bot.allowChat || prior?.allowChat) event.project=WORKSPACE_SCOPE
    if (prior) {
      recheck(WORKSPACE_SCOPE)
      if (bot.revision===prior.revision) for (const p of event.projects) recheck(p)
    }
    return bot
  }

  function disable(device,event) {
    resources.save('runtime',device.owner,{...device.body,revoked:true,revokedAt:now()})
    resources.use.invalidate()
    event.projects=rules.revokeAll(rules.byDevice.all(device.id))
    recheck(WORKSPACE_SCOPE)
    return {ok:true}
  }

  function command(user,action,data,event,origin) {
    check(user,'请先登录。',401)
    check(!user.guest,'访客只能查看已获授权的项目。',403)
    // A personal agent can be shared before either member joins a project.
    // Resolve only a known workspace name, never a prefix or a project roster.
    if (action==='member') {
      const name=typeof data.name==='string' && data.name.trim().normalize('NFC')
      check(name && [...name].length<=100 && !/[\p{Cc}\p{Cs}]/u.test(name),'请输入完整的成员名称。')
      const member=db.query('SELECT id,name FROM access_users WHERE name=? AND id<>? AND NOT guest AND NOT disabled')
        .get(name,user.id)
      return {member}
    }
    if (action==='pair') return catalog.pair(user,origin)
    const device=/^devices\/([^/]+)\/(refresh|revoke)$/.exec(action)
    const row=device && own(user,device[1],'runtime')
    const g=action==='revoke' && typeof data.grantId==='string' && getGrant.get(data.grantId)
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
      if (action==='bots') return saveBot(user,data,event)
      if (device) {
        if (device[2]==='revoke') return disable(row,event)
        const d=row.body
        check(d.supportsRefresh && d.harnesses,'请更新 Client 并启用自动发现。',409)
        if (!d.refreshId) {
          check(!d.refreshRequestedAt || Date.now()-Date.parse(d.refreshRequestedAt)>=30000,'刚刚请求过重新发现，请稍后重试。',429)
          resources.save('runtime',user.id,{...d,refreshId:id(),refreshRequestedAt:now()})
        }
        return {ok:true}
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
    const key=device?.[1] ?? (['bots','skills'].includes(path) && data.id)
    const r=key && resources.read(key)
    if (r) {
      check(scope.permissions.includes('manage'),'缺少此项目的操作权限。',403)
      if (device) {
        const projection=store.get(p,'device',key)
        if (projection.revoked && device[2]==='revoke') return {ok:true}
        check(!projection.revoked,'该运行时已停用。',409)
      }
      check(rules.byResource.all(key).some(g=>g.target===p && g.direct),'此项目找不到该资源。',404)
      check(r.owner===user.id,'请由工作空间资源所有者编辑。',403)
      if (device?.[2]==='revoke') check(!rules.byDevice.all(key).some(g=>g.target!==p),
        '运行时正在跨项目使用，请在工作空间中管理授权。',409)
    }
    const prior = path==='bots' && r && store.get(p,'bot',key)
    if (prior) current(prior.sharingRevision ?? 0,data.sharingRevision ?? 0)
    const saved=catalog.manage(scope,path,data,origin)
    if (path==='bots') {
      if (prior && !isDeepStrictEqual(profile(prior),profile(saved)) && isDeepStrictEqual(recipe(prior),recipe(saved))) {
        const links=rules.byResource.all(saved.id)
        const changes={...profile(saved),sharingRevision:(r.body.sharingRevision ?? 0)+1}
        store.put(p,'bot',{...prior,...changes})
        resources.save('bot',user.id,{...r.body,...changes})
        updateProfiles(links.filter(g=>!g.direct),saved)
        event.projects=links.map(link=>link.target)
        return {...prior,...changes}
      }
      resources.attach(user.id,p,'bot',saved,saved.deviceId)
      recheck(WORKSPACE_SCOPE)
      event.projects=rules.revokeAll(rules.byResource.all(saved.id).filter(g=>!g.direct))
    }
    if (path==='skills') {
      const latest=resources.read(saved?.id)
      check(saved,'此项目找不到该资源。',404)
      if (!latest || latest.body.revision<saved.revision) resources.attach(user.id,p,'skill',saved)
    }
    if (device) {
      check(r && r.kind==='runtime','共享运行时请在工作空间管理。',403)
      if (device[2]==='revoke') return disable(r,event)
      const {refreshId,refreshRequestedAt}=store.get(p,'device',key)
      resources.save('runtime',r.owner,{...r.body,refreshId,refreshRequestedAt})
    }
    return saved
  }
  function invalidate() {
    resources.use.invalidate()
    const dead=db.query(`SELECT g.* FROM resource_grants g JOIN workspace_resources r ON g.resourceId=r.id
      JOIN access_users u ON u.id=r.owner WHERE g.revokedAt IS NULL AND u.disabled`).all()
    const invalid=db.query('SELECT * FROM resource_grants WHERE direct=0 AND revokedAt IS NULL').all()
      .filter(g=>!manager(g.actor,g.target))
    rules.revokeAll([...dead,...invalid])
  }
  return {command,registered,projectCommand,invalidate,snapshot:(state,agent)=>directory(db,store,access,state,agent)}
}
