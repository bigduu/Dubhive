import { button, field, h, hint, icon, select, tool, warning } from "./ui.js"
import { workspaceModels } from "./workspace-models.js"
import { modelForm } from "./plugin-model-form.js"
import { command, copyButton } from "./guide-kit.js"
import { harnessState } from "./harnesses.js"

const pending = task => ["pending","running"].includes(task?.status)
const path = "/plugins/clients"
const deviceLogin = id => ["qoder","zcode","kimi"].includes(id)

// Commands come from the product, never from a registry description, hostname
// or Client response. Authentication runs on the selected machine.
const signIn = {
  bamboo:"在 Bamboo 终端配置服务商、模型和密钥。输入密钥时终端可能显示明文，请勿共享屏幕。",
  codex:"按终端提示在浏览器中登录 Codex 并授权。",
  claude:"按终端提示在浏览器中登录 Claude Code 并授权。",
  qoder:"在 Qoder CLI 中登录并确认账号授权。",
  zcode:"在 ZCode 中完成账号授权和模型配置。ZCode 通过社区 ACP 桥接入。",
  kimi:"按 Kimi Code 的提示登录并选择模型。",
}

function loginGuide(plugin,client,label,required) {
  if (!plugin.builtin || !plugin.official || !Object.hasOwn(signIn,plugin.id) || (!required && !client.canLogin)) return
  if (client.setupKey && plugin.id==="bamboo") return required && h("section",{id:"plugin-login"},
    h("strong","","选择模型配置"),hint("在工作空间保存可复用的模型配置，或单独设置这台 Client 的默认账号。"))
  if (client.webLogin && !required) return
  if (client.webLogin && required) return h("section",{id:"plugin-login"},
    h("strong","",plugin.name+" · 需要授权"),
    hint(deviceLogin(plugin.id) ? "开始后在此打开官方登录页。授权完成后自动检测，无需输入命令。"
      : "将在「"+label+"」上打开官方登录页。请在这台设备的浏览器确认，完成后自动检测。"),
    hint(plugin.id==="qoder" ? "Qoder 需先登录厂商账号。自带密钥仅限该账号支持的服务商，无法直接配置任意端点。"
      : client.setupKey ? "也可以使用 Magpie 网关或自己的 API 密钥，无需登录厂商账号。" : "登录仅用于此 Client 的独立账号目录。"))
  const steps = [
    client.canLogin && command("在「"+label+"」的终端执行", "dubhive harnesses --login "+plugin.id),
    client.canLogin && hint("使用独立配置时，在命令末尾加 --profile 和配对时的配置名。"),
    client.canLogin && plugin.id==="bamboo" && hint("自定义端点需同时追加 --base-url 服务地址 和 --model 模型ID。"),
    hint(signIn[plugin.id]+"密钥和登录信息请保留在设备上。"),
    hint(client.managed ? "完成后点击「重新检测」。" : "完成后在设备上刷新执行端，再点击「刷新状态」。"),
  ]
  if (required) return h("section",{id:"plugin-login"},h("strong","",plugin.name+" · 需要授权或配置模型"),steps)
  return h("details",{id:"plugin-login"},h("summary","","登录与授权"),steps)
}

export function clientSetup(ctx,plugin,guide) {
  const {id:pluginId,revision,name} = plugin
  const userId = ctx.board.user.id
  const list = h("div",{className:"plugin-clients",role:"group","aria-label":"我的 Client"})
  const detail = h("section",{className:"plugin-progress",role:"status"})
  const actions = h("div","row")
  const refresh = tool("刷新 Client", "refresh", () => load())
  const title = h("div","row",h("strong","grow","选择 Client"),refresh)
  const picker = h("section","plugin-picker",title,list)
  const detect = button("重新检测","refresh",()=>load("detect"),"quiet")
  const install = button("确认安装","download",()=>load("install"),"primary","plugin-install-agent")
  const create = button("创建智能体","plus",async () => {
    const input = detail.querySelector("#plugin-model")
    if (input && !input.reportValidity()) return
    const preset = detail.querySelector("#plugin-profile")
    if (preset && !preset.reportValidity()) return
    const selection = {deviceId,plugin,modelId:preset?.value ? undefined : input?.value.trim(),modelProfileId:preset?.value}
    await ctx.navigate("agents")
    ctx.pluginAgent(selection)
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

  function editModel(client,label) {
    const editor = modelForm(ctx,plugin,client,label,payload=>load("configure",undefined,payload))
    picker.hidden = true
    detail.replaceChildren(editor.node)
    actions.replaceChildren(button("返回", "back", ()=>load(),"quiet"),editor.save)
    if (client.webLogin && client.status==="ready") {
      editor.node.append(button("改用厂商账号登录","right",()=>{
        editor.node.replaceChildren(h("strong","",name+" · 切换账号"),
          hint("成功后，使用此执行端默认账号的智能体会切换账号，原生会话无法跨账号续接。"),
          hint(deviceLogin(pluginId) ? "请在下一步打开官方登录页。" : "请在「"+label+"」上完成浏览器登录。"))
        actions.replaceChildren(button("返回","back",()=>load(),"quiet"),
          button("开始授权","right",()=>load("login"),"primary","plugin-login-start"))
      },"quiet"))
    }
    editor.focus()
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
    if (pending(task) && task.action==="login") {
      const link = task.link
      const remote = deviceLogin(pluginId)
      const code = task.userCode && h("code",{id:"plugin-user-code",translate:false},task.userCode)
      detail.replaceChildren(h("strong","",name+" · 等待授权"),
        hint(!online ? "Client 暂时离线，正在等待重连。" : link ? "在官方页面确认授权。完成后本页会自动检测。"
          : task.status==="pending" ? "正在等待 Client 空闲…" : remote ? "正在获取登录入口…" : "请在「"+label(client)+"」的浏览器完成登录。"),
        ...(code ? [h("div","row","设备码",code,copyButton("复制设备码",code)),hint("仅在官方授权页面输入此设备码，请勿分享。")] : []),
        hint("仅用于本次授权，最长等待 6 分钟。关闭弹窗后可以重新打开查看。"))
      actions.append(button("取消授权",null,()=>load("cancel",task.id),"quiet","plugin-login-cancel"))
      if (link) actions.append(h("a",{href:link,target:"_blank",rel:"noopener noreferrer",className:"primary",id:"plugin-login-link"},"打开官方登录页"))
      timer = setTimeout(()=>load(null,task.id),1500)
      return
    }
    if (pending(task)) {
      const verb = {install:"安装",configure:"验证模型配置",bindModel:"启用工作空间模型"}[task.action] ?? "检测"
      if (task.action==="configure") actions.append(button("取消配置",null,()=>load("cancel",task.id),"quiet","plugin-config-cancel"))
      detail.replaceChildren(h("strong","",task.status==="running" ? "正在"+verb+"…" : "等待 Client "+verb+"…"),
        hint((online ? "" : "设备已离线。")+"关闭窗口不会取消已提交的任务。"))
      timer = setTimeout(()=>load(null,task.id),1200)
      return
    }
    if (!online) return detail.replaceChildren(hint("Client 已离线。请启动设备上的 Client 后刷新，或选择其他设备。"))
    if (managed && action==="select" && !client.profileRequired) return load("detect")
    actions.append(managed ? detect : button("刷新状态","refresh",()=>load(),"quiet"))
    if (managed && client.setupKey && plugin.builtin && plugin.official && plugin.config.allowModel && pluginId!=="qoder") {
      actions.append(button("默认账号","settings",()=>editModel(client,label(client)),"light","plugin-configure"))
      actions.append(button("工作空间模型","cube",()=>workspaceModels(ctx),status==="ready" ? "light" : "primary"))
    }
    const configError = ["bindModel","configure"].includes(task?.action) && task.status!=="ready"
    const reason = configError && ({expired:"配置已过期。",cancelled:"已取消配置。"}[task.status] ?? task.message ?? "模型验证失败。")
    const notice = reason && warning(reason+"原有配置保持不变，可重新检测或修改配置。")
    const login = status==="login_required" || (status!=="ready" && !configError && task?.code==="login_required")
    if (task?.code==="no_models" || status==="no_models" && task?.status!=="ready") {
      detail.replaceChildren(h("strong","",name+" · 已登录"),hint("当前账号没有可用模型。请核对厂商的模型权限或额度，完成后重新检测。"))
      if (pluginId==="qoder") detail.append(hint("Qoder 自带密钥需要厂商账号支持，无法直接配置任意端点。"))
      return
    }
    const account = loginGuide(plugin,client,label(client),login)
    if (login && account) {
      detail.replaceChildren(account)
      if (notice) detail.prepend(notice)
      if (client.webLogin && status==="login_required" && pluginId!=="bamboo") {
        if (task?.action==="login") detail.append(hint(({cancelled:"本次授权已取消。",expired:"本次授权已过期。"})[task.status] || task.message || "未完成授权，请重试。"))
        actions.append(button("开始授权","right",()=>load("login"),client.setupKey ? "light" : "primary","plugin-login-start"))
      }
      return
    }
    if (notice && status!=="ready") return detail.replaceChildren(notice)
    if (managed && !notice && !client.profileRequired && ["failed","expired"].includes(task?.status)) {
      const reason = task.status==="expired" ? "任务已过期" : "接入失败"
      return detail.replaceChildren(warning(reason+"。"+(task.message || "请检查 Client 后重新检测。")))
    }
    if (status==="ready" && (!managed || task?.status==="ready" || notice || client.profileRequired)) {
      const presets = client.profiles ?? []
      const required = client.profileRequired
      if (required && !presets.length) return detail.replaceChildren(warning("请先启用工作空间模型配置。"))
      const preset = presets.length && select("模型配置","modelProfileId",[
        ["",required ? "请选择工作空间模型配置" : "使用执行端默认账号"],...presets.map(p=>[p.id,p.name+" · "+p.model]),
      ],"",!!required)
      const choices = client.models?.length && select("ACP 模型","setupModelId",
        [["","使用执行端默认模型"],...client.models.map(id=>[id,id])],"",false)
      if (choices) choices.querySelector("select").id = "plugin-model"
      const model = !required && client.model && plugin.config.allowModel && (choices || field("ACP 模型 ID","setupModelId",{
        id:"plugin-model",optional:true,maxLength:120,autocomplete:"off",spellcheck:false,
        pattern:"\\S+",title:"模型 ID 请勿包含空白字符",placeholder:"留空使用执行端默认模型",
      }))
      detail.replaceChildren(h("strong","",[name,version,"已就绪"].filter(Boolean).join(" · ")),
        hint("将在工作空间创建智能体。项目使用需单独授权。"),
        ...[preset,model,account].filter(Boolean))
      if (preset) {
        const box = preset.querySelector("select")
        box.id = "plugin-profile"
        box.onchange = () => {
          if (model) model.hidden = model.lastChild.disabled = !!box.value
        }
      }
      if (notice) detail.prepend(notice)
      if (pluginId==="qoder") detail.append(hint("Qoder 的自带密钥能力由厂商账号决定，无法直接配置任意端点。"))
      actions.append(create)
      return
    }
    if (managed && recipe && client.installable!==false && task?.action==="detect" && task.status==="missing" &&
        (["missing","missing_adapter"].includes(status) || pluginId==="bamboo" && status==="unavailable")) {
      const reason = status==="missing_adapter" ? name+" 缺少 ACP 适配器" :
        status==="unavailable" ? name+" 当前版本不可用" : "未检测到 "+name
      detail.replaceChildren(h("strong","",reason),
        h("code","",recipe.package+"@"+recipe.version),
        hint("确认后将在「"+label(client)+"」上安装并重新检测。"+(recipe.note || "")))
      if (pluginId==="zcode") detail.append(warning("社区 ACP 桥会读取 DubHive 专用的 ZCode 账号配置，并启用 plan 模式。系统中的个人配置保持独立。"))
      actions.append(install)
      return
    }
    const help = status==="unknown" ? "暂未检测到执行端。" : harnessState(client)[1]
    detail.replaceChildren(hint(help),
      hint(!managed ? "仅支持手动接入。旧版自动发现 Client 升级后，可停机运行 dubhive harnesses --agent-setup 再启动。"
        : !recipe ? "此插件仅支持检测，请先在设备上手动配置。"
        : client.installable===false ? "当前 Client 版本或平台不支持此程序的自动安装。请升级 Client 或在本机配置。" : "完成后请重新检测。"))
  }

  async function load(action,taskId,payload) {
    stop()
    picker.hidden = false
    controller = new AbortController()
    const {signal} = controller
    const post = ["detect","install","login","cancel","configure"].includes(action)
    const data = post ? {userId,pluginId,revision,deviceId,action,...(payload ?? {operationId:crypto.randomUUID()}),...(action==='cancel' && {taskId})} : undefined
    if (!taskId || post) actions.replaceChildren()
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
      const checking = result.clients.find(c=>c.id===deviceId)?.task
      if (taskId && !post && checking?.id===taskId && checking.action==="login" && pending(checking) &&
          (checking.userCode || "")===(detail.querySelector("#plugin-user-code")?.textContent || "") &&
          checking.link && actions.querySelector("#plugin-login-link")?.href===checking.link) {
        timer = setTimeout(()=>load(null,taskId),1500)
        return
      }
      actions.replaceChildren()
      render(result,action,taskId)
    } catch (error) {
      if (signal.aborted) return
      list.replaceChildren()
      actions.replaceChildren()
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
    fields:[picker,detail,guide],
    actions:[button("关闭",null,ctx.closeModal,"quiet"),actions],
    init:()=>load(),dispose:stop,
  })
}
