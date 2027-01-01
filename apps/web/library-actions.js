import { h, button, hint } from "./ui.js"
import { agentForm, registerDevice } from "./settings.js"
import { editor } from "./skills.js"
import { chooseRuntime } from "./agent-runtime.js"

const pageFor = {bot:"bots",skill:"skills",localSkill:"skills",runtime:"devices",mcp:"devices"}

// Change context only after a specific resource is chosen. Re-read project
// permissions after the asynchronous switch before opening a scoped editor.
async function enter(ctx,fresh,p,view,show,manage=false) {
  ctx.closeModal()
  await ctx.activate(p,view)
  const next = fresh()
  if (next.board?.projectId !== p || next.board.user.id !== ctx.board.user.id ||
      next.tab !== view || (manage && !next.can("manage"))) return ctx.toast("项目或权限已变化，请重新选择。")
  show(next)
}

export function libraryOpen(ctx,item,fresh) {
  const view = pageFor[item.kind]
  const key = view==="bots" ? "agent" : view==="skills" ? "skill" : "device"
  const id = item.kind==="localSkill" ? item.deviceId+"/"+item.id : item.kind==="mcp" ? item.deviceId : item.id
  return enter(ctx,fresh,item.projectId,view,next=>next.openResource(view,key,id))
}

function owningProject(ctx,title,action) {
  const {board} = ctx
  const projects = board.projects.filter(p=>board.library.managers.includes(p.id))
  if (!projects.length) return ctx.newProject()
  if (projects.length===1) return action(projects[0].id)
  ctx.dialog({ title, eyebrow:"团队资源",
    fields:[hint("选择负责维护的项目。创建后可在团队目录中授权给其他项目。"),
      h("div","results",projects.map(p=>button(p.name,"folder",()=>action(p.id),"result")))],
    watch:b=>[b.projects,b.library.managers],
  })
}

const choices = b => b.library.items.filter(r=>r.kind==="runtime" && b.library.managers.includes(r.projectId))
  .map(r=>({...r,workspace:b.projects.find(p=>p.id===r.projectId)?.name}))

export function libraryCreate(ctx,kind,fresh) {
  if (kind==="bot") {
    return chooseRuntime(ctx,{
      title:"新建智能体",project:"团队 · 智能体",state:{},choices,restore:()=>null,
      connect:next=>libraryCreate(next,"runtime",fresh),
      configure:(next,selection)=>{
        const start=p=>enter(next,fresh,p,"bots",current=>agentForm(current,{...selection,fromLibrary:true}),true)
        if (!selection.deviceId) return owningProject(next,"保存智能体草稿",start)
        const binding = choices(next.board).find(r=>r.id===selection.deviceId)
        if (!binding) return next.toast("运行时已变化，请重新选择。")
        return start(binding.projectId)
      },
    })
  }
  if (kind==="cli") return owningProject(ctx,"Client CLI 接入指南",p=>enter(ctx,fresh,p,"cli",()=>{},true))
  const title = {skill:"新建 Skill",runtime:"添加运行时",mcp:"接入 MCP"}[kind]
  return owningProject(ctx,title,p=>enter(ctx,fresh,p,pageFor[kind],next=>{
    if (kind==="skill") return editor(next)
    if (kind==="mcp") return next.dialog({title,eyebrow:"运行时 · 本机配置",
      fields:[hint("在 Client 所在机器登记 MCP 服务和允许的工具。服务地址与凭据保存在本机。已有的 MCP 可直接从团队目录授权给其他项目。")],
      actions:[button("打开 CLI 接入指南","terminal",()=>next.navigate("cli"),"primary")]})
    registerDevice(next)
  },true))
}
