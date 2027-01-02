import { receipt } from "./command.js"
import { formError, message } from "./form-kit.js"
import { copyButton } from "./guide-kit.js"
import { pluginBrowser, pluginSource, sourceDetails } from "./plugin-browser.js"
import { clientSetup } from "./plugin-setup.js"
import { workspaceModels } from "./workspace-models.js"
import { button, choice, h, hint, submit, warning } from "./ui.js"

const permissions = [
  ["allowModel","指定模型","允许智能体选择执行端提供的模型。"],
  ["allowMcp","MCP","允许使用设备已授权的 MCP 工具。"],
  ["allowNativeProjects","原生项目","允许项目管理员绑定设备提供的原生项目。"],
]
const authorized = board => board.user.admin && !board.projectId && board.view === "plugins"
const example = { apiVersion:1, id:"x-example", name:"Example", version:"1.0.0" }

function manifest(text) {
  let data
  try { data = JSON.parse(text) } catch { throw Error("请检查插件清单的 JSON 格式。") }
  if (!data || data.apiVersion !== 1 || typeof data.id !== "string" || !data.id.startsWith("x-") ||
    typeof data.name !== "string" || typeof data.version !== "string" ||
    (data.description !== undefined && typeof data.description !== "string") ||
    Object.keys(data).some(key => !Object.hasOwn(example,key) && key !== "description"))
    throw Error("只接受公开的插件清单。请按示例填写，启动命令和登录信息仅在设备上配置。")
  return data
}

function installCommand(ctx,send,item) {
  const {id,name,version,npm} = item
  const manifest = item.official || npm ? publicManifest(item) : item
  const data = item.official && item.builtin ? {action:"installOfficial",id,version}
    : npm ? {action:"installNpm",manifest,npm} : {action:"install",manifest}
  return { ...send("/plugins",data), success:"已安装 "+name,
    after:()=>{ ctx.filters.pluginSearch = ""; ctx.filters.pluginTab = "installed" },
    reopen(next) {
      const plugin = next.board.plugins?.find(p => p.id === id)
      if (plugin) configure(next,plugin)
    } }
}

function review(ctx,item) {
  const send = receipt()
  const {name,version,id,description} = item
  ctx.dialog({
    title:name,eyebrow:[pluginSource(item),id,"v"+version].join("  /  "),authorized,className:"plugin-editor",
    watch:b=>b.plugins.some(p=>p.id===id),
    fields:[sourceDetails(item),description && hint(description),
      hint("插件安装后默认停用。下一步请核对权限并启用，再选择 Client 检测设备上的程序。")],
    actions:[submit("确认安装","download")],
    onSubmit:()=>installCommand(ctx,send,item),
  })
}

function install(ctx) {
  const send = receipt()
  const input = h("textarea",{name:"manifest",rows:8,required:true,spellcheck:false,
    placeholder:JSON.stringify(example,null,2),maxLength:8192})
  const file = h("input",{type:"file",hidden:true,accept:".json,application/json"})
  const choose = button("选择文件","doc",()=>file.click())
  const error = formError()
  const save = submit("安装","download")
  file.onchange = async () => {
    const selected = file.files[0]
    if (!selected) return
    file.value = input.value = ""
    message(error)
    save.disabled = input.disabled = choose.disabled = true
    try {
      if (selected.size > 8192) throw Error()
      input.value = await selected.text()
    } catch {
      message(error,"无法读取清单，请选择小于 8 KB 的 JSON 文件。")
    } finally {
      save.disabled = input.disabled = choose.disabled = false
      input.focus()
    }
  }
  ctx.dialog({
    title:"安装插件",eyebrow:"工作空间",authorized,className:"plugin-editor",
    fields:[
      h("div","row",choose,file,hint("选择 plugin.json 或粘贴清单。")),
      h("label","field","JSON 清单",input),error,
      hint("清单只包含插件标识、名称、版本和公开说明。安装后默认停用，请核对权限再启用。"),
    ],actions:[save],
    onSubmit(form) {
      return installCommand(ctx,send,manifest(form.get("manifest")))
    },
  })
}

function publicManifest({id,name,version,description}) {
  return {apiVersion:1,id,name,version,...(description && {description})}
}

function localGuide(plugin) {
  const manifest = publicManifest(plugin)
  const project = plugin.official && plugin.id === "x-opencode-project"
  const config = {harness:project
    ? {manifest,command:"/absolute/path/to/opencode",args:["acp","--pure"],projectAdapter:"opencode"}
    : {manifest,command:"/absolute/path/to/agent",args:["acp"]}}
  const sample = h("pre","",JSON.stringify(config,null,2))
  return h("details","plugin-local",h("summary","","在执行设备上接入"),
    hint("请设备所有者核实程序来源，按实际安装位置和 ACP 参数修改下方示例。在 Client 登记时用 --config 指定本机配置文件。"),
    project && hint("请允许「原生项目」，再到项目的「执行设备」详情中登记并绑定本地 Git 仓库。"),
    h("div","row",h("strong","grow","Client 配置示例"),copyButton("复制配置示例",sample)),sample)
}

function configure(ctx, plugin, enabled = plugin.enabled) {
  const {id,name,version,builtin,revision,description,config} = plugin
  const send = receipt()
  const state = choice("enabled","1",enabled,"启用插件","配置对工作空间和所有获授权项目生效。变更后，旧会话无法续接。")
  const save = submit("保存配置","check")
  const notice = warning("停用后将暂停使用此插件的派工。重新启用后需要开启新会话。")
  function sync() {
    const active = state.querySelector("input").checked
    notice.hidden = !plugin.enabled || active
    save.textContent = plugin.enabled === active ? "保存配置" : active ? "保存并启用" : "确认停用"
  }
  state.onchange = sync
  sync()
  ctx.dialog({
    title:name,eyebrow:[pluginSource(plugin),id,"v"+version].join("  /  "),authorized,
    className:"plugin-editor",watch:b=>b.plugins.find(p=>p.id===id)?.revision,
    fields:[
      sourceDetails(plugin),description && hint(description),state,notice,
      h("section","plugin-permissions",h("h3","","允许的能力"),
        hint("实际可用能力取决于执行端支持和设备授权。"),
        permissions.map(([key,title,note])=>choice(key,"1",config[key],title,note))),
      !builtin && localGuide(plugin),
    ],
    actions:[save],
    onSubmit(form) {
      const enabled = form.has("enabled")
      const config = Object.fromEntries(permissions.map(([key])=>[key,form.has(key)]))
      return { ...send("/plugins",{action:"update",id,revision,enabled,config}),
        reopen:enabled && !plugin.enabled ? next => connect(next,next.board.plugins?.find(p=>p.id===id)) : undefined,
        success:plugin.enabled === enabled ? "已保存插件配置" : (enabled ? "已启用 " : "已停用 ")+name }
    },
  })
}

function connect(ctx,plugin) {
  if (plugin?.enabled && authorized(ctx.board)) clientSetup(ctx,plugin,!plugin.builtin && localGuide(plugin))
}

export function workspacePlugins(ctx,bar) {
  return pluginBrowser(ctx,bar,{install,review,configure,permissions,workspaceModels,connect:plugin=>connect(ctx,plugin)})
}
