import { agentModel } from './agent-model.js'
import { invocationPolicy } from './bot-access.js'
import { mcpTools, selectHarness } from './harnesses.js'
import { check, current, distinct, field, id, list, now } from './data.js'

function authorizedResources(device, data) {
  const skills = list(data.skills ?? [], 'Skill', 16).map(s => {
    const registered = device?.skills.find(x => x.id === s?.id && x.version === s?.version)
    check(registered, '所选 Skill 或版本在此执行位置不可用。', 409)
    return { id: registered.id, version: registered.version }
  })
  const mcp = list(data.mcp ?? [], 'MCP', 16).map(m => {
    const registered = device?.mcp.find(x => x.id === m?.id)
    check(registered && JSON.stringify(registered.tools) === JSON.stringify(mcpTools(m.tools)),
      '只能选择本机已核准的整组 MCP 工具。', 409)
    return { id: registered.id, tools: registered.tools }
  })
  return { skills: distinct(skills, 'Skill', x => x.id), mcp: distinct(mcp, 'MCP', x => x.id) }
}

// No remote image fetching. Only a single emoji or a tiny normalized
// WebP thumbnail is copied into the authorized directory.
export function agentAvatar(value) {
  if (!value) return {}
  check(typeof value === 'string' && value.length <= 16384, '头像无效或过大。')
  if (/^\p{Extended_Pictographic}\uFE0F?$/u.test(value)) return {avatar:value}
  const prefix = 'data:image/webp;base64,'
  check(value.startsWith(prefix), '请选择有效的头像。')
  const bytes = Buffer.from(value.slice(prefix.length),'base64')
  check(bytes.length >= 30 && prefix + bytes.toString('base64') === value &&
    bytes.toString('latin1',0,4)==='RIFF' && bytes.readUInt32LE(4)===bytes.length-8 &&
    bytes.toString('latin1',8,12)==='WEBP','头像格式无效。')
  // Chromium may include a colour profile before the VP8 image chunk.
  let offset = 12
  if (bytes.toString('latin1',12,16)==='VP8X') {
    check(bytes.readUInt32LE(16)===10 && (bytes[20] & ~32)===0 &&
      bytes.readUIntLE(24,3)===79 && bytes.readUIntLE(27,3)===79,'头像格式无效。')
    offset = 30
    if (bytes.length >= 38 && bytes.toString('latin1',30,34)==='ICCP') {
      const length = bytes.readUInt32LE(34)
      offset += 8 + length + length%2
    }
  }
  check(bytes.length >= offset+18 && bytes.toString('latin1',offset,offset+4)==='VP8 ' &&
    bytes.readUIntLE(offset+11,3)===0x2a019d &&
    bytes.readUInt16LE(offset+14)===80 && bytes.readUInt16LE(offset+16)===80,'头像格式无效。')
  return {avatar:value}
}

// Starters are public suggestions for authorized chats, never agent instructions.
export function agentStarters(value, draft = false) {
  if (value === undefined) return {}
  const starters = list(value, '开场建议', 3).map(item => {
    check(typeof item?.label === 'string' && typeof item.prompt === 'string' &&
      Object.keys(item).length === 2 && item.label.length <= 80 && item.prompt.length <= 4000, '请检查开场建议的名称和内容。')
    const label = field(item.label, '开场建议名称', 80, draft)
    const prompt = field(item.prompt, '开场建议内容', 4000, draft)
    return draft ? item : {label, prompt}
  })
  return starters.length ? {starters} : {}
}

export function defineBot(access,board,prior,data,device,resolve) {
  check(!['nativeProjectId','nativeProjectKey','nativeBindings'].some(key => key in data),
    '原生项目只能在项目的设备设置中绑定。')
  if (prior) current(prior.revision, data.revision)
  const entry = { id: prior?.id ?? id(), revision: (prior?.revision ?? 0) + 1, updatedAt: now() }
  check(!device?.botOnly,'此运行时只供已授权智能体使用。',403)
  check(!device?.revoked, '该设备已停用。', 409)
  const harnessId = data.harnessId ?? (device && prior?.deviceId === device.id ? prior.harnessId : undefined)
  const description = data.description === undefined ? prior?.description ?? '' : data.description
  check(typeof description === 'string', '请填写智能体简介或留空。')
  const pins = data.projectSkills === undefined ? prior?.projectSkills : data.projectSkills
  const choice = prior && data.modelId === undefined && data.modelProfileId === undefined ? prior : data
  const { modelId, modelProfileId } = choice
  const selected = selectHarness(device, { harnessId, mcp:data.mcp, modelId, modelProfileId }, { configuring:true })
  const model = agentModel(choice,selected,access.models)
  const projectSkills = resolve(pins).map(({id,revision})=>({id,revision}))
  return { ...entry, ...agentAvatar(data.avatar === undefined ? prior?.avatar : data.avatar), deviceId: device?.id ?? null, name: field(data.name, 'Bot 名称'),
    ...invocationPolicy(access, board, prior, data.access),
    ...agentStarters(data.starters === undefined ? prior?.starters : data.starters),
    description: field(description, '智能体简介', 500, true), projectSkills,
    ...(selected.id && { harnessId: selected.id }),
    ...model,
    instructions: field(data.instructions, 'Bot 指引', 4000), ...authorizedResources(device, data) }
}
