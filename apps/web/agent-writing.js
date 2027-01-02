import { button, h, hint } from "./ui.js"
import { proposal } from "./agent-builder.js"
import { contextRoot } from "./workspace-context.js"
import { nativeProblem } from "./plugin-config.js"
import { harnessFor } from "./harnesses.js"

export function agentWriting(ctx, runtime, fields, model) {
  const path = contextRoot(ctx.workspace ? null : ctx.board.projectId) + "/chats/design"
  const goal = h("textarea",{id:"agent-ai-goal",rows:3,maxLength:3000,"aria-label":"希望智能体做什么",
    placeholder:"告诉 AI 想创建什么角色，例如复核每次发版的测试覆盖，列出阻塞项。"})
  const status = h("span",{"aria-live":"polite",className:"hint"})
  const destination = hint("")
  const preview = h("div","author-preview")
  const generate = button("生成草稿","skill",start,"primary","generate-agent-ai")
  const stop = button("停止生成",null,cancel,"quiet")
  const panel = h("section",{className:"studio-card author-panel",hidden:true},goal,
    h("div","row",destination,h("span","grow"),stop,generate),status,preview)
  const ask = button("让 AI 帮我写","skill",()=>{
    panel.hidden = !panel.hidden
    ask.setAttribute("aria-expanded",String(!panel.hidden))
    if (!panel.hidden) goal.focus()
  },"light","ask-agent-ai")
  ask.setAttribute("aria-expanded","false")
  let devices = ctx.board.devices, target, current
  const request = (id,action) => ctx.api(path+"/"+encodeURIComponent(id)+"/"+action,{})
  function cancel() {
    if (current?.id) request(current.id,"cancel").catch(()=>{})
    current = null
    status.textContent = ""
    update()
  }
  function update() {
    generate.disabled = !!current || !target || !goal.value.trim()
    stop.hidden = !current
    goal.readOnly = !!current
  }
  function sync(board) {
    if (board) devices = board.devices
    const selection = runtime.selection()
    const device = devices.find(d=>d.id===selection.deviceId)
    const harness = device && harnessFor(device,selection.harnessId)
    const selected = model()
    const reason = !device ? "先选择执行环境，再让 AI 起草。" :
      device.git || device.legacyGit ? "请更换为普通执行环境。" :
      ctx.workspace && !device.sharedProjects ? "请接入支持独立工作目录的 Client。" :
      !device.online ? "执行设备离线，请连接后重试。" :
      harness?.status !== "ready" ? "请选择可用执行端。" : !selected ? "请先选择可用的模型配置。" : nativeProblem(harness)
    const next = reason ? null : {...selection, ...selected}
    if (JSON.stringify(target) !== JSON.stringify(next)) {
      target = next
      if (current) cancel()
      preview.replaceChildren()
      status.textContent = ""
    }
    destination.textContent = reason || "仅发送上述要求至 " + device.name + " · " + harness.name + "，不附加 Skill 或 MCP。"
    update()
  }
  async function start() {
    sync()
    if (generate.disabled) return
    const run = current = {}
    const active = () => current===run && panel.isConnected
    update()
    preview.replaceChildren()
    status.textContent = "正在提交…"
    try {
      const {id} = await ctx.api(path,{operationId:crypto.randomUUID(),actorId:ctx.board.user.id,...target,goal:goal.value})
      run.id = id
      if (!active()) return request(id,"cancel").catch(()=>{})
      while (active()) {
        const result = await request(id,"read")
        if (!active()) break
        if (result.status === "completed") {
          const draft = proposal(result.summary)
          if (!draft?.name) throw Error("回复缺少名称或工作指令，请补充要求后重试。")
          status.textContent = "请检查草稿。采用后会替换名称、简介与工作指令。"
          preview.replaceChildren(h("strong","",draft.name),hint(draft.description),
            h("p","prose",draft.instructions),button("采用草稿","check",()=>{
              fields.apply(draft)
              panel.hidden = true
              ask.setAttribute("aria-expanded","false")
              preview.replaceChildren()
              status.textContent = ""
            },"light","apply-agent-ai"))
          return
        }
        if (!["queued","running"].includes(result.status)) throw Error(result.notice || "生成失败，请重试。")
        status.textContent = result.status==="queued" ? "已排队，等待设备接单…" : "AI 正在起草…"
        await new Promise(resolve=>setTimeout(resolve,1000))
      }
      if (current===run) cancel()
    } catch (err) {
      if (active()) {
        cancel()
        status.textContent = err.message
      }
    } finally {
      if (current===run) { current = null; update() }
    }
  }
  goal.oninput = update
  sync()
  return {ask,panel,sync}
}
