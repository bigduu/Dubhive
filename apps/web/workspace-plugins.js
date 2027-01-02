import { receipt } from "./command.js"
import { formError, message } from "./form-kit.js"
import { copyButton } from "./guide-kit.js"
import { button, choice, h, hint, icon, submit, tool, warning } from "./ui.js"

const permissions = [
  ["allowModel","指定模型","允许智能体选择执行端提供的模型。"],
  ["allowMcp","MCP","允许使用设备已授权的 MCP 工具。"],
  ["allowNativeProjects","原生项目","允许项目管理员绑定设备提供的原生项目。"],
]
const authorized = board => board.user.admin && !board.projectId && board.view === "plugins"
const example = { apiVersion:1, id:"x-opencode", name:"OpenCode", version:"1.0.0" }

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
      const item = manifest(form.get("manifest"))
      return { ...send("/plugins",{action:"install",manifest:item}), success:"已安装 "+item.name,
        after:()=>{ ctx.filters.pluginSearch = "" },
        reopen(next) {
          const plugin = next.board.plugins?.find(p => p.id === item.id)
          if (plugin) configure(next,plugin)
        } }
    },
  })
}

function localGuide({id,name,version,description}) {
  const manifest = {apiVersion:1,id,name,version,...(description && {description})}
  const project = id === "x-opencode-project"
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
    title:name,eyebrow:[builtin ? "内置" : "第三方",id,"v"+version].join("  /  "),authorized,
    className:"plugin-editor",watch:b=>b.plugins.find(p=>p.id===id)?.revision,
    fields:[
      description && hint(description),state,notice,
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
        success:plugin.enabled === enabled ? "已保存插件配置" : (enabled ? "已启用 " : "已停用 ")+name }
    },
  })
}

function pluginRow(ctx, item) {
  const {id,name,builtin,enabled,version,config} = item
  const open = () => configure(ctx,item)
  const edit = tool("配置 "+name,"settings",open)
  const status = button(enabled ? "停用" : "启用",null,()=>configure(ctx,item,!enabled),"quiet")
  const selected = permissions.filter(([key])=>config[key])
  const allowed = selected.length === permissions.length ? "由执行端决定" : selected.map(([,title])=>title).join(" · ") || "基础会话"
  return h("tr",{className:"library-item","data-plugin":id,onclick:e=>{ if (!e.target.closest("button")) open() }},
    h("td","",button(h("span","lib-identity",h("span","lib-icon",icon(builtin ? "cube" : "terminal")),
      h("strong","truncate",name)),null,open,"lib-open")),
    h("td","",h("span","lib-origin",builtin ? "内置" : "第三方",h("small","","v"+version))),
    h("td",{title:allowed},allowed),
    h("td","",h("span",{className:"lib-state","data-online":enabled},enabled ? "已启用" : "已停用")),
    h("td","lib-action",h("div","row",edit,status)))
}

export function workspacePlugins(ctx,bar) {
  const items = ctx.board.plugins
  const search = h("input",{type:"search",id:"library-search",name:"pluginSearch",value:ctx.filters.pluginSearch || "",
    placeholder:"搜索插件","aria-label":"搜索插件"})
  const count = h("span",{className:"lib-count","aria-live":"polite"})
  bar.append(h("label","lib-search",icon("search"),search),count,h("span","grow"),
    button("安装插件","plus",()=>install(ctx),"primary","library-create"))
  const body = h("tbody")
  const empty = h("div","lib-empty",icon("search"),hint("没有匹配的插件"),
    button("清除搜索",null,()=>{ search.value=""; search.oninput() }))
  search.oninput = () => {
    ctx.filters.pluginSearch = search.value
    const query = search.value.trim().toLowerCase()
    const matches = items.filter(p => [p.name,p.id,p.description].join(" ").toLowerCase().includes(query))
    count.textContent = matches.length
    empty.hidden = !!matches.length
    body.replaceChildren(...matches.map(item=>pluginRow(ctx,item)))
  }
  search.oninput()
  return h("section","library",
    h("p","lib-runtime-note","启用插件后，请在执行设备接入对应程序。项目使用智能体和执行环境时仍需单独授权。"),
    h("table",{className:"lib-table","data-resource":"plugin","aria-label":"工作空间插件"},
      h("thead","",h("tr","",["插件","来源与版本","允许的能力","状态","操作"].map(name=>h("th",{scope:"col"},name)))),body),
    empty)
}
