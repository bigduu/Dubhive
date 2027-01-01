import { check, id, now } from './data.js'
import { createProjectSkills } from './project-skills.js'

// One database = one Workspace. No project foreign key, hidden project, or owner
// lookup via a project. Local capability names are scoped to their runtime.
export function workspaceStore(db, store) {
  const documents = createProjectSkills(db, store)
  const read = key => {
    const row = typeof key === 'string' && db.query('SELECT * FROM workspace_resources WHERE id=?').get(key)
    return row ? {...row,body:JSON.parse(row.body)} : null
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

  // Original IDs stay on the project projections. Existing assignment, native
  // thread, workflow, receipt and device wire IDs are deliberately untouched.
  function attach(owner,target,kind,body,device) {
    const prior=read(body.id)
    const saved=save(kind,prior?.owner ?? owner,body)
    const revision=body.revision ?? 1
    if (prior) {
      db.query('UPDATE resource_grants SET revision=?,device=? WHERE resourceId=? AND direct=1 AND revokedAt IS NULL')
        .run(revision,device ?? '',body.id)
    } else {
      link({target,actor:saved.owner,kind,resource:body.id,revision,direct:true,device:device ?? '',
        revokedAt:body.revoked ? now() : null})
    }
    return saved
  }
  function migrate() {
    if (db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspace_resources'").get()) return
    const legacy = db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='resource_grants'").get()
    const old=legacy ? db.query('SELECT * FROM resource_grants ORDER BY rowid').all() : []
    if (legacy) db.exec('DROP TABLE resource_grants')
    db.exec(`
      CREATE TABLE workspace_resources (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, owner TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))
      ) STRICT;
      CREATE UNIQUE INDEX workspace_capability ON workspace_resources(kind,json_extract(body,'$.deviceId'),json_extract(body,'$.id'))
        WHERE kind IN ('localSkill','mcp');
      CREATE TABLE resource_grants (
        id TEXT PRIMARY KEY, target TEXT NOT NULL, actor TEXT NOT NULL,
        kind TEXT NOT NULL, resource TEXT NOT NULL, revision INTEGER NOT NULL,
        device TEXT NOT NULL, binding TEXT, refs TEXT NOT NULL, createdAt TEXT NOT NULL, revokedAt TEXT,
        direct INTEGER NOT NULL, resourceId TEXT NOT NULL
      ) STRICT;
      CREATE UNIQUE INDEX one_grant ON resource_grants(resourceId,target) WHERE revokedAt IS NULL;
      CREATE INDEX granted_device ON resource_grants(device,binding);
      CREATE INDEX granted_target ON resource_grants(target) WHERE revokedAt IS NULL;
    `)
    const imported = new Set(old.flatMap(g=>JSON.parse(g.refs).map(r=>r.id)))
    for (const {id:p} of db.query('SELECT id FROM access_projects').all()) {
      const owner=db.query(`SELECT g.subjectId FROM access_grants g JOIN access_users u ON u.id=g.subjectId
        WHERE g.projectId=? AND g.role='owner' AND g.subjectType='user' ORDER BY u.disabled,g.rowid LIMIT 1`).get(p)?.subjectId
      for (const d of store.all(p,'device')) {
        if (!d.shared) addDevice(owner,p,d)
      }
      for (const s of documents.snapshot(p)) if (!imported.has(s.id)) attach(owner,p,'skill',s)
      for (const bot of store.all(p,'bot')) {
        if (!bot.shared) attach(bot.ownerId ?? owner,p,'bot',bot,bot.deviceId)
      }
    }
    for (const g of old) {
      const capability = ['mcp','localSkill'].includes(g.kind)
      const resourceId=capability ? db.query(`SELECT id FROM workspace_resources WHERE kind=? AND
        json_extract(body,'$.deviceId')=? AND json_extract(body,'$.id')=?`).get(g.kind,g.device,g.resource)?.id : g.resource
      check(g.revokedAt || read(resourceId),'旧授权缺少对应的资源，已取消迁移。',409)
      link({...g,key:g.id,resourceId:resourceId ?? id(),refs:JSON.parse(g.refs)})
    }
    // Old standalone local grants implied a usable runtime. Make that
    // permission explicit, preserving the existing binding and its sessions.
    for (const g of db.query(`SELECT * FROM resource_grants g WHERE revokedAt IS NULL
      AND kind IN ('mcp','localSkill') AND NOT EXISTS (SELECT 1 FROM resource_grants r
      WHERE r.binding=g.binding AND r.kind='runtime' AND r.revokedAt IS NULL) GROUP BY binding`).all()) {
      link({target:g.target,actor:g.actor,kind:'runtime',resource:g.device,device:g.device,binding:g.binding})
    }
  }
  db.transaction(migrate).immediate()
  return {read, save, link, addDevice, attach}
}
