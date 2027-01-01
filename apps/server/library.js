import { check, current, id, now } from './data.js'
import { canInvoke } from './bot-access.js'

// Resources retain a single home. Only a grant creates a target-local handle.
// Physical device credentials, source paths and session IDs never enter this projection.
export function createLibrary(db, store, access, recheck) {
  db.exec(`CREATE TABLE IF NOT EXISTS resource_grants (
    id TEXT PRIMARY KEY, source TEXT NOT NULL, target TEXT NOT NULL, actor TEXT NOT NULL,
    kind TEXT NOT NULL, resource TEXT NOT NULL, revision INTEGER NOT NULL,
    device TEXT NOT NULL, binding TEXT, refs TEXT NOT NULL, createdAt TEXT NOT NULL, revokedAt TEXT
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS one_grant ON resource_grants(source,target,kind,resource,device) WHERE revokedAt IS NULL;
  CREATE INDEX IF NOT EXISTS granted_device ON resource_grants(device,binding);
  CREATE INDEX IF NOT EXISTS granted_target ON resource_grants(target) WHERE revokedAt IS NULL;`)
  const active = db.query('SELECT * FROM resource_grants WHERE revokedAt IS NULL')
  const skills = db.query(`SELECT id,name,description,revision FROM project_skill_versions
    WHERE project=? ORDER BY rowid`)
  const seen = db.query('SELECT seen FROM devices WHERE device=?')
  const manager = (user,p) => access.allowed(user,p,'manage')
  const refsOf = grant => JSON.parse(grant.refs)
  const matches = (g,r) => g.source === r.projectId && g.kind === r.kind && g.resource === r.id &&
    g.device === (r.deviceId ?? '')

  function entries(p, user, manage, grants) {
    const rows = []
    const devices = store.all(p,'device').filter(d => !d.revoked)
    const byId = new Map(devices.map(d => [d.id,d]))
    const incoming = grants.filter(g => g.target === p)
    const importedPins = new Map(incoming.flatMap(g => refsOf(g).map(pin => [pin.id,g])))
    const mine = skills.all(p)
    const documents = new Map(mine.map(s => [s.id,s]))
    function add(item, d, parent, problem) {
      const binding = d?.id
      const incomingRow = parent ?? incoming.find(g => g.binding === binding && g.kind === item.kind &&
        (item.kind === 'runtime' || item.kind === 'bot' || g.resource === item.id))
      const imported = !!(parent || (d?.shared && (item.kind!=='bot' || d.botOnly)))
      if (imported && !incomingRow) return
      const stamp = d && seen.get(incoming.find(g=>g.binding===d.id)?.device ?? d.id)?.seen
      const issue = problem || (imported ? '共享资源不能再次转授。' : d?.git ? 'Git 工作区只在原项目中使用。' :
        d && !d.sharedProjects ? '请先升级并连接支持项目隔离的 Client。' : '')
      const row = { projectId:p, revision:1, ...item, ...(d && {deviceId:d.id,deviceName:d.name,
        online:!!stamp && stamp > Date.now()-20000, harness:item.harness ?? d.harness}), imported,
        canShare:manage && !issue, ...(issue && {problem:issue}), grants:[] }
      if (imported) row.grantId = incomingRow.id
      rows.push(row)
    }
    for (const d of devices) {
      if (d.botOnly) continue
      add({kind:'runtime',id:d.id,name:d.name,harnesses:d.harnesses,defaultHarnessId:d.defaultHarnessId},d)
      for (const s of d.skills) add({kind:'localSkill',...s},d)
      for (const m of d.mcp) add({kind:'mcp',...m},d)
    }
    for (const s of documents.values()) {
      const parent = importedPins.get(s.id)
      if (parent?.kind !== 'bot') add({kind:'skill',...s},null,parent)
    }
    for (const bot of store.all(p,'bot')) {
      if (bot.revoked) continue
      const d = byId.get(bot.deviceId)
      const pins = bot.projectSkills ?? []
      const personal = bot.access?.mode === 'private'
      const restricted = bot.access?.mode === 'members' || (personal && bot.ownerId !== user.id)
      if (!manage && !canInvoke(bot,user.id)) continue
      const problem = restricted ? '仅所有者可授权私有智能体；指定成员名单不跨项目继承。' :
        !d ? '请先绑定可用运行时。' : bot.missingBinding || (d.shared && !bot.shared) || pins.some(s => importedPins.has(s.id)) ?
          '请先解除对其他共享资源的依赖。' : ''
      add({kind:'bot',personal,id:bot.id,name:bot.name,revision:bot.revision,description:bot.description,
        ownerId:bot.ownerId, modelId:bot.modelId,
        harness:d?.harnesses?.find(h=>h.id===bot.harnessId)?.name,
        skills:[...pins.map(s => mine.find(m=>m.id===s.id && m.revision===s.revision)?.name),
          ...(bot.skills??[]).map(s=>d?.skills.find(m=>m.id===s.id)?.name ?? s.id)].filter(Boolean),
        mcp:(bot.mcp??[]).map(m=>d?.mcp.find(x=>x.id===m.id)?.name ?? m.id)},
        d,null,problem)
    }
    return rows
  }

  function snapshot({projects,user,users}) {
    const managers = projects.filter(p=>manager(user.id,p.id)).map(p=>p.id)
    const grants = active.all()
    const visible = new Set(projects.map(p=>p.id))
    const items = []
    for (const {id:p} of projects) {
      const manage = managers.includes(p)
      for (const item of entries(p,user,manage,grants)) {
        if (item.personal && item.imported && item.ownerId !== user.id) {
          item.skills=[]
          item.mcp=[]
        }
        if (item.ownerId) item.ownerName = users.find(u=>u.id===item.ownerId)?.name
        const incoming = grants.find(g=>g.id === item.grantId)
        if (incoming && visible.has(incoming.source)) continue
        delete item.grantId
        for (const g of incoming ? [incoming] : grants.filter(g=>matches(g,item))) {
          if (visible.has(g.target)) item.grants.push({
            id:g.id,projectId:g.target,revision:g.revision,canRevoke:manage || managers.includes(g.target),
            targetDeviceId:g.binding,
            targetResourceId:g.kind==='bot' ? g.id : g.kind==='runtime' ? g.binding :
              g.kind==='skill' ? refsOf(g)[0].id : g.resource,
          })
        }
        items.push(item)
      }
    }
    return {managers,items}
  }

  // Pin just the approved version; never copy project history or follow future edits.
  function pin(source,target,ref) {
    const key = id()
    const copied = db.query(`INSERT INTO project_skill_versions(project,id,revision,name,description,text,createdAt,files)
      SELECT ?,?,revision,name,description,text,createdAt,files FROM project_skill_versions
      WHERE project=? AND id=? AND revision=?`).run(target,key,source,ref.id,ref.revision)
    check(copied.changes===1,'Skill 已变化，请刷新。',409)
    return {id:key,revision:ref.revision}
  }

  function grant(user,input) {
    const {projectId:source,targetId:target,kind,revision,deviceId} = input
    check(source!==target && manager(user.id,source) && manager(user.id,target),'需要同时管理来源和目标项目。',403)
    const all = active.all()
    const row = entries(source,user,true,all).find(r=>r.id===input.id && r.kind===kind && (r.deviceId??null)===(deviceId??null))
    check(row,'找不到可授权的资源。',404)
    check(row.canShare,row.problem || '此资源不能共享。',409)
    current(row.revision,revision)
    check(!all.some(g=>matches(g,row) && g.target===target),'该项目已获得此授权。',409)
    const key = id()
    const bot = kind==='bot' && store.get(source,'bot',row.id)
    const pins = (bot ? bot.projectSkills ?? [] : kind==='skill' ? [row] : []).map(s=>pin(source,target,s))
    let binding = null
    if (deviceId) {
      const machine = store.get(source,'device',deviceId)
      const same = !bot && all.find(g=>g.source===source && g.target===target && g.device===deviceId && g.kind!=='bot')
      binding = same ? same.binding : id()
      const device = same ? store.get(target,'device',binding) : {
        id:binding, name:machine.name, workspace:'独立项目工作区', shared:true, createdAt:now(),
        revoked:false, skills:[], mcp:[], ...(bot && {botOnly:true}),
        harness:machine.harness, defaultHarnessId:machine.defaultHarnessId,
        harnesses:machine.harnesses, supportsMcp:machine.supportsMcp }
      for (const [field,type] of [['skills','localSkill'],['mcp','mcp']]) {
        const allowed = bot ? bot[field].map(x=>x.id) : type===kind ? [row.id] : []
        device[field].push(...machine[field].filter(x=>allowed.includes(x.id)))
      }
      store.put(target,'device',device)
    }
    if (bot) store.put(target,'bot',{...bot,id:key,deviceId:binding,ownerId:user.id,shared:true,
      access:{mode:row.personal?'private':'project',memberIds:[]},projectSkills:pins,updatedAt:now()})
    db.query('INSERT INTO resource_grants VALUES (?,?,?,?,?,?,?,?,?,?,?,NULL)')
      .run(key,source,target,user.id,kind,row.id,revision,deviceId??'',binding,JSON.stringify(pins),now())
    return {id:key,bindingId:binding,projectSkills:pins}
  }

  function withdraw(g) {
    const p=g.target
    const pins=refsOf(g)
    db.query('UPDATE resource_grants SET revokedAt=? WHERE id=?').run(now(),g.id)
    for (const pin of pins) db.query('DELETE FROM project_skill_versions WHERE project=? AND id=?').run(p,pin.id)
    if (g.binding) {
      const d=store.get(p,'device',g.binding)
      if (g.kind==='mcp') d.mcp=d.mcp.filter(x=>x.id!==g.resource)
      if (g.kind==='localSkill') d.skills=d.skills.filter(x=>x.id!==g.resource)
      if (!db.query('SELECT 1 FROM resource_grants WHERE binding=? AND revokedAt IS NULL').get(g.binding)) {
        d.revoked=true
        d.revokedAt=now()
      }
      store.put(p,'device',d)
    }
    for (const bot of store.all(p,'bot')) {
      const uses = bot.deviceId===g.binding && g.binding && (g.kind==='mcp' ? bot.mcp.some(m=>m.id===g.resource)
        : g.kind==='localSkill' ? bot.skills.some(s=>s.id===g.resource) : store.get(p,'device',g.binding).revoked)
      if (!uses && !bot.projectSkills?.some(s=>pins.some(pin=>pin.id===s.id))) continue
      for (const row of db.query(`SELECT body FROM entities WHERE project=? AND kind='assignment'
        AND json_extract(body,'$.botId')=? AND json_extract(body,'$.status')='running'`).all(p,bot.id)) {
        const a=JSON.parse(row.body)
        if (!a.stopRequest) store.put(p,'assignment',{...a,handoffStopped:true,
          stopRequest:{by:'团队资源',at:now(),reason:'项目授权已撤销。'}})
      }
      store.put(p,'bot',{...bot,revision:bot.revision+1,updatedAt:now(),
        ...(bot.shared ? {revoked:true} : {missingBinding:true})})
    }
    recheck(p)
  }

  function command(user,action,data,event) {
    check(user,'请先登录。',401)
    const row = action==='revoke' && typeof data.grantId==='string' &&
      db.query('SELECT * FROM resource_grants WHERE id=?').get(data.grantId)
    if (action==='revoke') check(row && (manager(user.id,row.source)||manager(user.id,row.target)),'不能撤销该授权。',403)
    else check(typeof data.projectId==='string' && typeof data.targetId==='string' &&
      manager(user.id,data.projectId) && manager(user.id,data.targetId),'需要同时管理来源和目标项目。',403)
    event.projects = row ? [row.source,row.target] : [data.projectId,data.targetId]
    return store.once(event.projects[0],user.id,'library/'+action,data,()=>{
      if (!row) return grant(user,data)
      if (!row.revokedAt) withdraw(row)
      return {ok:true}
    })
  }

  function invalidate(project) {
    const targets = new Set()
    for (const g of active.all()) {
      if (project && g.source!==project) continue
      if (manager(g.actor,g.source) && manager(g.actor,g.target) &&
          (!g.device || !store.get(g.source,'device',g.device).revoked) &&
          (g.kind!=='bot' || store.get(g.source,'bot',g.resource).revision===g.revision)) continue
      withdraw(g)
      targets.add(g.target)
    }
    return [...targets]
  }
  return {command,snapshot,invalidate}
}
