import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check, current } from './data.js'
import { requireInvocation } from './bot-access.js'
import { selectHarness } from './harnesses.js'
import { projectAgent } from './project-agent.js'

// A roster is never an execution grant. Resolve a fresh, project-local handle
// for every participant. A shared roster can only contain shared text agents.
export function rosterMember(store,p,actor,ref) {
  const bot = requireInvocation(store.get(p,'bot',ref?.botId),actor)
  current(bot.revision,ref.botRevision)
  if (p===WORKSPACE_SCOPE) check(bot.workspaceShared,'请选择允许工作空间派工的智能体。',409)
  const device = store.get(p,'device',bot.deviceId)
  check(!device.revoked && !device.git,'请选择绑定普通执行设备的智能体。',409)
  selectHarness(device,bot)
  return {botId:bot.id,botRevision:bot.revision,name:bot.name}
}

export function projectRoster(db,store,p,actor,squad) {
  const bind = member => {
    const botId = p===WORKSPACE_SCOPE ? member.botId : projectAgent(db,store,p,member.botId,member.botRevision)
    return {...member,...rosterMember(store,p,actor,{...member,botId})}
  }
  return {...squad,leader:bind(squad.leader),members:squad.members.map(bind)}
}

export function sharedSquads(db,store,p,user) {
  const rows = []
  for (const squad of store.all(WORKSPACE_SCOPE,'squad')) {
    if (squad.archived && p!==WORKSPACE_SCOPE) continue
    try { rows.push(projectRoster(db,store,p,user.id,squad)) }
    catch (e) {
      if (![403,404,409].includes(e.status)) throw e
      if (p===WORKSPACE_SCOPE && squad.creatorId===user.id) rows.push({...squad,unavailable:true})
    }
  }
  return rows
}
