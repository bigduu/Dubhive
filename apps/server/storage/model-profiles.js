import { check } from '../data.js'
import { supportsProfile } from '../../../packages/agent-plugins/login.js'
import { setupStore } from './plugin-setup.js'
import { pluginStorage } from './plugins.js'

const stores = new WeakMap()
export function modelProfiles(db) {
  if (stores.has(db)) return stores.get(db)
  const clients = setupStore(db)
  pluginStorage(db)
  // One Workspace per database. Only the recipient can open its envelope.
  // Retain retired IDs so a stale account/session can never name a new model.
  db.exec(`CREATE TABLE IF NOT EXISTS workspace_models (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, metadata TEXT
  ) STRICT;
  CREATE TABLE IF NOT EXISTS model_recipients (
    profile TEXT REFERENCES workspace_models(id) ON DELETE CASCADE,
    device TEXT REFERENCES agent_setup(device) ON DELETE CASCADE,
    modelKey TEXT NOT NULL, sealed TEXT NOT NULL, PRIMARY KEY(profile,device)
  ) STRICT`)
  db.exec('CREATE INDEX IF NOT EXISTS model_recipient_device ON model_recipients(device,profile)')
  const grants = db.query(`SELECT r.profile,r.modelKey,r.device FROM workspace_models m
    JOIN model_recipients r ON r.profile=m.id WHERE m.owner=? AND m.metadata IS NOT NULL`)
  function list(owner) {
    const rows = db.query('SELECT metadata FROM workspace_models WHERE owner=? AND metadata IS NOT NULL').all(owner)
    const entries = new Map(rows.map(({metadata})=>{
      const item = JSON.parse(metadata)
      return [item.id,{...item,devices:[],bindings:[]}]
    }))
    const devices = new Map(clients.owned(owner).map(row=>[row.device.id,row.programs]))
    for (const grant of grants.all(owner)) {
      const profile = entries.get(grant.profile)
      const programs = devices.get(grant.device)
      if (programs?.modelKey!==grant.modelKey) continue
      profile.devices.push(grant.device)
      for (const {id,pluginId} of programs.bindings ?? []) {
        if (profile.id===id && supportsProfile(profile,pluginId))
          profile.bindings.push({deviceId:grant.device,pluginId})
      }
    }
    return [...entries.values()]
  }
  // Start with this device's indexed grants. Normal jobs never read secrets
  // or enumerate the model catalog. The Client must still advertise the binding.
  const usable = db.query(`SELECT m.metadata FROM model_recipients r
    JOIN workspace_models m ON m.id=r.profile AND m.owner=?1
    JOIN agent_programs a ON a.device=r.device AND json_extract(a.capabilities,'$.modelKey')=r.modelKey
    JOIN workspace_resources d ON d.id=r.device AND d.kind='runtime' AND d.owner=m.owner
    JOIN access_users u ON u.id=m.owner AND u.admin AND NOT u.guest AND NOT u.disabled
    LEFT JOIN agent_plugins p ON p.id=?3
    WHERE r.device=?2 AND NOT json_extract(d.body,'$.revoked') AND m.metadata IS NOT NULL
      AND ((p.id IS NULL AND ?3='bamboo') OR (json_extract(p.body,'$.builtin') AND json_extract(p.body,'$.enabled')
        AND json_extract(p.body,'$.config.allowModel')))
      AND EXISTS (SELECT 1 FROM json_each(a.capabilities,'$.bindings') b
        WHERE json_extract(b.value,'$.pluginId')=?3 AND json_extract(b.value,'$.id')=m.id)`)
  function available(owner,device,pluginId) {
    if (!owner || !device || !pluginId) return []
    return usable.all(owner,device,pluginId).map(r=>JSON.parse(r.metadata))
      .filter(item=>supportsProfile(item,pluginId)).map(({id,name,model})=>({id,name,model}))
  }
  const api = {
    list,available,
    create(owner,profile,recipients) {
      check(db.query('SELECT count(*) n FROM workspace_models WHERE owner=? AND metadata IS NOT NULL').get(owner).n<64,'模型配置数量已达上限。')
      check(db.query('INSERT OR IGNORE INTO workspace_models VALUES (?,?,?)').run(profile.id,owner,JSON.stringify(profile)).changes,'配置已提交，请刷新。',409)
      for (const {deviceId,modelKey,sealed} of recipients)
        db.query('INSERT INTO model_recipients VALUES (?,?,?,?)').run(profile.id,deviceId,modelKey,sealed)
    },
    remove(owner,id,device=null) {
      check(!db.query(`SELECT 1 FROM workspace_resources WHERE owner=? AND kind='bot'
        AND json_extract(body,'$.modelProfileId')=? AND NOT coalesce(json_extract(body,'$.revoked'),0)
        AND (? IS NULL OR json_extract(body,'$.deviceId')=?)`).get(owner,id,device,device),
        '仍有智能体在使用此配置，请先更换绑定。',409)
      if (device) {
        check(db.query(`DELETE FROM model_recipients WHERE device=? AND profile=? AND EXISTS
          (SELECT 1 FROM workspace_models WHERE id=? AND owner=?)`).run(device,id,id,owner).changes,'找不到这项授权。',404)
        return
      }
      check(db.query('UPDATE workspace_models SET metadata=NULL WHERE owner=? AND id=? AND metadata IS NOT NULL').run(owner,id).changes,'找不到此配置。',404)
      db.query('DELETE FROM model_recipients WHERE profile=?').run(id)
    },
    envelope(row,id,pluginId) {
      if (!row?.managed || !row.programs?.modelKey || !row.programs.installed.includes(pluginId)) return
      const result = db.query(`SELECT m.metadata,r.sealed FROM workspace_models m JOIN model_recipients r ON r.profile=m.id
        WHERE m.owner=? AND m.id=? AND r.device=? AND r.modelKey=? AND m.metadata IS NOT NULL`)
        .get(row.owner,id,row.device.id,row.programs.modelKey)
      if (!result) return
      const modelProfile = JSON.parse(result.metadata)
      if (supportsProfile(modelProfile,pluginId)) return {modelProfile,sealed:result.sealed}
    },
    retired(row) {
      if (!row?.programs?.bindings?.length || !row.programs.modelKey) return []
      const granted = db.query('SELECT profile FROM model_recipients WHERE device=?')
        .all(row.device.id).map(r=>r.profile)
      return row.programs.bindings.map(r=>r.id).filter(id=>!granted.includes(id))
    },
  }
  stores.set(db,api)
  return api
}
