export const grants = item => item?.grants ?? []
export const findResource = (board,item) => item.fromQueue ? queueAgent(board,item.id) :
  board.library?.items.find(r=>r.resourceId===item.resourceId)
export const deviceFor = (board,item) => item.canEdit && item.kind==="runtime" && board.library.devices.find(d=>d.id===item.id)
const needsDevice = item => ["localSkill","mcp"].includes(item.kind)
export const prerequisite = (board,item) => needsDevice(item) &&
  board.library.items.find(row=>row.kind==="runtime" && row.id===item.deviceId && row.canEdit)
export function targets(board,item) {
  if (!item.canShare || !item.canEdit) return []
  const runtime=prerequisite(board,item)
  return board.projects.filter(p=>board.library.managers.includes(p.id) &&
    (!item.allowedProjects || item.allowedProjects.includes(p.id)) &&
    (!needsDevice(item) || grants(runtime).some(g=>g.projectId===p.id)) &&
    !grants(item).some(g=>g.projectId===p.id))
}

export function memberTargets(board,item) {
  if (!item.canEdit || !item.canShare || item.localOnly || !item.recipients) return []
  const device = prerequisite(board,item)
  return board.library.members.filter(u => u.id!==board.user.id && !u.disabled &&
    !item.recipients.some(r=>r.member===u.id) &&
    (!needsDevice(item) || device?.recipients?.some(r=>r.member===u.id)))
}

// Ticket details use the queue's detached runtime projection. They never
// fetch a project or open the owner's editor just to look up an agent.
export function queueAgent(board,id) {
  if (board.scope!=="workspace" || board.projectId!==null || board.user.guest) return
  const agent=board.bots?.find(b=>b.id===id && b.canInvoke)
  if (!agent) return
  const device=board.devices.find(d=>d.id===agent.deviceId)
  if (!device) return
  const harness=device.harnesses?.find(h=>h.id===(agent.harnessId ?? device.defaultHarnessId))
  return {kind:"bot",id,name:agent.name,description:agent.description,revision:agent.revision,
    ownerId:agent.ownerId,ownerName:agent.ownerName,deviceName:device.name,harness:harness?.name ?? device.harness,
    online:device.online,allowChat:agent.allowChat,workspaceShared:agent.workspaceShared,canInvoke:true,fromQueue:true}
}

// Only catalog entries visible to this user participate in these dialogs.
// A changed permission, source version or destination invalidates an open confirmation.
export function watchEntry(board,item) {
  const row=findResource(board,item)
  if (!row) return null
  if (row.fromQueue || row.canInvoke) return row
  const {online, ...settings}=row
  return [settings,deviceFor(board,row)?.refreshId,
    grants(prerequisite(board,row)), memberTargets(board,row).map(u=>[u.id,u.name]),
    board.library.managers, board.projects.map(p=>[p.id,p.name])]
}
