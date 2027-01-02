import { check, id, now } from '../data.js'

export const resourceRow = row => row && { ...row, body:JSON.parse(row.body) }

// One database = one Workspace. No project foreign key, hidden project, or owner
// lookup via a project. Local capability names are scoped to their runtime.
export function workspaceStore(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS workspace_resources (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, owner TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS workspace_capability ON workspace_resources(kind,json_extract(body,'$.deviceId'),json_extract(body,'$.id'))
      WHERE kind IN ('localSkill','mcp');
    CREATE TABLE IF NOT EXISTS workspace_chat_bindings (
      device TEXT PRIMARY KEY, owner TEXT NOT NULL, binding TEXT NOT NULL UNIQUE
    ) STRICT;
    CREATE TABLE IF NOT EXISTS resource_grants (
      id TEXT PRIMARY KEY, target TEXT NOT NULL, actor TEXT NOT NULL,
      kind TEXT NOT NULL, resource TEXT NOT NULL, revision INTEGER NOT NULL,
      device TEXT NOT NULL, binding TEXT, refs TEXT NOT NULL, createdAt TEXT NOT NULL, revokedAt TEXT,
      direct INTEGER NOT NULL, resourceId TEXT NOT NULL
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS one_grant ON resource_grants(resourceId,target) WHERE revokedAt IS NULL;
    CREATE INDEX IF NOT EXISTS granted_device ON resource_grants(device,binding);
    CREATE INDEX IF NOT EXISTS granted_target ON resource_grants(target) WHERE revokedAt IS NULL;
  `)

  const read = key => {
    const row = typeof key === 'string' && db.query('SELECT * FROM workspace_resources WHERE id=?').get(key)
    return resourceRow(row) ?? null
  }
  function save(kind, owner, body, key = body.id) {
    const result = db.query(`INSERT INTO workspace_resources(id,kind,owner,body) VALUES(?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET body=excluded.body
      WHERE kind=excluded.kind AND owner=excluded.owner`).run(key,kind,owner,JSON.stringify(body))
    check(result.changes===1,'工作空间资源标识冲突。',409)
    return {id:key,kind,owner,body}
  }
  function link({key=id(),target,actor,kind,resource,revision=1,device='',binding=null,refs=[],
    createdAt=now(),revokedAt=null,direct=false,resourceId=resource}) {
    db.query(`INSERT INTO resource_grants(id,target,actor,kind,resource,revision,device,binding,refs,
        createdAt,revokedAt,direct,resourceId) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(key,target,actor,kind,resource,revision,device,binding,JSON.stringify(refs),createdAt,revokedAt,+direct,resourceId)
    return key
  }
  // The detached workspace lane used by personal sessions can also schedule
  // ticket threads. Authorize it lazily only for an isolation-capable Client.
  function binding(device) {
    const prior=db.query('SELECT binding FROM workspace_chat_bindings WHERE device=?').get(device)
    if (prior) return prior.binding
    const key=id()
    const inserted=db.query(`INSERT INTO workspace_chat_bindings(device,owner,binding)
      SELECT id,owner,? FROM workspace_resources WHERE kind='runtime' AND id=?
      AND json_extract(body,'$.sharedProjects') AND NOT json_extract(body,'$.revoked')`).run(key,device)
    return inserted.changes ? key : null
  }
  function addDevice(owner,target,d) {
    const {git,...runtime}=d
    save('runtime',owner,git ? {...runtime,legacyGit:true} : runtime)
    const grant = {target,actor:owner,device:d.id,binding:d.id,direct:true,createdAt:d.createdAt,revokedAt:d.revoked ? d.revokedAt ?? now() : null}
    if (target) link({...grant,kind:'runtime',resource:d.id})
    for (const [kind,items] of [['localSkill',d.skills],['mcp',d.mcp]]) {
      for (const item of items ?? []) {
        const resourceId=id()
        save(kind,owner,{...item,deviceId:d.id},resourceId)
        if (target) link({...grant,kind,resource:item.id,resourceId})
      }
    }
  }

  function attach(owner,target,kind,body,device) {
    const prior=read(body.id)
    const saved=save(kind,prior?.owner ?? owner,body)
    const revision=body.revision ?? 1
    if (prior) {
      db.query('UPDATE resource_grants SET revision=?,device=? WHERE resourceId=? AND target=? AND direct=1 AND revokedAt IS NULL')
        .run(revision,device ?? '',body.id,target)
    } else {
      link({target,actor:saved.owner,kind,resource:body.id,revision,direct:true,device:device ?? '',
        revokedAt:body.revoked ? now() : null})
    }
    return saved
  }
  return {read, save, link, addDevice, attach, binding}
}

export function workspaceProjections(db) {
  const agents = `SELECT b.body,b.owner,u.name ownerName,u.disabled,c.binding,d.id device,
      json_extract(d.body,'$.harnesses') harnesses, json_extract(d.body,'$.defaultHarnessId') defaultHarnessId,
      json_extract(d.body,'$.sharedProjects') isolated, json_extract(d.body,'$.revoked') revoked
    FROM workspace_resources b JOIN access_users u ON u.id=b.owner
    LEFT JOIN workspace_resources d ON d.id=json_extract(b.body,'$.deviceId') AND (d.owner=b.owner OR json_type(b.body,'$.useReceipts')='array') AND d.kind='runtime'
    LEFT JOIN workspace_chat_bindings c ON c.device=d.id AND c.owner=d.owner
    WHERE b.kind='bot'`
  const devices = `SELECT c.binding,d.body,u.disabled
    FROM workspace_chat_bindings c JOIN workspace_resources d ON d.id=c.device AND d.owner=c.owner AND d.kind='runtime'
    JOIN access_users u ON u.id=d.owner`
  const pinned = db.query("SELECT 1 FROM workspace_resources WHERE id=? AND owner=? AND kind='skill'")
  const agentRow = row => row && { ...resourceRow(row), harnesses:JSON.parse(row.harnesses ?? '[]') }
  const agent=db.query(agents+' AND b.id=?')
  const device=db.query(devices+' WHERE c.binding=?')
  return {
    ownsSkill:(key,owner)=>!!pinned.get(key,owner),
    agent:key=>agentRow(agent.get(key)),
    agents:()=>db.query(agents+' ORDER BY b.rowid').all().map(agentRow),
    device:key=>resourceRow(device.get(key)),
    devices:()=>db.query(devices).all().map(resourceRow),
  }
}
