import { agentForm, registerDevice } from "./device-pairing.js"
import { workspaceGuide } from "./device-guide.js"
import { editor } from "./skills.js"
import { openAgent, personalChat, showResource } from "./library.js"
import { receipt } from "./command.js"
import { modelField } from "./plugin-config.js"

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
    ? library.runnable : []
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
      const {authorized,watch,live,sync,onSubmit}=options
      const save=receipt()
      ctx.dialog({...options,
        authorized:authorized && (next=>authorized(configuration(next))),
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

// The plugins page has no library or grant snapshot. Recheck the exact pair
// against the owner's freshly loaded workspace before opening a blank editor.
export function pluginAgent(ctx,actor,{deviceId,plugin:{id:harnessId,revision,preinstalled},modelId,modelProfileId}) {
  const {board,tab} = ctx
  if (tab!=="agents" || board?.user?.id!==actor || !board.user.admin ||
      board.scope!=="workspace" || board.projectId!==null || !board.library?.canCreate)
    return ctx.toast("使用范围或权限已变化，请重新选择。")
  const device = board.library.devices.find(d=>d.id===deviceId && !d.borrowed && !d.botOnly && !d.revoked)
  const harness = device?.harnesses?.find(h=>h.id===harnessId)
  if (!device?.online || harness?.status!=="ready" || (harness.pluginRevision ?? (preinstalled ? 1 : null))!==revision ||
      (modelId && !modelField(harness)) ||
      (modelProfileId && !device.modelProfiles?.[harnessId]?.some(p=>p.id===modelProfileId)))
    return ctx.toast("Client 或插件已变化，请回到插件管理重新检测。")
  return agentForm(workspaceEditor(ctx),{deviceId,harnessId,initialModel:modelId,initialModelProfileId:modelProfileId,fromLibrary:true})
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
  return workspaceGuide(scope,kind==="mcp")
}
