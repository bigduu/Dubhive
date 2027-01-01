import { h, button, hint } from "./ui.js"
import { agentForm, download, registerDevice } from "./settings.js"
import { editor } from "./skills.js"
import { openAgent, personalChat, showResource } from "./library.js"
import { receipt } from "./ticket-edit.js"

const pageFor = {bot:"bots",skill:"skills",localSkill:"skills",runtime:"devices",mcp:"devices"}

// Change context only after a specific resource is chosen. Re-read project
// permissions after the asynchronous switch before opening a scoped editor.
async function enter(ctx,fresh,p,view,show) {
  ctx.closeModal()
  await ctx.activate(p,view)
  const next = fresh()
  if (next.board?.projectId !== p || next.board.user.id !== ctx.board.user.id ||
      next.tab !== view) return ctx.toast("项目或权限已变化，请重新选择。")
  show(next)
}

export function libraryOpen(ctx,item,fresh) {
  const view = pageFor[item.kind]
  const key = view==="bots" ? "agent" : view==="skills" ? "skill" : "device"
  const id = item.kind==="localSkill" ? item.deviceId+"/"+item.id : item.kind==="mcp" ? item.deviceId : item.id
  if (view==="bots") {
    // A single transition keeps Back anchored on the workspace profile.
    const url=new URL(location.href)
    url.search=new URLSearchParams({project:item.projectId,view,agent:id})
    ctx.visit(url,{fromResource:true})
    return ctx.activate(item.projectId,view,false)
  }
  return enter(ctx,fresh,item.projectId,view,next=>next.openResource(view,key,id))
}

// Give the shared editors only the owner's workspace configuration, even if
// the user has a project open in another view. Live updates use the same scope.
function configuration(board) {
  const {user,users,library,cliAvailable,cliPlatform}=board
  // A library editor can be opened above a project conversation. Only the
  // detached workspace queue may supply an assignee for the first ticket.
  const runnable=board.projectId===null && board.scope==="workspace" && board.permissions.includes("dispatch")
    ? board.bots.filter(b=>b.canInvoke).map(b=>b.id) : []
  return {workspace:true,user,cliAvailable,cliPlatform,library,runnable,
    members:(library.members ?? users).filter(person=>!person.disabled),workflows:[],
    devices:library.devices,bots:library.bots,projectSkills:library.projectSkills}
}

function workspaceEditor(ctx) {
  const board=configuration(ctx.board)
  return {
    board,workspace:true,api:ctx.api,tab:ctx.tab,navigate:ctx.navigate,closeModal:ctx.closeModal,toast:ctx.toast,
    can:action=>action==="manage" && board.library.canCreate,
    showResource:(kind,id,grant)=>showResource(ctx,kind,id,grant),
    showAgent:id=>openAgent(ctx,board.library.items.find(row=>row.kind==="bot" && row.id===id)),
    openChat:id=>personalChat(ctx,board.bots.find(b=>b.id===id)),
    createTicketForAgent:id=>board.runnable.includes(id) && ctx.createTicketForAgent(id),
    dialog(options) {
      const {watch,live,sync,onSubmit}=options
      const save=receipt()
      ctx.dialog({...options,
        watch:watch && (next=>watch(configuration(next))),
        live:live && (next=>live(workspaceEditor(next))),
        sync:sync && ((next,fields)=>sync(workspaceEditor(next),fields)),
        onSubmit:onSubmit && ((...args)=>{
          const command=onSubmit(...args)
          if (!command) return
          if (!["bots","skills","pair"].includes(command.path)) throw Error("工作空间不支持这项操作。")
          const path="/library/"+command.path
          return {...command,...(command.path==="bots" ? save(path,command.data) : {path}),
            reopen:command.reopen && (next=>command.reopen(workspaceEditor(next)))}
        }),
      })
    },
  }
}

export function libraryCreate(ctx,kind,item,focus) {
  const {library}=ctx.board
  if (!library?.canCreate) return
  const scope=workspaceEditor(ctx)
  if (item && !library.items.some(row=>row.resourceId===item.resourceId && (row.canEdit || kind==="bot" && row.kind==="runtime" && row.borrowed) &&
      row.kind===item.kind && row.revision===item.revision && row.sharingRevision===item.sharingRevision)) return ctx.toast("资源或权限已变化，请重新打开。")
  if (kind==="bot") {
    const bot=item?.kind==="bot" ? library.bots.find(b=>b.id===item.id) : undefined
    if (item?.kind==="bot" && !bot) return ctx.toast("智能体配置不可用。")
    return agentForm(scope,{bot,focus,deviceId:item?.kind==="runtime" ? item.id : undefined,fromLibrary:true})
  }
  if (kind==="skill" || kind==="import") {
    const skill=item && library.projectSkills.find(s=>s.id===item.id)
    if (item && !skill) return ctx.toast("Skill 配置不可用。")
    return editor(scope,skill,skill?.versions.find(v=>v.revision===skill.revision),kind==="import")
  }
  if (kind==="runtime") return registerDevice(scope)
  const mcp=kind==="mcp"
  ctx.dialog({title:mcp ? "接入 MCP" : "Client CLI 接入指南",eyebrow:"工作空间 · 执行环境",
    fields:[download(scope.board),
      h("p","","在要运行任务的电脑或服务器上执行一次连接命令。DubHive Client 会检测本机已安装的 Bamboo、Codex 等执行端。"),
      hint("创建智能体时选择设备和执行端。连接设备不会自动授权给项目，你可以把同一台设备分别授权给多个项目。"),
      h("div","lib-scope",h("div","",
        h("strong","",mcp ? "登记 MCP 服务" : "附加本机能力"),
        hint("在连接命令末尾加 --config /path/to/config.json，指定本机 MCP 服务与允许的工具。地址和凭据保存在本机。"),
        !mcp && hint("如果只需登记本机 Skill，可改用 --skill ./SKILL.md。"))),
      !mcp && hint("可在项目的 Git 仓库设置中复制项目 ID 并查看多仓库配置示例。")],
    actions:[button("连接设备","plus",()=>registerDevice(scope),"primary")]})
}
