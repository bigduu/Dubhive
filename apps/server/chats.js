import { chatStore } from './storage/chat.js'
import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check, current, id, now } from './data.js'
import { createCollaboration, publishAssistance } from './collaboration.js'
import { chatTurns } from './chat-turns.js'
import { agentDesign } from './agent-design.js'
import { createChatClient } from './chat-client.js'

// Unavailable grants remove directory choices and retire queued turns.
// Direct commands still surface the specific binding error.
function available(resolve) {
  try { return resolve() }
  catch (error) {
    if (![403,404,409].includes(error.status)) throw error
    return null
  }
}

// A chat is never a ticket or an assignment. Only the explicitly confirmed
// fields cross into shared project records, via the normal creation command.
export function createChats(db, store, access, { client, createTicket, collaboration:actions }) {
  const records = chatStore(db)
  const paused = p => !!store.all(p, 'intake')[0]?.paused

  const design = agentDesign(db, store, access.allowed, paused)
  const conversation = chatTurns(db, store, { own, paused, openTickets:records.openTickets })
  const { target, send } = conversation

  function authorized(p, turn) {
    return available(() => turn.design ? design.authorized(p, turn) : conversation.authorized(p, turn)) ?? false
  }

  function own(p, actor, key) {
    const chat = store.get(p, 'chat', key)
    check(chat.actor === actor, '找不到该对话。', 404)
    return chat
  }

  const collaboration = createCollaboration(db,store,actions,target,send)
  const runner = createChatClient(db, store, {
    ticketClient:client, paused,
    authorized:(p, turn) => access.allowed(turn.actor, p, 'dispatch') && authorized(p, turn),
    publish:(p, turn) => publishAssistance(store, p, turn),
  })
  function snapshot({ projectId:p, user, permissions }) {
    // Personal Workspace history is returned only by personalIndex.
    if (!p || p === WORKSPACE_SCOPE || !permissions.includes('dispatch')) return { chats:[], leadBotId:null }
    const mine = listMine(p,user)
    // The personal choice may outlive a project grant or a runtime binding.
    // Do not expose a stale lead id or silently direct drafts to another bot.
    if (mine.leadBotId && !available(() => target(p,user.id,mine.leadBotId))) mine.leadBotId = null
    return mine
  }
  function listMine(p, user, intakePaused = paused(p)) {
    runner.recheck(p, user.id)
    const leadBotId = records.lead(p, user.id)
    const chats = records.mine(p, user.id).map(c => {
      const { id, title, botId, botName, botRevision, pinned, archived, updatedAt, status, revision, progressSeq } = c
      return { id, title, botId, botName, botRevision, pinned, archived, updatedAt, status, revision, progressSeq,
        canSend: status === 'completed' && !archived && !intakePaused && authorized(p, c) }
    })
    return { chats, leadBotId }
  }

  // Use the same per-user query and execution policy as a direct chat.
  // An index entry never carries chat history, recipes, or device grants.
  function personalIndex({user, projects}, projectActions) {
    // Reveal an alias only if both contexts grant this actor permission to chat.
    const aliases = records.aliases(user.id)
    const accessible = new Set()
    const contexts = [{id:WORKSPACE_SCOPE}, ...projects.filter(p => projectActions[p.id].dispatch)]
    return contexts.flatMap(({id:projectId}) => {
      const personal = projectId === WORKSPACE_SCOPE
      const bots = []
      for (const candidate of store.all(projectId,'bot')) {
        const selected = available(() => target(projectId,user.id,candidate.id))
        if (!selected) continue
        const {bot,device,harness} = selected
        if (personal) accessible.add(bot.id)
        const alias=aliases.get(projectId)?.get(bot.id)
        bots.push({id:bot.id,name:bot.name,avatar:bot.avatar,starters:bot.starters,revision:bot.revision,description:bot.description ?? '',
          workspaceBotId:personal ? bot.id : accessible.has(alias) ? alias : undefined,
          device:{name:device.name},harness:{name:harness.name}})
      }
      const intakePaused = paused(projectId)
      const {chats,leadBotId} = listMine(projectId,user,intakePaused)
      if (personal && !chats.length && !bots.length) return []
      return {projectId:personal ? null : projectId,
        chats,bots,leadBotId:bots.some(b=>b.id===leadBotId) ? leadBotId : null,paused:intakePaused}
    })
  }

  function shareTicket(scope, chat, input) {
    const { projectId:p, user:{id:actor} } = scope
    const turn = store.get(p,'chat-turn',input.turnId)
    check(turn.chatId === chat.id && turn.actor === actor, '没有此回复。', 404)
    check(input.confirm === true && turn.status === 'completed', '请先核对并确认要公开的内容。')
    check(!turn.linkedTicketId, '这条回复已创建工单。', 409)
    const { title, description, acceptance, routingRevision } = input
    const ticket = createTicket(scope,
      { title, description, acceptance, routingRevision, operationId:id() })
    store.put(p,'chat-turn',{ ...turn, linkedTicketId:ticket.id })
    store.put(p,'chat',{ ...chat, revision:chat.revision + 1 })
    return { id:ticket.id }
  }

  function command(scope, route, input) {
    const { projectId:p, user:{id:actor} } = scope
    access.authorize(scope, 'dispatch')
    check(input.projectId === undefined || input.projectId === (p === WORKSPACE_SCOPE ? null : p),
      '对话的上下文不一致。', 409)
    if (route.startsWith('collaboration/')) return collaboration.command(scope, route, input)
    const designTurn = /^chats\/design\/([^/]+)\/(read|cancel)$/.exec(route)
    if (p !== WORKSPACE_SCOPE && (designTurn || route === 'chats/design')) access.authorize(scope, 'manage')
    if (designTurn) return design.result(p,actor,designTurn[1],designTurn[2]==='cancel')
    const read = /^chats\/([^/]+)\/read$/.exec(route)
    if (read) {
      const chat = own(p, actor, read[1])
      const turns = records.turns(p, actor, chat.id).map(turn => {
        const { id, message, summary, notice, status, createdAt, sessionMode, progress, linkedTicketId, inspect } = turn
        return { id, message, summary, notice, status, createdAt, sessionMode, progress, ticketId:linkedTicketId, inspect }
      })
      return { turns }
    }
    return store.once(p, actor, route, input, () => {
      if (route === 'chats/design') return design.start(p,actor,input)
      if (route === 'chats/lead') {
        if (input.botId !== null) target(p, actor, input.botId)
        store.put(p,'chat-lead',{ id:actor, botId:input.botId })
        return { id:input.botId }
      }
      if (route === 'chats/send') return send(p, actor, input)
      const chat = own(p, actor, input.chatId)
      if (route === 'chats/update') {
        current(chat.revision, input.revision)
        const keys = ['pinned','archived'].filter(key => Object.hasOwn(input,key))
        check(keys.length && keys.every(key => typeof input[key] === 'boolean'), '请指定置顶或归档状态。')
        for (const key of keys) chat[key] = input[key]
        store.put(p,'chat',{ ...chat, revision:chat.revision + 1, updatedAt:now() })
        return { id:chat.id }
      }
      check(route === 'chats/ticket', '无效的对话操作。', 404)
      return shareTicket(scope, chat, input)
    })
  }
  return {
    command, ...runner,
    board: { personalIndex, snapshot:scope=>({...snapshot(scope),...collaboration.snapshot(scope)}) },
  }
}
