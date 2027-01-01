import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check, current, field, now } from './data.js'
import { publishAssistance } from './collaboration.js'
import { bindSession } from './threads.js'
import { progressSnapshot } from './progress.js'

const privateId = key => typeof key === 'string' && key.startsWith('chat-')
const ok = { ok:true }
const live = turn => ['queued','running'].includes(turn.status)

// The Client sees an ordinary private ACP thread. It cannot claim a chat
// while a ticket or Triage owns the device, or a ticket while chatting.
export function createChatClient(db, store, work, access, { authorized, paused }) {
  db.exec(`CREATE INDEX IF NOT EXISTS chat_queue ON entities(project,json_extract(body,'$.deviceId'))
    WHERE kind='chat-turn' AND json_extract(body,'$.status') IN ('queued','running')`)
  const active = db.query(`SELECT project, body FROM entities WHERE kind='chat-turn'
    AND json_extract(body,'$.status') IN ('queued','running')
    AND (?1 IS NULL OR project=?1) AND (?2 IS NULL OR json_extract(body,'$.actor')=?2)`)
  const queue = db.query(`SELECT body FROM entities WHERE kind='chat-turn'
    AND json_extract(body,'$.status') IN ('queued','running')
    AND project=? AND json_extract(body,'$.deviceId')=? ORDER BY json_extract(body,'$.status') DESC, rowid`)
  const busy = db.query(`SELECT 1 FROM entities WHERE project=? AND json_extract(body,'$.deviceId')=? AND
    ((kind='assignment' AND json_extract(body,'$.status') IN ('running','unknown')) OR
      (kind='routing' AND json_extract(body,'$.status')='running')) LIMIT 1`)

  function save(p, turn, status, notice) {
    if (status) turn.status = status
    if (notice) turn.notice = notice
    if (!live(turn)) {
      delete turn.prompt
      if (turn.progress) delete turn.progress.preview
    }
    store.put(p, 'chat-turn', turn)
    if (turn.assist) {
      if (!live(turn)) publishAssistance(store,p,turn)
      return ok
    }
    const chat = store.get(p, 'chat', turn.chatId)
    current(chat.lastId, turn.id)
    store.put(p, 'chat', { ...chat, revision:chat.revision + (status ? 1 : 0),
      status:turn.status, progressSeq:turn.progress?.seq ?? 0, updatedAt:now() })
    return ok
  }
  function refresh(p, turn) {
    if (!live(turn) || turn.cancelled) return
    if (!access.allowed(turn.actor, p, 'dispatch') || !authorized(p, turn)) {
      turn.cancelled = true
      save(p, turn, turn.claimId ? 'running' : 'failed', '调用权限或智能体绑定已变化，已停止交接。')
    } else if (!turn.claimId && Date.now() - Date.parse(turn.createdAt) >= 3600000) {
      save(p, turn, 'failed', '等待设备超过一小时，请新建对话。')
    }
  }
  function recheck(project = null, actor = null) {
    for (const row of active.all(project, actor)) refresh(row.project, JSON.parse(row.body))
  }

  function poll(auth, b) {
    const { project:p, device } = auth
    const ordinary = () => p === WORKSPACE_SCOPE ? {job:null} : work.client('poll',auth,b)
    if (b.executing && !privateId(b.executing.id)) return ordinary()
    const ready = b.sessions === true && b.nativeSessions === true
    let first
    for (const row of queue.all(p,device.id)) {
      const t = JSON.parse(row.body)
      refresh(p, t)
      if (live(t)) { first = t; break }
    }
    if (!first?.claimId) {
      const normal = ordinary()
      if (normal.job || !first || !ready || paused(p) || busy.get(p,device.id)) return normal
    }
    const t = first
    if (!ready || (t.harnessId && !b.harnesses && t.harnessId !== device.defaultHarnessId)) return { job:null }
    const job = { id:t.id, projectId:p, generation:t.generation, started:!!t.claimId }
    return { job:t.cancelled ? { ...job, revoked:true, stopRequested:true, prompt:'', skills:[], mcp:[] } :
      { ...job, thread:t.thread, nativeSessions:true, retainSession:!t.assist, harnessId:t.harnessId,
        prompt:t.prompt, skills:t.skills, mcp:t.mcp } }
  }

  function client(operation, auth, b, event) {
    const { project:p, device } = auth
    if (operation === 'poll') return poll(auth, b)
    if (!privateId(b.id)) {
      if (operation === 'start') check(!queue.all(p,device.id).some(row => JSON.parse(row.body).claimId),
        '此设备正在处理其他请求。',409)
      return work.client(operation, auth, b)
    }
    // Neither message text nor tool events are broadcast to the project feed.
    const t = store.get(p,'chat-turn',b.id)
    if (!t.assist) delete event.project
    check(t.deviceId === device.id, '没有此对话请求。',404)
    current(t.generation,b.generation)
    const claimId = field(b.claimId, '领取编号',160)
    current(claimId,b.claimId)
    if (t.claimId) current(t.claimId,claimId)
    refresh(p,t)
    if (operation === 'start') {
      check(live(t) && !t.cancelled && b.sessions === true && b.nativeSessions === true,'对话已停止或客户端不支持原生会话。',409)
      if (b.harnessId != null) current(t.harnessId,b.harnessId)
      else check(!t.harnessId || device.defaultHarnessId === t.harnessId,'执行端不一致。',409)
      if (t.claimId) return ok
      current(poll(auth, { sessions:true, nativeSessions:true, harnesses:!!b.harnessId }).job?.id,t.id)
      t.claimId = claimId
      return save(p,t,'running')
    }
    if (operation === 'progress') {
      check(t.status === 'running' && !t.cancelled && t.sessionId && b.sessionId === t.sessionId,'对话会话不匹配。',409)
      t.progress = progressSnapshot(t.progress,b)
      return save(p,t)
    }
    check(operation === 'report','操作不存在。',404)
    if (b.status === 'not_started' && !t.sessionId) {
      if (t.status === 'failed') return ok
      check(live(t),'本次请求已结束。',409)
      t.claimId = claimId
      return save(p,t,'failed',field(b.notice,'未启动原因',2000))
    }
    check(t.claimId,'尚未领取请求。',409)
    if (t.status === 'completed' && b.status === 'completed') {
      current(t.sessionId,b.sessionId)
      current(t.summary,field(b.summary,'回复',262144))
      return ok
    }
    if (['unknown','failed'].includes(t.status) && ['unknown','stopped','completed'].includes(b.status)) return ok
    check(t.status === 'running','对话请求已结束。',409)
    if (t.cancelled || b.status === 'stopped') {
      check(b.status !== 'running','本次调用已停止。',409)
      return save(p,t,'failed','本次对话已停止。')
    }
    if (b.status === 'unknown') return save(p,t,'unknown',field(b.notice,'执行状态',2000))
    current(b.sessionId,field(b.sessionId,'会话编号',160))
    if (b.status === 'running') {
      bindSession(store,p,t,b,'chat-turn')
      return ok
    }
    check(b.status === 'completed','对话状态无效。')
    current(t.sessionId,b.sessionId)
    t.summary = field(b.summary,'回复',262144)
    return save(p,t,'completed')
  }
  return { client, recheck }
}
