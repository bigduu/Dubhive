import { check, current, id, now } from './data.js'
import { describe } from './workspace-directory.js'

export function workspaceGrants(db,store,resources,recheck) {
  const active = where => db.query('SELECT * FROM resource_grants WHERE revokedAt IS NULL AND '+where)
  const byDevice=active('device=?')
  const byResource=active('resourceId=?')
  const runtime=active("kind='runtime' AND target=? AND device=?")
  function pin(target,ref) {
    const version=resources.read(ref.id)?.body.versions?.find(v=>v.revision===ref.revision)
    check(version,'请重新确认 Skill 版本。',409)
    const key=id()
    db.query(`INSERT INTO project_skill_versions(project,id,revision,name,description,text,createdAt,files)
      VALUES(?,?,?,?,?,?,?,?)`).run(target,key,ref.revision,version.name,version.description,version.text,
      version.createdAt,JSON.stringify(version.files ?? []))
    return {id:key,revision:ref.revision}
  }

  function grant(user,r,target,revision) {
    const row=describe(r,resources.read)
    check(row.canShare,row.problem,409)
    current(row.revision,revision)
    check(!byResource.all(r.id).some(g=>g.target===target),'该项目已有此授权。',409)
    const direct = row.localOnly && runtime.get(target,row.deviceId)
    check(!row.localOnly || direct?.binding===row.deviceId,'当前运行时只支持已获直连授权的项目。',409)
    const key=id()
    const bot=r.kind==='bot' && {...r.body}
    // The project grant is independent of the owner's workspace opt-in.
    if (bot) {
      delete bot.workspaceShared
      delete bot.allowChat
      delete bot.chatRevision
      delete bot.sharingRevision
    }
    const pins=(bot ? bot.projectSkills ?? [] : r.kind==='skill' ? [row] : []).map(s=>pin(target,s))
    let binding=null
    const localBot=bot && row.localOnly
    if (localBot) {
      const d=store.get(target,'device',row.deviceId)
      check(!d.revoked && ['skills','mcp'].every(field=>(bot[field]??[]).every(cap=>d[field].some(s=>s.id===cap.id))),
        '请先为此项目授权所需的运行时能力。',409)
    } else if (row.deviceId) {
      const machine=resources.read(row.deviceId).body
      const capability=['mcp','localSkill'].includes(r.kind)
      const parent=capability && runtime.get(target,row.deviceId)
      check(!capability || parent,'请先授权此运行时。',409)
      binding=parent ? parent.binding : id()
      const device=parent ? store.get(target,'device',binding) : {
        id:binding, name:machine.name, workspace:'独立项目工作区', shared:true, createdAt:now(),
        revoked:false, skills:[], mcp:[], ...(bot && {botOnly:true}),
        harness:machine.harness, defaultHarnessId:machine.defaultHarnessId,
        harnesses:machine.harnesses, supportsMcp:machine.supportsMcp }
      check(!device.revoked,'运行时授权已失效。',409)
      for (const [field,type] of [['skills','localSkill'],['mcp','mcp']]) {
        const allowed=bot ? (bot[field]??[]).map(x=>x.id) : type===r.kind ? [row.id] : []
        device[field].push(...machine[field].filter(x=>allowed.includes(x.id)))
      }
      store.put(target,'device',device)
    }
    if (bot) store.put(target,'bot',{...bot,id:key,deviceId:localBot ? row.deviceId : binding,ownerId:r.owner,shared:true,
      access:bot.access ?? {mode:'project',memberIds:[]},projectSkills:pins,updatedAt:now()})
    resources.link({key,target,actor:user.id,kind:r.kind,resource:row.id,resourceId:r.id,revision,
      device:row.deviceId,binding,refs:pins})
    return {id:key,bindingId:binding,projectSkills:pins}
  }

  function withdraw(g) {
    if (!db.query('UPDATE resource_grants SET revokedAt=? WHERE id=? AND revokedAt IS NULL').run(now(),g.id).changes) return
    const p=g.target
    const pins=JSON.parse(g.refs)
    if (g.direct && g.kind==='skill') pins.push({id:g.resource})
    for (const pin of pins) db.query('DELETE FROM project_skill_versions WHERE project=? AND id=?').run(p,pin.id)
    if (g.binding) {
      const device=store.get(p,'device',g.binding)
      if (g.kind==='mcp') device.mcp=device.mcp.filter(x=>x.id!==g.resource)
      if (g.kind==='localSkill') device.skills=device.skills.filter(x=>x.id!==g.resource)
      if (g.kind==='runtime' || g.kind==='bot') {
        // A machine and its local tools are one execution boundary. Other
        // grants on that physical machine use independent bindings.
        db.query('UPDATE resource_grants SET revokedAt=? WHERE binding=? AND revokedAt IS NULL').run(now(),g.binding)
        Object.assign(device,{revoked:true,revokedAt:now(),skills:[],mcp:[]})
      }
      store.put(p,'device',device)
    }
    for (const bot of store.all(p,'bot')) {
      if (bot.revoked) continue
      const removed=g.kind==='bot' && bot.id===(g.direct ? g.resource : g.id)
      const uses=g.binding && bot.deviceId===g.binding && (g.kind==='mcp' ? bot.mcp.some(m=>m.id===g.resource)
        : g.kind==='localSkill' ? bot.skills.some(s=>s.id===g.resource) : true)
      if (!removed && !uses && !bot.projectSkills?.some(s=>pins.some(pin=>pin.id===s.id))) continue
      for (const row of db.query(`SELECT body FROM entities WHERE project=? AND kind='assignment'
        AND json_extract(body,'$.botId')=? AND json_extract(body,'$.status')='running'`).all(p,bot.id)) {
        const a=JSON.parse(row.body)
        if (!a.stopRequest) store.put(p,'assignment',{...a,handoffStopped:true,
          stopRequest:{by:'工作空间',at:now(),reason:'项目授权已撤销。'}})
      }
      if (bot.shared && !removed) {
        // A legacy direct device may host a projected agent without a separate
        // runtime handle. Remove its tool pins with the affected authorization.
        const dependent=db.query("SELECT * FROM resource_grants WHERE id=? AND target=? AND kind='bot' AND revokedAt IS NULL").get(bot.id,p)
        if (dependent) { withdraw(dependent); continue }
      }
      store.put(p,'bot',{...bot,revision:bot.revision+1,updatedAt:now(),
        ...(removed || bot.shared ? {revoked:true} : {missingBinding:true})})
    }
    recheck(p)
  }
  function revokeAll(rows) {
    for (const row of rows) withdraw(row)
    return [...new Set(rows.map(g=>g.target))]
  }
  return {grant,withdraw,revokeAll,byDevice,byResource}
}
