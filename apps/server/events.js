import { check } from './data.js'

// Subscribers are bound to the original authenticated HTTP request, never to
// a supplied actor id. No replay buffer: reconnect starts at the live snapshot.
export function projectEvents(access, work) {
  const groups = new Map()
  const encoder = new TextEncoder()
  const frame = (event, value) => encoder.encode('event: ' + event + '\ndata: ' + JSON.stringify(value) + '\n\n')

  function authorize(req, project) {
    const user = access.current(req)
    check(user, '请先登录。', 401)
    check(access.allowed(user.id, project, 'view'), '未找到项目。', 404)
    return user
  }

  function subscribe(req, project) {
    const user = authorize(req, project)
    const listeners = groups.get(project) ?? new Set()
    groups.set(project, listeners)
    let timer, controller
    function dispose() {
      if (!listeners.delete(send)) return
      if (!listeners.size) groups.delete(project)
      clearInterval(timer)
      req.signal.removeEventListener('abort', dispose)
      try { controller.close() } catch { /* reader already closed */ }
    }
    function send(message, progress = false) {
      try {
        const viewer = authorize(req, project)
        // Guests can see the final delivery but not live tool traces or ACP previews.
        if (progress && viewer.guest) return
        if (controller.desiredSize <= 0) return dispose()
        controller.enqueue(message)
      } catch {
        try { controller.enqueue(frame('revoked', {})) } catch { /* disconnected */ }
        dispose()
      }
    }
    const stream = new ReadableStream({
      start(target) {
        controller = target
        listeners.add(send)
        req.signal.addEventListener('abort', dispose, { once: true })
        timer = setInterval(() => send(encoder.encode(': heartbeat\n\n')), 12000)
        send(frame('progress', user.guest ? [] : work.progress(project)))
      },
      cancel: dispose,
    }, { highWaterMark: 8 })
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } })
  }

  function notify(project, action) {
    const clients = groups.get(project)
    if (!clients?.size) return
    // Called only after commit. Stream trouble must never change the response
    // for an already committed claim, update, or final report.
    const data = action === 'progress' ? frame('progress', work.progress(project)) : frame('change', {})
    for (const send of clients) send(data, action === 'progress')
  }
  function recheck() {
    for (const clients of groups.values()) for (const send of clients) send(frame('change', {}))
  }
  return { subscribe, notify, recheck }
}
