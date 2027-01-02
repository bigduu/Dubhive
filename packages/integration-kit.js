import { createHash } from 'node:crypto'
import { linkTransport, projectLink } from './project-link.js'

// Give each adapter only its operations. The server checks the link's grant on every request.
export function projectReader(env) {
  const send = projectLink(env)
  return {
    list: () => send({action:'list'}),
    get: ticketId => send({action:'get',ticketId}),
  }
}

export function projectIntake(env) {
  const send = projectLink(env)
  return ({eventId,title,description}) => send({action:'create',eventId,title,description})
}

// The adapter verifies the sender first and supplies a stable, tenant-scoped delivery ID.
export function channelTicket(source,id,text) {
  // The full event ID must fit the server's 110-character limit, including ':' and the digest.
  if (typeof source !== 'string' || !/^[a-z][a-z0-9_-]{0,44}$/.test(source) || typeof id !== 'string' || !id.trim())
    throw Error('请指定渠道与事件编号。')
  if (typeof text !== 'string' || !text.trim() || text.includes('\0') || [...text].length > 4000)
    throw Error('需要 1 至 4000 个字符。')
  const eventId = source + ':' + createHash('sha256').update(id).digest('hex')
  const description = text.trim()
  return {eventId,title:[...description.split(/\r?\n/)[0]].slice(0,160).join(''),description}
}

// Only webhook deliveries are retried. Reuse the exact payload for the server's receipt.
export function hookDelivery(env) {
  const {project,post} = linkTransport(env.DUBHIVE_HOOK_URL,env.DUBHIVE_HOOK_TOKEN,{hook:true})
  async function deliver(event) {
    const body = JSON.stringify(event)
    let status
    for (const delay of [0,200,600]) {
      if (delay) await Bun.sleep(delay)
      const response = await post(body).catch(() => null)
      status = response?.status ?? 503
      await response?.body?.cancel().catch(() => {})
      if (status < 500 && status !== 408 && status !== 429) break
    }
    return status
  }
  return {project,deliver}
}
