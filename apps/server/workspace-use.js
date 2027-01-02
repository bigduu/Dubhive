import { check, current, id } from './data.js'
import { runtimeOnline } from './runtime-store.js'

// A use receipt belongs to one member. New consent creates a new receipt so
// withdrawing and granting again can never resume an old session.
export function workspaceUse(db,resources) {
  db.exec(`CREATE TABLE IF NOT EXISTS workspace_use (
    id TEXT PRIMARY KEY, resource TEXT NOT NULL REFERENCES workspace_resources(id),
    member TEXT NOT NULL REFERENCES access_users(id), revision INTEGER NOT NULL,
    UNIQUE(resource,member)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS workspace_use_member ON workspace_use(member)`)
  const valid=db.query('SELECT 1 FROM workspace_use WHERE id=? AND member=?')
  const consent=db.query('SELECT * FROM workspace_use WHERE resource=? AND member=?')
  const remove=db.query('DELETE FROM workspace_use WHERE resource=? AND member=? AND id=?')
  const eligible=db.query('SELECT 1 FROM access_users WHERE id=? AND NOT disabled AND NOT guest')
  const borrowed=()=>db.query(`SELECT r.*,g.id receipt,g.revision,u.name ownerName,d.seen
    FROM workspace_use g JOIN workspace_resources r ON g.resource=r.id
    JOIN access_users u ON u.id=r.owner LEFT JOIN devices d ON d.device=r.id
    WHERE g.member=? AND NOT u.disabled ORDER BY r.rowid`)
  const recipients=db.query(`SELECT g.id,g.member,g.revision,u.name FROM workspace_use g
    JOIN access_users u ON u.id=g.member WHERE g.resource=? ORDER BY g.rowid`)
  function change(action,resource,{member,revision,grantId}) {
    check(['runtime','mcp','localSkill','skill'].includes(resource.kind),'此资源不支持单独授权。')
    check(typeof member==='string' && resource.owner!==member && eligible.get(member),'请选择有效的工作空间成员。')
    const machine=resource.kind==='runtime' ? resource : resources.read(resource.body.deviceId)
    if (action==='unuse') {
      check(typeof grantId==='string' && remove.run(resource.id,member,grantId).changes,'授权已变化，请刷新。',409)
      if (resource.kind==='runtime') db.query(`DELETE FROM workspace_use WHERE member=? AND resource IN
        (SELECT id FROM workspace_resources WHERE kind IN ('mcp','localSkill') AND json_extract(body,'$.deviceId')=?)`)
        .run(member,resource.id)
      return {ok:true}
    }
    current(resource.body.revision??1,revision)
    if (resource.kind!=='skill') {
      check(machine?.owner===resource.owner && machine.body.sharedProjects && !machine.body.revoked,
        '需要支持隔离执行的运行时。',409)
      check(resource.kind==='runtime' || consent.get(machine.id,member),'请先给该成员授权此运行时。',409)
    }
    check(!consent.get(resource.id,member),'已授权此成员，请先撤销旧授权。',409)
    const key=id()
    db.query('INSERT INTO workspace_use VALUES (?,?,?,?)').run(key,resource.id,member,revision)
    return {id:key}
  }
  function invalidate() {
    db.exec(`DELETE FROM workspace_use WHERE member IN (SELECT id FROM access_users WHERE disabled OR guest)
      OR resource IN (SELECT r.id FROM workspace_resources r JOIN access_users u ON r.owner=u.id
        WHERE u.disabled OR u.guest OR json_extract(r.body,'$.revoked'))`)
  }
  // Return only the selected version or approved capability descriptors.
  // Never publish paths, repository data, pairing details, or other tools.
  function forMember(member) {
    const rows=borrowed().all(member)
    const entries=new Map()
    for (const row of rows) {
      const raw=JSON.parse(row.body)
      let body
      if (row.kind==='runtime') {
        if (raw.revoked || !raw.sharedProjects) continue
        const {id,name,harness,harnesses,defaultHarnessId,supportsMcp}=raw
        body={id,name,harness,harnesses,defaultHarnessId,supportsMcp,sharedProjects:true,
          skills:[],mcp:[],workspace:'已获使用权',online:runtimeOnline(row.seen)}
      } else if (row.kind==='skill') {
        const version=raw.versions.find(v=>v.revision===row.revision)
        if (!version) continue
        const {name,description,revision,text,files=[]}=version
        const length=[...text].length+files.reduce((n,f)=>n+[...f.path].length+[...f.text].length,0)
        body={id:raw.id,name,description,revision,versions:[{name,description,revision,length}]}
      } else {
        const runtime=entries.get(raw.deviceId)
        if (!runtime) continue
        runtime.body[row.kind==='mcp'?'mcp':'skills'].push(raw)
        body=raw
      }
      entries.set(row.id,{...row,body})
    }
    return entries
  }
  function bind(member,data) {
    const receipts=[]
    const requireUse=(resource,kind,revision)=>{
      check(resource?.kind===kind && !resource.body.revoked,'找不到工作空间资源。',404)
      if (resource.owner!==member) {
        const grant=consent.get(resource.id,member)
        check(grant && (revision===undefined || revision===grant.revision),'找不到工作空间资源。',404)
        receipts.push(grant.id)
      }
      return resource.body
    }
    const device=data.deviceId==null ? null : requireUse(resources.read(data.deviceId),'runtime')
    if (receipts.length) {
      check(device.sharedProjects,'共享运行时须支持隔离执行。',409)
      const local=db.query(`SELECT id FROM workspace_resources WHERE kind=?
        AND json_extract(body,'$.deviceId')=? AND json_extract(body,'$.id')=?`)
      for (const [key,kind] of [['skills','localSkill'],['mcp','mcp']]) {
        if (!Array.isArray(data[key])) continue
        for (const item of data[key]) {
          const ref=typeof item?.id==='string' && local.get(kind,device.id,item.id)
          requireUse(resources.read(ref?.id),kind)
        }
      }
    }
    return {device,receipts,skill:pin=>requireUse(resources.read(pin.id),'skill',pin.revision)}
  }
  return {change,invalidate,forMember,bind,recipients:key=>recipients.all(key),
    active:(bot,member)=>!bot.useReceipts || bot.useReceipts.every(key=>valid.get(key,member))}
}
