import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check, current, field, id, now } from './data.js'
import { agentModel } from './agent-model.js'
import { modelProfiles } from './storage/model-profiles.js'
import { selectHarness } from './harnesses.js'
import { runtimeOnline, runtimeSeen } from './storage/runtime.js'
import { threadFor } from './threads.js'
import { chatJobId } from './job-kind.js'

// A first agent has no bot yet. Use a private, disposable ACP turn directly
// on the selected runtime, with no conversation, ticket or tool grants.
export function agentDesign(db, store, allowed, paused) {
  function target(p, actor, runtimeId, harnessId, input) {
    let deviceId = runtimeId, receipt, available
    if (p === WORKSPACE_SCOPE) {
      const {device, receipts} = store.resources.use.bind(actor, {deviceId:runtimeId})
      check(device?.sharedProjects && !device.legacyGit, '请绑定支持隔离目录的普通运行时。', 409)
      deviceId = store.resources.binding(runtimeId)
      receipt = receipts[0]
      if (!receipt) available = id=>modelProfiles(db).available(actor,runtimeId,id)
    } else {
      check(allowed(actor,p,'manage'), '需要项目管理权限。', 403)
    }
    const device = store.get(p,'device',deviceId)
    check(!device.revoked && !device.botOnly && !device.git, '运行时不可用。', 409)
    const harness = selectHarness(device,{harnessId,modelId:input.modelId,modelProfileId:input.modelProfileId})
    const design = {runtimeId,...agentModel(input,harness,available)}
    return {deviceId, receipt, design, harness:harness.name, harnessId:harness.id, bindingVersion:harness.bindingVersion}
  }
  function authorized(p, turn) {
    const selected = target(p,turn.actor,turn.design.runtimeId,turn.harnessId,turn.design)
    return selected.bindingVersion === turn.bindingVersion && selected.receipt === turn.receipt && selected.deviceId === turn.deviceId &&
      selected.harnessId === turn.harnessId && selected.harness === turn.harness
  }
  function start(p, actor, data) {
    check(!paused(p), '当前范围已暂停接单。', 409)
    if (data.actorId) current(actor,data.actorId)
    const runtimeId = field(data.deviceId,'运行时')
    const selected = target(p,actor,runtimeId,data.harnessId,data)
    check(runtimeOnline(runtimeSeen(db,p).get(selected.deviceId)), '执行设备离线，请连接后重试。', 409)
    const goal = field(data.goal,'职责要求',3000)
    const prompt = [
      '为 DubHive 起草一个智能体。仅生成文字，不调用工具、不访问文件、不执行操作。仅输出 JSON 对象，不要 Markdown。',
      '字段 name 是简短名称（最多 120 字），description 是一句简介（最多 500 字），instructions 是具体工作指令（最多 4000 字）。使用用户要求的语言，说明职责、边界、步骤和交付要求。',
      '用户希望创建的角色：' + JSON.stringify(goal),
    ].join('\n')
    const key = id()
    const turn = { id:chatJobId(key), actor, ticketId:key, botId:key, botRevision:1, generation:1, ...selected,
      prompt, skills:[], mcp:[], nativeSessions:true, sessions:true,
      createdAt:now(), status:'queued' }
    turn.thread = threadFor(turn)
    store.put(p,'chat-turn',turn)
    return {id:turn.id}
  }
  function result(p, actor, key, cancel) {
    const turn = store.get(p,'chat-turn',key)
    check(turn.design && turn.actor===actor,'找不到这次辅写。',404)
    if (cancel && ['queued','running'].includes(turn.status)) {
      turn.cancelled = true
      if (!turn.claimId) turn.status = 'failed'
      delete turn.prompt
      store.put(p,'chat-turn',turn)
    }
    check(authorized(p,turn),'授权已变化，请重新选择运行时。',409)
    return {status:turn.cancelled ? 'failed' : turn.status,
      ...(!turn.cancelled && turn.status==='completed' && {summary:turn.summary}), notice:turn.notice}
  }
  return {start, result, authorized}
}
