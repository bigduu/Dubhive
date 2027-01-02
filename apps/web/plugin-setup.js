import { button, h, hint, icon, tool, warning } from "./ui.js"
import { harnessState } from "./harnesses.js"

const pending = task => ["pending","running"].includes(task?.status)
const path = "/plugins/clients"

export function clientSetup(ctx,plugin,guide) {
  const {id:pluginId,revision,name} = plugin
  const userId = ctx.board.user.id
  const list = h("div",{className:"plugin-clients",role:"group","aria-label":"我的 Client"})
  const detail = h("section",{className:"plugin-progress",role:"status"})
  const actions = h("div","row")
  const refresh = tool("刷新 Client", "refresh", () => load())
  const title = h("div","row",h("strong","grow","选择 Client"),refresh)
  const detect = button("重新检测","refresh",()=>load("detect"),"quiet")
  const install = button("确认安装","download",()=>load("install"),"primary","plugin-install-agent")
  const create = button("创建智能体","plus",async () => {
    await ctx.navigate("agents")
    ctx.pluginAgent(deviceId,plugin)
  },"primary","plugin-create-agent")
  let deviceId, timer, controller

  function stop() {
    clearTimeout(timer)
    controller?.abort()
  }

  function clientRow(client,label) {
    const selected = client.id===deviceId
    const state = client.online ? client.managed ? "在线" : "仅手动" : "离线"
    const row = button([
      h("span",{className:"grow truncate",title:label},label),
      h("span",{className:"lib-state","data-online":client.online},state),
      icon(selected ? "check" : "right"),
    ],"device",()=>{
      if (deviceId===client.id) return
      deviceId = client.id
      load("select")
    },"plugin-client")
    row.dataset.client = client.id
    row.setAttribute("aria-pressed",selected)
    return row
  }

  function render({clients,recipe},action,taskId) {
    // Client names need not be unique. Show the same disambiguator at consent.
    const label = client=>clients.some(c=>c.id!==client.id && c.name===client.name)
      ? client.name+" · "+client.id.slice(0,8) : client.name
    const focused = list.contains(document.activeElement) && document.activeElement.dataset.client
    list.replaceChildren(...clients.map(c=>clientRow(c,label(c))))
    if (focused) Array.from(list.children).find(row=>row.dataset.client===focused)?.focus({preventScroll:true})
    if (!clients.length) {
      actions.append(button("前往执行环境","device",()=>ctx.navigate("runtimes")))
      return detail.replaceChildren(hint("还没有自己的工作空间 Client。请先在执行环境中连接一台设备。"))
    }
    if (!deviceId) return detail.replaceChildren(hint("选择自己的在线 Client 后自动检测。安装程序需单独确认。"))
    const client = clients.find(c=>c.id===deviceId)
    if (!client) return detail.replaceChildren(warning("此 Client 已不可用，请重新选择。"))
    const {online,managed,task,status,version} = client
    if (taskId && task?.id!==taskId) return detail.replaceChildren(warning("接入任务已变化，请刷新后核对结果。"))
    if (pending(task)) {
      const verb = task.action==="install" ? "安装" : "检测"
      detail.replaceChildren(h("strong","",task.status==="running" ? "正在"+verb+"…" : "等待 Client "+verb+"…"),
        hint((online ? "" : "设备已离线。")+"关闭窗口不会取消已提交的任务。"))
      timer = setTimeout(()=>load(null,task.id),1200)
      return
    }
    if (!online) return detail.replaceChildren(hint("Client 已离线。请启动设备上的 Client 后刷新，或选择其他设备。"))
    if (managed && action==="select") return load("detect")
    if (managed) actions.append(detect)
    if (managed && ["failed","expired"].includes(task?.status)) {
      const reason = task.status==="expired" ? "任务已过期" : "接入失败"
      return detail.replaceChildren(warning(reason+"。"+(task.message || "请检查 Client 后重新检测。")))
    }
    if (status==="ready" && (!managed || task?.status==="ready")) {
      detail.replaceChildren(h("strong","",[name,version,"已就绪"].filter(Boolean).join(" · ")),
        hint("将在工作空间创建智能体。项目使用需单独授权。"))
      actions.append(create)
      return
    }
    if (managed && recipe && task?.action==="detect" && task.status==="missing" && status==="missing") {
      detail.replaceChildren(h("strong","","未检测到 "+name),
        h("code","",recipe.package+"@"+recipe.version),
        hint("确认后将在「"+label(client)+"」上安装并重新检测。"+(recipe.note || "")))
      actions.append(install)
      return
    }
    const help = status==="unknown" ? "暂未检测到执行端。" : harnessState(client)[1]
    detail.replaceChildren(hint(help),
      hint(!managed ? "仅支持手动接入。旧版自动发现 Client 升级后，可停机运行 dubhive harnesses --agent-setup 再启动。"
        : !recipe ? "此插件仅支持检测，请先在设备上手动配置。" : "完成后请重新检测。"))
  }

  async function load(action,taskId) {
    stop()
    controller = new AbortController()
    const {signal} = controller
    const post = action==="detect" || action==="install"
    const data = post ? {userId,pluginId,revision,deviceId,action,operationId:crypto.randomUUID()} : undefined
    actions.replaceChildren()
    refresh.disabled = true
    if (!taskId) detail.replaceChildren(hint(post ? "正在提交请求…" : "正在读取 Client…"))
    try {
      const result = await ctx.api(post ? path : path+"?pluginId="+encodeURIComponent(pluginId),data,signal)
      if (signal.aborted) return
      if (result.pluginId!==pluginId || result.revision!==revision || result.userId!==userId) {
        ctx.closeModal()
        ctx.toast("插件或账号已变化，请重新打开。")
        return ctx.refresh()
      }
      render(result,action,taskId)
    } catch (error) {
      if (signal.aborted) return
      list.replaceChildren()
      detail.replaceChildren(warning(error.status ? error.message : "暂时无法确认 Client 状态，请刷新后核对。"))
      if ([401,403,404,409].includes(error.status)) ctx.refresh()
    } finally {
      if (!signal.aborted) refresh.disabled = false
    }
  }

  ctx.dialog({
    title:"接入 Client",eyebrow:"工作空间  /  "+name,className:"plugin-editor",
    authorized:b=>b.user.admin && !b.projectId && b.view==="plugins" &&
      b.plugins.some(p=>p.id===pluginId && p.enabled && p.revision===revision),
    fields:[h("section","plugin-picker",title,list),detail,guide],
    actions:[button("取消",null,ctx.closeModal,"quiet"),actions],
    init:()=>load(),dispose:stop,
  })
}
