import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { canInvoke } from './bot-access.js'
import { requireRole } from './data.js'
import { selectHarness } from './harnesses.js'
import { assertMapping } from './repositories.js'
import { runtimeOnline, runtimeSeen } from './storage/runtime.js'
import { workspaceVersion } from './storage/skill.js'
import { composeOptions } from './storage/ticket-compose.js'
import { ticketCatalog } from './ticket-catalog.js'

// These are dispatch previews, not the configuration of a bot or a Client.
// A workspace grant permits invocation but keeps the owner's recipe private.
function targets(db, store, workflows, options, p, actor) {
  const workspace = p === WORKSPACE_SCOPE
  const devices = new Map(), bots = new Map(), skills = new Map()
  const seen = runtimeSeen(db,p)
  const available = new Map(store.all(p,'device').map(device => [device.id,device]))
  for (const bot of store.all(p,'bot')) {
    if (!canInvoke(bot,actor)) continue
    const device = available.get(bot.deviceId)
    if (!device || device.revoked || device.repositoryUnavailable) continue
    let selected
    try {
      selected = selectHarness(device,bot)
      if (!devices.has(device.id)) assertMapping(store,p,device)
    } catch (error) {
      if (error.status === 409) continue
      throw error
    }
    if (!devices.has(device.id)) {
      const {id,name,machine,workspace,harness,supportsMcp,checkoutId,git} = device
      devices.set(id,{id,name,machine,workspace,checkoutId,online:runtimeOnline(seen.get(id)),
        ...(selected.id ? {harnesses:[]} : {harness,supportsMcp}),
        git:git && {repository:git.repository,base:git.base,check:git.check,transport:git.transport}})
    }
    const harnesses = devices.get(device.id).harnesses
    if (harnesses && !harnesses.some(h => h.id === selected.id)) {
      const {id,name,status,supportsMcp} = selected
      harnesses.push({id,name,status,supportsMcp})
    }
    const {id,name,deviceId,revision,workspaceShared} = bot
    const preview = {id,name,deviceId,harnessId:selected.id,revision,workspaceShared,instructions:''}
    bots.set(id,preview)
    if (workspace && actor !== bot.ownerId) continue
    preview.instructions = bot.instructions
    preview.skills = bot.skills?.map(({id,version}) => ({id,version}))
    preview.mcp = bot.mcp?.map(({id,tools}) => ({id,tools}))
    preview.projectSkills = bot.projectSkills?.map(({id,revision}) => ({id,revision}))
    for (const pin of preview.projectSkills ?? []) {
      if (!skills.has(pin.id)) skills.set(pin.id,{id:pin.id,versions:[]})
      const {versions} = skills.get(pin.id)
      if (versions.some(v => v.revision === pin.revision)) continue
      const name = workspace ? workspaceVersion(db,actor,pin)?.name : options.skillName(p,pin)
      if (name) versions.push({revision:pin.revision,name})
    }
  }
  return { bots:[...bots.values()], devices:[...devices.values()], projectSkills:[...skills.values()],
    ...workflows.dispatchChoices(p,bots) }
}

export function ticketComposer(db, { store, access, layout, work, workflows }) {
  const options = composeOptions(db)
  return (req,p) => {
    const user = access.current(req)
    const {permissions,profile} = access.commandScope(user,p)
    requireRole(permissions,'dispatch')
    const members = access.dispatchMembers(p)
    const lead = members.find(m => m.id === profile?.leadId)
    const projects = access.dispatchProjects(user.id)
    const {boardColumns,columnRevision} = layout.snapshot(p)
    const {ticketLabels,ticketFields} = ticketCatalog(store,layout,p)
    const {triageSettings} = work.routingSnapshot({projectId:p,user,permissions:['dispatch']})
    const {mode,revision,inherited,problem,categorizes} = triageSettings
    const dispatch = targets(db,store,workflows,options,p,user.id)
    // Keep an unavailable handoff visible without publishing its private target.
    const choices = {member:members,bot:dispatch.bots,workflow:dispatch.workflows}
    const columns = boardColumns.filter(c=>c.stage==='backlog' && !c.hidden).map(column => {
      const rule = column.handoff
      if (!rule || rule.kind === 'lead' || choices[rule.kind].some(t=>t.id===rule.id)) return column
      return {...column,handoff:{kind:'unavailable'}}
    })
    return {
      view:'compose', projectId:p, user:{id:user.id}, permissions:['dispatch'], members, projects,
      workspaceActions:{dispatch:true}, projectActions:Object.fromEntries(projects.map(({id})=>[id,{dispatch:true}])),
      profiles:{[p === WORKSPACE_SCOPE ? null : p]:{leadId:lead?.id,leadName:lead?.name}},
      goals:p === WORKSPACE_SCOPE ? [] : options.goals(p), workIndex:options.tickets(user.id,p),
      ticketLabels, ticketFields, columnRevision, boardColumns:columns,
      intake:{paused:work.intake(p).paused}, triageSettings:{mode,revision,inherited,problem:!!problem,categorizes},
      ...dispatch,
    }
  }
}
