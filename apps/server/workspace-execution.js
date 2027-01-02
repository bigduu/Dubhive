import { modelProfiles } from './storage/model-profiles.js'
import { workspaceUse } from './workspace-use.js'
import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { canInvoke, visibleBot } from './bot-access.js'
import { check } from './data.js'
import { runtimePresence, runtimeSeen } from './storage/runtime.js'
import { workspaceStore, workspaceProjections } from './storage/workspace.js'

// Workspace recipes and runtimes stay in the library. Both the scheduler
// and the Client see the same detached handle, never the pairing identity,
// project checkout or a copy of a recipe that might outlive its permission.
export function workspaceExecution(db, records) {
  const resources = workspaceStore(db)
  resources.use = workspaceUse(db,resources)
  const source = workspaceProjections(db)
  function agent(row) {
    const bot = row.body
    const plugin = row.harnesses.find(h => h.id === (bot.harnessId ?? row.defaultHarnessId))
    const profileMissing = bot.modelProfileId
      ? !plugin || !modelProfiles(db).available(row.owner,row.device,plugin.id).some(profile=>profile.id===bot.modelProfileId)
      : plugin?.profileRequired
    const unavailable = profileMissing || (bot.harnessId && (!plugin || plugin.status !== 'ready')) || plugin?.capabilities?.nativeProject === 'required' ||
      (bot.modelId && plugin?.capabilities?.model === false) || (bot.mcp?.length && plugin?.supportsMcp === false)
    const shared = bot.workspaceShared === true
    const authorized=resources.use.active(bot,row.owner)
    const {useReceipts,...config}=bot
    const binding = row.binding ?? (row.isolated ? resources.binding(row.device) : null)
    return {...config, ownerId:row.owner, ownerName:row.ownerName, deviceId:binding, workspaceShared:shared,
      access:shared || bot.allowChat ? bot.access : {mode:'private', memberIds:[]},
      missingBinding:!!(unavailable || bot.missingBinding || row.disabled || !binding || !row.isolated ||
        row.revoked || !authorized || (!useReceipts && bot.projectSkills?.some(pin=>!source.ownsSkill(pin.id,row.owner))))}
  }
  function runtime(row) {
    const d = row.body
    return {id:row.binding, name:d.name, workspace:'独立工作目录', shared:true,
      revoked:!!(row.disabled || d.revoked || !d.sharedProjects), harness:d.harness,
      defaultHarnessId:d.defaultHarnessId, harnesses:d.harnesses, supportsMcp:d.supportsMcp,
      skills:[], mcp:[]}
  }
  // Keep individual lookups indexed; every Client heartbeat resolves one handle.
  const projections = new Map([
    ['bot',{get:source.agent,all:source.agents,project:agent}],
    ['device',{get:source.device,all:source.devices,project:runtime}],
  ])
  const store = {
    ...records, resources,
    get(p,kind,key) {
      if (p !== WORKSPACE_SCOPE || !projections.has(kind)) return records.get(p,kind,key)
      const {get,project} = projections.get(kind)
      const row = typeof key === 'string' && get(key)
      check(row,'找不到工作空间资源。',404)
      return project(row)
    },
    all(p,kind) {
      if (p !== WORKSPACE_SCOPE || !projections.has(kind)) return records.all(p,kind)
      const {all,project} = projections.get(kind)
      return all().map(project)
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
      devices.set(device.id,{...device,canEdit:false,...runtimePresence(seen.get(device.id))})
    }
    return {bots,devices:[...devices.values()],projectSkills:[...projectSkills.values()],
      knowledgeFolders:store.all(WORKSPACE_SCOPE,'knowledge-folder'),knowledgeActivity:{}}
  }
  return {store,snapshot}
}
