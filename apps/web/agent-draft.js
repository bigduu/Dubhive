import { button, h, hint, icon, tool } from "./ui.js"
import { enqueue } from "./draft-queue.js"

const date = new Intl.DateTimeFormat("zh-CN",{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"})

export function agentDraft(ctx, bot, source) {
  const {board} = ctx
  const scope = {userId:board.user.id, projectId:board.workspace ? null : board.projectId,
    botId:bot?.id, sourceId:source?.id}
  const key = "agent/" + JSON.stringify(scope)
  const request = (action,data) => ctx.api("/account/agent-drafts",{...scope,action,...data})
  const status = h("span",{className:"studio-autosave",role:"status",
    title:"只保存身份、指令和开场建议。运行环境、工具和共享权限需重新确认。"})
  let draftId, revision = null, dirty, timer, forked = false, writing = false

  function flush(event) {
    clearTimeout(timer)
    if (dirty === undefined) return
    const send = body => request(body ? "save" : "delete",{draftId,revision,body})
    if (event?.type === "pagehide") {
      // With a write in flight the revision is unknown. Preserve the final
      // keystroke as a separate copy instead of racing the earlier request.
      const last = writing && dirty ? request("save",{draftId:crypto.randomUUID(),revision:null,body:dirty}) : send(dirty)
      last.catch(() => {})
      return
    }
    return enqueue(key, async () => {
      if (dirty === undefined) return
      const body = dirty
      dirty = undefined
      writing = true
      try {
        const result = await send(body).catch(error => {
          if (error.status !== 409 || !body) throw error
          // Two tabs edited the same draft. Preserve both, never replace the newer one.
          draftId = crypto.randomUUID()
          revision = null
          forked = true
          return send(body)
        })
        revision = result.revision
        if (dirty === undefined) status.textContent = !body ? "" : forked ? "其他页面有更新，已另存副本" : "私人草稿已保存"
      } catch (error) {
        if (dirty !== undefined) return
        dirty = body
        status.textContent = error.status ? error.message : "草稿未同步，请保留当前内容"
      } finally { writing = false }
    })
  }

  function write(body) {
    draftId ??= crypto.randomUUID()
    dirty = body
    status.textContent = "正在保存…"
    clearTimeout(timer)
    timer = setTimeout(flush, 300)
  }

  function restore(apply) {
    if (draftId) return null
    const list = h("div","studio-copies")
    const box = h("section",{className:"studio-section",hidden:true},
      h("h3","studio-copies-title","私人草稿",hint("仅自己可见 · 恢复后请确认运行环境与权限")),list)
    function run(task) {
      enqueue(key,async () => {
        if (!box.isConnected) return
        try { await task() }
        catch (error) {
          box.hidden = false
          box.replaceChildren(hint(error.status ? error.message : "暂时无法读取私人草稿"))
        }
      })
    }
    function row({id,name,updatedAt,revision:version},index) {
      const resume = button("继续编辑", null, () => run(async () => {
        const fresh = await request("read",{draftId:id})
        if (!box.isConnected || draftId) return
        draftId = id
        revision = fresh.revision
        status.textContent = "已恢复私人草稿"
        box.remove()
        apply(fresh.body)
      }), "light", index ? null : "restore-agent-draft")
      const discard = tool("删除私人草稿", "trash", () => {
        const confirm = button("确认删除",null,() => run(async () => {
          await request("delete",{draftId:id, revision:version})
          line.remove()
          if (!list.children.length) box.remove()
        }),"light")
        const cancel = button("取消",null,()=>actions.replaceChildren(resume,discard),"quiet")
        actions.replaceChildren(confirm,cancel)
        cancel.focus()
      },index ? null : "discard-agent-draft")
      const actions = h("div","row",resume,discard)
      const line = h("div","studio-draft",icon("history"),
        h("span","grow truncate",h("strong","",name.trim() || "未命名智能体"),hint(date.format(new Date(updatedAt)))),actions)
      return line
    }
    run(async () => {
      const {drafts} = await request("list")
      if (!drafts.length || !box.isConnected || draftId) return
      list.append(...drafts.map(row))
      box.hidden = false
    })
    return box
  }

  function start() { window.addEventListener("pagehide",flush) }
  function stop() {
    window.removeEventListener("pagehide",flush)
    flush()
  }
  function clear() {
    if (!draftId) return
    clearTimeout(timer)
    dirty = undefined
    return enqueue(key,async () => {
      dirty = undefined
      if (revision) try { await request("delete",{draftId,revision}) }
      catch { ctx.toast("智能体已保存，私人草稿有变化或暂时无法清理。") }
    })
  }
  return {status,write,restore,start,stop,clear}
}
