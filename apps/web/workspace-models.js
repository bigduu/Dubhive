import { button, empty, h, hint, icon, tool, warning } from "./ui.js"
import { modelProfileForm, protocols } from "./workspace-model-form.js"

const adapters = {
  magpie:["bamboo","codex","claude","kimi","zcode"],
  openai:["bamboo","codex","kimi","zcode"],
  anthropic:["claude"], gemini:["bamboo"],
}
const profilesPath = "/model-profiles"
const setupPath = "/plugins/clients"
const summary = p=>h("span","grow",h("strong","",p.name),h("small","",protocols[p.protocol]+" · "+p.model))

export function workspaceModels(ctx) {
  const userId = ctx.board.user.id
  const body = h("div","profile-content")
  const actions = h("div","row")
  const refresh = tool("刷新模型配置","refresh",()=>load())
  const back = button("返回列表","back",()=>list(),"quiet")
  const add = button("新建配置","plus",edit,"primary","add-model-profile")
  let clients = [], profiles = [], editor, request, timer
  function stop() {
    clearTimeout(timer)
    request?.abort()
    editor?.close()
    editor = null
  }
  function show(fields,...buttons) {
    stop()
    request = new AbortController()
    body.replaceChildren(...fields)
    actions.replaceChildren(...buttons)
    body.closest("dialog")?.scrollTo(0,0)
    return request.signal
  }
  function failed(error) {
    show([warning(error.status ? error.message : "暂时无法确认结果，请刷新列表后核对。")],refresh)
  }
  function receive(data,focus) {
    if (data.userId!==userId) return ctx.closeModal()
    clients = data.clients.map(c=>({...c,label:data.clients.some(d=>d.id!==c.id && d.name===c.name)
      ? c.name+" · "+c.id.slice(0,8) : c.name}))
    profiles = data.profiles
    const selected = profiles.find(p=>p.id===focus)
    if (selected) detail(selected)
    else list()
  }
  async function load(input,focus) {
    const signal = show([hint(input ? "正在更新模型配置…" : "正在读取模型配置…")])
    try {
      const data = await ctx.api(profilesPath,input,signal)
      if (!signal.aborted) receive(data,focus)
    } catch (error) { if (!signal.aborted) failed(error) }
  }
  function list() {
    const rows = h("div","profile-rows",profiles.map(p=>button([
      summary(p),h("small","",p.bindings.length+" 个执行端"),icon("right"),
    ],"cube",()=>detail(p),"plugin-client")))
    show(profiles.length ? [hint("选择配置，在授权的 Client 上启用执行端。"),rows]
      : [empty("cube","还没有模型配置","保存一次 API 密钥或选择 Magpie 网关，多个智能体即可复用。")],refresh,add)
  }
  function edit() {
    const devices = clients.filter(c=>c.online && c.modelKey)
    if (!devices.length) return show([warning("请先连接已开启托管的新版 Client，设备在线时才能加密保存配置。")],
      back,button("执行环境","device",()=>ctx.navigate("runtimes")),refresh)
    const form = modelProfileForm(ctx,devices,async input=>{
      const data = await ctx.api(profilesPath,{userId,...input},signal)
      if (!signal.aborted) receive(data,input.id)
    })
    const signal = show([form.node],back,form.save)
    editor = form
    form.start()
    form.node.querySelector("input").focus()
  }
  function remove(p) {
    show([h("strong","","删除「"+p.name+"」？"),warning("删除后将无法再次选择此配置。请先检查正在使用它的智能体。")],
      button("取消",null,()=>detail(p),"quiet"),
      button("删除配置","trash",()=>load({action:"delete",userId,id:p.id}),"danger"))
  }
  function revoke(p,client) {
    show([h("strong","","撤销「"+client.label+"」的模型授权？"),
      warning("Client 下次空闲并联网时会清理这份配置的专用账号。其他设备不受影响。")],
      button("取消",null,()=>detail(p),"quiet"),
      button("撤销授权","trash",()=>load({action:"revoke",userId,id:p.id,deviceId:client.id},p.id),"danger"))
  }
  function detail(p) {
    const sections = p.devices.map(deviceId=>{
      const client = clients.find(c=>c.id===deviceId)
      if (!client) return hint("一台获授权的 Client 已不可用。")
      const plugins = client.plugins.filter(plugin=>adapters[p.protocol].includes(plugin.id) &&
        (plugin.id!=="zcode" || p.trustBridge))
      return h("section","profile-device",
        h("div","row",icon("device"),h("strong","grow",client.label),
          h("span",{className:"lib-state","data-online":client.online},client.online ? "在线" : "离线"),tool("撤销此 Client 的授权","trash",()=>revoke(p,client))),
        plugins.length ? plugins.map(plugin=>{
          const enabled = p.bindings.some(b=>b.deviceId===deviceId && b.pluginId===plugin.id)
          const activate = button("启用",null,()=>bind(p,client,plugin),"light")
          activate.disabled = !client.online
          const create = enabled && button("新建智能体","plus",async ()=>{
            await ctx.navigate("agents")
            ctx.pluginAgent({deviceId,plugin,modelProfileId:p.id})
          },"light")
          if (create) create.disabled = !client.online || !plugin.ready
          return h("div","row",h("span","grow",plugin.name),enabled
            ? h("span",{className:"lib-state","data-online":true},"已启用") : activate,create)
        }) : hint("请在插件管理中启用兼容插件，允许指定模型并安装到此 Client。"))
    })
    show([h("div","row",icon("cube"),summary(p)),
      sections.length ? hint("启用后，在新建或编辑智能体时选择此 Client、执行端与模型配置。")
        : warning("原有 Client 授权已失效。请为可信设备新建配置。"),
      ...sections],back,button("删除","trash",()=>remove(p),"quiet"),refresh)
  }
  async function bind(p,client,plugin) {
    const {id:pluginId,revision} = plugin
    const deviceId = client.id
    const status = h("p",{role:"status"},"正在提交请求…")
    const signal = show([h("strong","",client.label+" · "+plugin.name),status,hint("关闭窗口不会取消已提交的任务。")],back)
    let taskId
    const deadline = Date.now()+360000
    async function poll() {
      try {
        const result = taskId ? await ctx.api(setupPath+"?pluginId="+encodeURIComponent(pluginId),undefined,signal)
          : await ctx.api(setupPath,{userId,pluginId,deviceId,revision,action:"bindModel",
              modelProfileId:p.id,operationId:crypto.randomUUID()},signal)
        if (signal.aborted) return
        const task = result.clients.find(c=>c.id===deviceId)?.task
        if (result.userId!==userId || result.pluginId!==pluginId || result.revision!==revision ||
            !task || task.action!=="bindModel" || taskId && taskId!==task.id)
          return show([warning("接入任务或插件已变化，请刷新列表。")],refresh)
        taskId = task.id
        if (task.status==="ready") {
          ctx.toast("已启用，可在智能体配置中选择「"+p.name+"」。")
          return load(undefined,p.id)
        }
        if (!["pending","running"].includes(task.status))
          return show([warning(task.message || "启用未完成，请重新检查 Client 和模型配置。")],back,refresh)
        if (Date.now()>=deadline) return show([warning("等待超时，请刷新后核对启用结果。")],refresh)
        status.textContent = task.status==="pending" ? "等待 Client 空闲…" : "正在检测执行端…"
        timer = setTimeout(poll,1500)
      } catch (error) { if (!signal.aborted) failed(error) }
    }
    await poll()
  }
  ctx.dialog({
    title:"模型配置",eyebrow:"工作空间",wide:true,className:"plugin-editor model-manager",
    authorized:b=>b.user.admin && !b.projectId && b.view==="plugins",
    fields:[body],actions:[actions],init:()=>load(),dispose:stop,
  })
}
