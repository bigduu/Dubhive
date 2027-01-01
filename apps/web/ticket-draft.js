import { button, h, hint, tool } from "./ui.js"

// Serialize writes and subsequent opens of the same editor, including Escape
// followed immediately by New. Nothing is kept in browser storage.
const pending = new Map()
function enqueue(key, task) {
  const done = (pending.get(key) ?? Promise.resolve()).then(task)
  pending.set(key,done)
  done.finally(() => { if (pending.get(key) === done) pending.delete(key) })
}

export function ticketDraft(ctx, text, defaults, children) {
  const fields = Object.fromEntries(Object.entries(text).map(([key,el]) => [key, el.lastChild]))
  if (children) fields.children = children.input
  const prompt = h("div", {className:"entry-draft","aria-live":"polite"})
  const active = new Set()
  const nonempty = values => Object.values(values).some(value => value.trim())
  const values = () => Object.fromEntries(Object.entries(fields).map(([key,el]) => [key,el.value]))
  let slot, timer, writingWhileLoading = false

  function request(s, action, body, apply) {
    enqueue(s.key, async () => {
      if (s.failed) return
      try {
        const result = await ctx.api("/account/ticket-drafts", {...s.scope, action, revision:s.revision, text:body})
        s.revision = result.revision
        apply?.(result)
      } catch (error) {
        s.failed = true
        if (slot === s && prompt.isConnected)
          prompt.replaceChildren(hint(error.status === 409 ? error.message : "无法同步草稿，请保留需要的文字。"))
      }
    })
  }

  function flush(event) {
    clearTimeout(timer)
    const s = slot
    if (!s?.dirty) return
    const body = s.dirty
    s.dirty = null
    const save = nonempty(body)
    if (event?.type === "pagehide") {
      // A document may be discarded before a pending read or promise chain
      // resumes. Send the final edit synchronously with the last known revision.
      ctx.api("/account/ticket-drafts", {...s.scope, action:save ? "save" : "delete",
        revision:s.revision ?? null, text:save ? body : undefined}).catch(() => {})
      return
    }
    request(s, save ? "save" : "delete", save ? body : undefined, () => {
      if (slot === s && !s.dirty) prompt.replaceChildren(...(save ? [hint("文字草稿已保存 · 仅自己可见")] : []))
    })
  }
  function capture() {
    if (!slot) { writingWhileLoading = true; return }
    if (slot.failed) return
    slot.dirty = values()
    active.add(slot)
    clearTimeout(timer)
    prompt.replaceChildren()
    timer = setTimeout(flush, 300)
  }
  for (const el of Object.values(fields)) el.addEventListener("input", capture)
  function bind(board) {
    flush()
    slot = null
    prompt.replaceChildren()
    if (!board) return
    const scope = {userId:board.user.id, projectId:board.projectId,
      parentId:defaults.parentId || null, batch:!!defaults.batch}
    const s = slot = {scope, key:JSON.stringify(scope)}
    request(s, "read", undefined, result => {
      if (slot !== s || !result.text || s.dirty || nonempty(values())) return
      const restore = button("恢复文字草稿", "history", () => {
        // Recheck access and the current revision at the moment of recovery.
        request(s, "read", undefined, fresh => {
          if (slot !== s || !prompt.isConnected || nonempty(values())) return
          prompt.replaceChildren()
          if (!fresh.text) return
          for (const [key,el] of Object.entries(fields)) el.value = fresh.text[key] ?? ""
          if (children && children.input.value) children.field.open = true
          for (const el of Object.values(fields)) el.dispatchEvent(new Event("input",{bubbles:true}))
          const first = fields.description ?? fields.children
          first.focus()
        })
      }, "quiet")
      const discard = tool("删除文字草稿", "trash", () => {
        prompt.replaceChildren()
        request(s, "delete")
      })
      prompt.replaceChildren(restore, discard)
    })
    if (writingWhileLoading) capture()
    writingWhileLoading = false
  }

  // Keep the last keystroke on immediate reload and on dismissal. Only clear
  // revisions written by this composition after the server accepted the ticket.
  const stop = () => {
    flush()
    window.removeEventListener("pagehide",flush)
  }
  window.addEventListener("pagehide",flush)
  document.querySelector("#modal").addEventListener("close",stop,{once:true})
  function clear() {
    stop()
    for (const s of active) request(s, "delete")
  }
  return {prompt, bind, clear}
}
