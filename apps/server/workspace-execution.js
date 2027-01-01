import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { canInvoke, visibleBot } from './bot-access.js'
import { check } from './data.js'
import { runtimeSeen } from './runtime-pool.js'
import { workspaceStore } from './workspace-store.js'

// Workspace recipes and runtimes stay in the library. Both the scheduler
// and the Client see the same detached handle, never the pairing identity,
// project checkout or a copy of a recipe that might outlive its permission.
export function workspaceExecution(db, records) {
  const resources = workspaceStore(db)
  const agents = `SELECT b.body,b.owner,u.name ownerName,u.disabled,c.binding,d.id device,
      json_extract(d.body,'$.sharedProjects') isolated, json_extract(d.body,'$.revoked') revoked
    FROM workspace_resources b JOIN access_users u ON u.id=b.owner
    LEFT JOIN workspace_resources d ON d.id=json_extract(b.body,'$.deviceId') AND (d.owner=b.owner OR json_type(b.body,'$.useReceipts')='array') AND d.kind='runtime'
    LEFT JOIN workspace_chat_bindings c ON c.device=d.id AND c.owner=d.owner
    WHERE b.kind='bot'`
  const devices = `SELECT c.binding,d.body,u.disabled
    FROM workspace_chat_bindings c JOIN workspace_resources d ON d.id=c.device AND d.owner=c.owner AND d.kind='runtime'
    JOIN access_users u ON u.id=d.owner`
  const pinned = db.query("SELECT 1 FROM workspace_resources WHERE id=? AND owner=? AND kind='skill'")
  function agent(row) {
    const bot = JSON.parse(row.body)
    const shared = bot.workspaceShared === true
    const authorized=resources.use.active(bot,row.owner)
    const {useReceipts,...config}=bot
    const binding = row.binding ?? (row.isolated ? resources.binding(row.device) : null)
    return {...config, ownerId:row.owner, ownerName:row.ownerName, deviceId:binding, workspaceShared:shared,
      access:shared || bot.allowChat ? bot.access : {mode:'private', memberIds:[]},
      missingBinding:!!(bot.missingBinding || row.disabled || !binding || !row.isolated ||
        row.revoked || !authorized || (!useReceipts && bot.projectSkills?.some(pin=>!pinned.get(pin.id,row.owner))))}
  }
  function runtime(row) {
    const d = JSON.parse(row.body)
    return {id:row.binding, name:d.name, workspace:'独立工作目录', shared:true,
      revoked:!!(row.disabled || d.revoked || !d.sharedProjects), harness:d.harness,
      defaultHarnessId:d.defaultHarnessId, harnesses:d.harnesses, supportsMcp:d.supportsMcp,
      skills:[], mcp:[]}
  }
  // Keep individual lookups indexed; every Client heartbeat resolves one handle.
  const projections = new Map([
    ['bot',{get:db.query(agents+' AND b.id=?'),all:db.query(agents+' ORDER BY b.rowid'),project:agent}],
    ['device',{get:db.query(devices+' WHERE c.binding=?'),all:db.query(devices),project:runtime}],
  ])
  const store = {
    ...records, resources,
    get(p,kind,key) {
      if (p !== WORKSPACE_SCOPE || !projections.has(kind)) return records.get(p,kind,key)
      const {get,project} = projections.get(kind)
      const row = typeof key === 'string' && get.get(key)
      check(row,'找不到工作空间资源。',404)
      return project(row)
    },
    all(p,kind) {
      if (p !== WORKSPACE_SCOPE || !projections.has(kind)) return records.all(p,kind)
      const {all,project} = projections.get(kind)
      return all.all().map(project)
    },
    put(p,kind,row) {
      check(p !== WORKSPACE_SCOPE || !projections.has(kind),'请在工作空间资源库管理此资源。',403)
      return records.put(p,kind,row)
    },
  }

  function snapshot(user) {
    const bots = [], devices = new Map(), projectSkills = new Map()
    const seen = runtimeSeen(db,WORKSPACE_SCOPE)
    for (const bot of store.all(WORKSPACE_SCOPE,'bot')) {
      if (!canInvoke(bot,user.id)) continue
      const own = user.id === bot.ownerId
      const item = visibleBot(bot,own,user.id,true)
      item.canEdit = false
      if (!own) {
        Object.assign(item,{instructions:'',skills:[],mcp:[],projectSkills:[]})
        delete item.starters
        delete item.modelId
        delete item.sharingRevision
        delete item.chatRevision
      } else for (const pin of bot.projectSkills ?? []) {
        const {body:doc,owner}=resources.read(pin.id)
        const versions=owner===bot.ownerId ? doc.versions : doc.versions.filter(v=>v.revision===pin.revision)
        const {name,revision}=versions.at(-1)
        projectSkills.set(doc.id,{id:doc.id,name,revision,
          versions:versions.map(({name,revision})=>({name,revision}))})
      }
      bots.push(item)
      if (devices.has(bot.deviceId)) continue
      const device = store.get(WORKSPACE_SCOPE,'device',bot.deviceId)
      const stamp = seen.get(device.id)
      devices.set(device.id,{...device,canEdit:false,online:!!stamp && stamp>Date.now()-20000,
        lastSeenAt:stamp ? new Date(stamp).toISOString() : null})
    }
    return {bots,devices:[...devices.values()],projectSkills:[...projectSkills.values()],
      knowledgeFolders:store.all(WORKSPACE_SCOPE,'knowledge-folder'),knowledgeActivity:{}}
  }
  return {store,snapshot}
}
