// Templates, copies and proposals carry text only. A private draft may also
// carry an avatar and starters, never execution settings or grants.
export const textOf = item => ({
  name: item?.name ?? "", description: item?.description ?? "", instructions: item?.instructions ?? "",
})
export const duplicate = bot => ({ ...textOf(bot), name: Array.from(bot.name).slice(0, 116).join("").trimEnd() + "（副本）" })

export const hasIdentity = value => !!(value.starters?.length || value.avatar || Object.values(textOf(value)).some(Boolean))

export function agentFormState(board, { bot, source, proposal, projectSkill, deviceSkill, deviceId }) {
  const grants = new Map()
  if (deviceSkill) grants.set(JSON.stringify([deviceId, "skill", deviceSkill.id, deviceSkill.version]), true)
  const available = new Set(board.projectSkills?.filter(s=>!s.botOnly).map(s=>s.id))
  const pins = new Map((bot?.projectSkills ?? [])
    .filter(ref=>available.has(ref.id))
    .map(s => [s.id, s.revision]))
  if (projectSkill && available.has(projectSkill.id)) pins.set(projectSkill.id, projectSkill.revision)
  const text = source ? duplicate(source) : { ...textOf(proposal ?? bot), avatar: bot?.avatar, starters: bot?.starters }
  return { text, modelId:bot?.modelId ?? "", pins, grants }
}

export function sharingScope(board, device, pins) {
  const borrowed = board.workspace && (device?.borrowed || board.projectSkills.some(s=>s.borrowed && pins.has(s.id)))
  return { borrowed:!!borrowed, isolated:!!device?.sharedProjects && !borrowed }
}

export function sharingPayload(workspace, scope, access, share, chat) {
  if (!workspace) return { access }
  if (scope.borrowed) access = {mode:"private",memberIds:[]}
  const allowed = scope.isolated && access.mode !== "private"
  return { access, workspaceShared:allowed && share, allowChat:allowed && chat }
}

// Presence changes can be applied in place. Changes to a binding, its grants
// or the editable version invalidate the form before another submission.
export function editorVersion(board, id) {
  const bot = id && board.bots.find(b => b.id === id)
  return [bot?.revision, bot?.sharingRevision, bot?.canEdit, bot?.shared, board.members,
    board.projectSkills?.map(s => [s.id, s.revision, s.borrowed, s.botOnly]),
    board.devices.map(d => [d.id, d.revoked, d.defaultHarnessId, d.harnesses, d.modelProfiles, d.skills, d.supportsMcp, d.mcp, d.sharedProjects, d.borrowed, d.botOnly])]
}
