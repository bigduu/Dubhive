import { pluginDevice } from './native-projects.js'
import { documentIndex, privateScope } from './storage/knowledge.js'
import { projectPins, readOnlyResources } from './storage/grant.js'
import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { createKnowledge } from './knowledge.js'
import { runtimePresence, runtimeSeen } from './storage/runtime.js'
import { visibleBot } from './bot-access.js'
import { check } from './data.js'

export function createCatalog(db, store, access, projectSkills) {
  const knowledge = createKnowledge(db,store)

  function documents(scope) {
    return {
      knowledge:documentIndex(db,scope),
      knowledgeFolders:store.all(scope,'knowledge-folder'),
    }
  }
  const privateDocuments = user => documents(privateScope(user))
  function workspaceDocuments(user) {
    check(user,'请先登录。',401)
    return {projectId:null,...documents(WORKSPACE_SCOPE),knowledgeActivity:knowledge.activity(WORKSPACE_SCOPE)}
  }
  // Sharing a document grants no project rights. The namespace is derived
  // from the route and only the authenticated author can change a comment.
  function workspaceDocument(user, path, data) {
    check(user,'请先登录。',401)
    check(data.projectId == null && !data.private,'请核对文档所属范围。')
    return knowledge.command({projectId:WORKSPACE_SCOPE,user,permissions:['view','dispatch','manage']},path,data)
  }
  function privateDocument(user, path, data) {
    check(user,'请先登录。',401)
    if (path==='knowledge/publish') return knowledge.publish(privateScope(user),user,data)
    if (path==='knowledge/search') return knowledge.matches(user,data)
    return knowledge.command({projectId:privateScope(user),user,permissions:['view','manage']},path,data)
  }

  function snapshot(project, manage, userId) {
    const dispatch = access.allowed(userId, project, 'dispatch')
    const clientGroups = new Map()
    const seen = runtimeSeen(db,project,clientGroups)
    const imported = projectPins(db,project)
    const readOnly = manage ? readOnlyResources(db,project,userId) : new Set()
    const bots = store.all(project,'bot').filter(bot=>!bot.revoked).map(bot=>visibleBot(bot,manage,userId,dispatch))
    // A private grant is callable only by its owner. Other target members see
    // the identity for work history, never the private recipe or dependencies.
    const hiddenDevices = new Set(), hiddenSkills = new Set()
    for (const bot of bots) {
      if (readOnly.has(bot.id)) bot.canEdit=false
      if (!bot.canInvoke && bot.ownerId!==userId) delete bot.starters
      if (bot.access.mode==='project' || bot.canInvoke || bot.ownerId===userId) continue
      if (bot.shared && store.get(project,'device',bot.deviceId).botOnly) hiddenDevices.add(bot.deviceId)
      if (bot.shared) for (const ref of bot.projectSkills) hiddenSkills.add(ref.id)
      Object.assign(bot,{instructions:'',projectSkills:[],skills:[],mcp:[]})
    }
    return {
      devices: store.all(project, 'device').map(d => {
        const stamp = d.revoked ? null : seen.get(d.id)
        if (readOnly.has(d.id)) d.canEdit=false
        if (!manage) {
          delete d.pairingId
          delete d.repositoryKey
        }
        if (hiddenDevices.has(d.id)) Object.assign(d,{skills:[],mcp:[]})
        return { ...pluginDevice(d,manage), clientGroup:clientGroups.get(d.id), ...runtimePresence(stamp) }
      }),
      bots,
      projectSkills: projectSkills(project).filter(s=>!hiddenSkills.has(s.id)).map(s=>imported.has(s.id) ? {...s,shared:true,botOnly:imported.get(s.id)==='bot'} : readOnly.has(s.id) ? {...s,canEdit:false} : s),
      knowledge: documentIndex(db,project),
      knowledgeFolders: store.all(project, 'knowledge-folder'),
      knowledgeActivity: knowledge.activity(project),
    }
  }

  return { documents, documentActivity:knowledge.activity, documentIndex:scope=>documentIndex(db,scope), snapshot, projectDocument:knowledge.command, privateDocument, privateDocuments, workspaceDocument, workspaceDocuments }
}
