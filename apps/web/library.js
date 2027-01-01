import { avatar, button, h, hint, icon, submit, tool } from "./ui.js"
import { picker } from "./triage-picker.js"
import { receipt } from "./ticket-edit.js"

const kinds = {
  bot: ["智能体", "bot", "新建智能体", "选择运行时，设置工作指令，再把智能体授权给其他项目。"],
  runtime: ["运行时", "device", "添加运行时", "连接一台电脑或服务器，让智能体使用机器上已安装的执行端。"],
  skill: ["Skill", "skill", "新建 Skill", "编写项目指引或接入本地 Skill。其他项目可使用你授权的版本。"],
  localSkill: ["本地 Skill", "terminal"],
  mcp: ["MCP", "workflow", "接入 MCP", "先在 Client 配置 MCP 和允许调用的工具，再连接运行时。"],
}
const byTab = { agents:"bot", myAgents:"bot", runtimes:"runtime", librarySkills:"skill", mcp:"mcp" }
const projectName = (board, id) => board.projects.find(p => p.id === id)?.name ?? "项目不可见"
const owner = (board, item) => item.ownerId === board.user.id ? "我" :
  item.ownerName || board.users.find(u => u.id === item.ownerId)?.name
const runtime = item => [item.deviceName, item.harness].filter(Boolean).join(" · ")
const harnesses = item => item.harnesses?.filter(h => !h.status || h.status === "ready").map(h => h.name).join("、") || item.harness
const version = item => item.version || "v" + item.revision
const grants = item => item.grants ?? []
const same = (a,b) => a.kind === b.kind && a.id === b.id && a.projectId === b.projectId && a.deviceId === b.deviceId
const find = (board,item) => board.library?.items.find(candidate => same(candidate,item))
const targets = (board,item) => board.projects.filter(p => board.library.managers.includes(p.id) &&
  p.id !== item.projectId && !grants(item).some(g => g.projectId === p.id))

function marker(item) {
  return item.kind === "bot" ? avatar(item) : h("span","lib-icon",icon(kinds[item.kind][1]))
}

function summary(board,item) {
  const fact = (name,value) => value && h("div","",h("dt","",name),h("dd","",value))
  const chips = (name,list) => list?.length ? fact(name,h("div","lib-chips",list.map(v => h("span","",v)))) : null
  return h("div","lib-summary",
    h("div","lib-identity",marker(item),h("strong","",item.name)),
    item.description && hint(item.description),
    h("dl","lib-properties",
      fact(item.imported ? "使用项目" : "所属项目", projectName(board,item.projectId)),
      item.kind === "bot" && fact("所有者",owner(board,item)),
      item.personal && fact("调用范围","仅所有者"),
      ["skill","localSkill","bot"].includes(item.kind) && fact("版本",version(item)),
      item.kind === "runtime" ? fact("执行端",harnesses(item)) : fact("运行时",runtime(item)),
      item.kind === "bot" && fact("模型",item.modelId || "执行端默认"),
      chips("Skill",item.skills), chips("MCP",item.mcp), chips("工具",item.tools)))
}

// Only catalog entries visible to this user participate in these dialogs.
// A changed permission, source version or destination invalidates an open confirmation.
function watchEntry(board,item) {
  const row=find(board,item)
  if (!row) return null
  const {online, ...settings}=row
  return [settings,board.library.managers,board.projects.map(p=>[p.id,p.name])]
}

function authorize(ctx,item) {
  const board=ctx.board
  const options=targets(board,item)
  if (!item.canShare || !options.length) return
  const data={ projectId:item.projectId, kind:item.kind, id:item.id, deviceId:item.deviceId ?? null, revision:item.revision }
  const to=picker("目标项目","targetId",[["","选择可管理的项目"],...options.map(p=>[p.id,p.name])],"",options.length>6)
  const confirm=submit("确认授权","check")
  confirm.id="library-confirm-grant"
  confirm.disabled=true
  to.onchange=()=>{confirm.disabled=!to.lastChild.value}
  const save=receipt()
  const policy={
    bot:(item.personal ? "仅你可调用这个私有智能体，仍需目标项目派工权限。" : "目标项目有派工权限的成员可以调用这个智能体。")+
      "随附的运行时、Skill 和 MCP 仅供它使用。修改源智能体后需重新授权。",
    runtime:"只授权运行时。要使用本地 Skill 或 MCP，需要单独授权。",
    localSkill:"同时授权关联的运行时。目标项目可以为智能体配置此版本的本地 Skill。",
    skill:"目标项目获得只读版本。后续修改不会自动替换已授权的内容。",
    mcp:"同时授权关联的运行时和上面列出的整组工具。请核对工具可访问的数据和服务。",
  }
  ctx.dialog({title:"授权到项目",eyebrow:kinds[item.kind][0],className:"lib-modal",
    fields:[summary(board,item),to,h("div","lib-scope",icon("lock"),
      h("div","",h("p","",policy[item.kind]),hint("项目之间隔离会话和工作目录。授权不包含源项目的 Git 仓库。")))],
    actions:[confirm], watch: next=>watchEntry(next,item),
    onSubmit:form=>{
      const targetId=form.get("targetId")
      if (!options.some(p=>p.id===targetId)) throw Error("请选择目标项目。")
      return {...save("/library/grant",{...data,targetId}),success:"已授权给「"+projectName(board,targetId)+"」"}
    }})
}

function revoke(ctx,item,grant) {
  const save=receipt()
  const confirm=submit("撤销授权",null,"","danger")
  confirm.id="library-confirm-revoke"
  ctx.dialog({title:"撤销项目授权",eyebrow:kinds[item.kind][0],className:"lib-modal",
    fields:[h("div","lib-identity",marker(item),h("strong","",item.name)),
      h("p","","「"+projectName(ctx.board,grant.projectId)+"」将失去这项授权。请先核对依赖它的智能体和工作流。")],
    actions:[confirm],watch: next=>watchEntry(next,item),
    onSubmit:()=>({...save("/library/revoke",{grantId:grant.id}),success:"已撤销项目授权"})})
}

function detail(ctx,item) {
  const board=ctx.board
  const eligible=item.canShare && !item.imported
  const available=eligible && targets(board,item).length>0
  const projectRows=grants(item).map(grant=>h("div","lib-project",icon("folder"),
    h("span","grow",projectName(board,grant.projectId)),
    item.kind==="skill" && grant.revision && h("span","hint","固定 v"+grant.revision),
    !item.imported && grant.targetResourceId && h("button",{
      type:"button",className:"light","data-open-project":grant.projectId,
      "aria-label":"在「"+projectName(board,grant.projectId)+"」中打开",
      onclick:()=>ctx.libraryOpen({kind:item.kind,projectId:grant.projectId,
        id:grant.targetResourceId,deviceId:grant.targetDeviceId}),
    },"打开",icon("arrow")),
    grant.canRevoke && h("button",{type:"button",className:"quiet","data-revoke":grant.id,
      onclick:()=>revoke(ctx,item,grant)},"撤销授权")))
  ctx.dialog({title:kinds[item.kind][0]+"详情",eyebrow:"团队资源",drawer:true,className:"lib-modal",
    fields:[summary(board,item),
      h("section","lib-grants",h("h3","","项目授权"),projectRows.length ? projectRows :
        hint(item.imported ? "此资源由其他项目授权，无法再次授权。" : "暂无其他项目的授权记录。")),
      item.problem ? hint(item.problem) : eligible && !available && !projectRows.length &&
        hint("需要同时管理来源项目和目标项目才能授权。")],
    actions:[button(item.imported ? "在项目中查看":"打开来源项目","arrow",()=>ctx.libraryOpen(item),"light","library-open"),
      available && button("授权到项目","plus",()=>authorize(ctx,item),"primary","library-grant")],
    watch:next=>watchEntry(next,item),
    live:fresh=>{
      const latest=find(fresh.board,item)
      if (latest) return detail(fresh,latest)
      fresh.closeModal()
      fresh.toast("资源或访问权限已变化。")
    }})
}

function state(item) {
  const draft=item.kind==="bot" && !item.deviceId
  return h("span",{className:"lib-state","data-online":!draft && !!item.online},
    draft ? "草稿" : item.online ? "在线" : "离线")
}

function columns(board,kind) {
  const name=[kinds[kind][0],item=>h("span","lib-identity",marker(item),h("strong","truncate",item.name))]
  const extras={
    bot:[["状态",state],["所有者",item=>owner(board,item)],["运行时",item=>runtime(item)],["模型",item=>item.modelId || "默认"]],
    runtime:[["状态",state],["执行端",harnesses]],
    skill:[["来源",item=>item.kind==="localSkill" ? item.deviceName : "项目"],["版本",version]],
    mcp:[["运行时",item=>item.deviceName],["工具",item=>item.tools?.join("、")]],
  }
  return [name,...extras[kind],["项目",item=>h("span","lib-origin",
    h("span","truncate",projectName(board,item.projectId)),
    item.imported ? h("small","","已授权") : grants(item).length>0 && h("small","","+"+grants(item).length))]]
}

function tableRow(ctx,item,cols) {
  const open=()=>detail(ctx,item)
  const props={"data-kind":item.kind,"data-project":item.projectId,"data-id":item.id,"data-device":item.deviceId,
    className:"library-item",onclick:open}
  const cells=cols.map(([label,value],index)=>{
    const node=value(item)
    const cell=h("td","",index ? node || "—" : button(node,null,null,"lib-open"))
    cell.title=cell.textContent
    return cell
  })
  const share=item.canShare && !item.imported && targets(ctx.board,item).length>0
  const action=share ? tool("授权到项目","plus",event=>{event.stopPropagation();authorize(ctx,item)}) : tool("查看详情","right",null)
  action.dataset.action=share ? "grant":"open"
  return h("tr",props,cells,h("td","lib-action",action))
}

function introduction(ctx,kind) {
  const [title,glyph,create,help]=kinds[kind]
  const mine=ctx.tab==="myAgents"
  const manager=ctx.board.library.managers.length>0
  return h("div","lib-intro",h("div","lib-icon",icon(glyph)),
    h("h2","",mine ? "你还没有创建智能体" : "还没有"+title),
    hint(manager ? help : ctx.board.projects.length ? "请联系项目管理员添加资源或为项目授权。" : "先创建项目，再为团队添加资源。"),
    manager && button(create,"plus",()=>ctx.libraryCreate(kind),"primary"),
    !ctx.board.projects.length && button("新建项目","plus",ctx.newProject,"primary"))
}

export function libraryPage(ctx,topbar) {
  const {board,tab,filters}=ctx
  const kind=byTab[tab]
  const [title,,create]=kinds[kind]
  const all=board.library.items.filter(item=>
    (item.kind===kind || (kind==="skill" && item.kind==="localSkill")) &&
    (tab!=="myAgents" || item.ownerId===board.user.id))
  const state=(filters.library??={})[tab]??={term:"",project:""}
  if (state.project && !board.projects.some(p=>p.id===state.project)) state.project=""
  const input=h("input",{type:"search",name:"librarySearch",id:"library-search",value:state.term,
    placeholder:"搜索"+title,"aria-label":"搜索"+title})
  const scope=picker("筛选项目","project",[["","全部项目"],...board.projects.map(p=>[p.id,p.name])],
    state.project,board.projects.length>6)
  scope.classList.add("lib-filter")
  const count=h("span",{className:"lib-count","aria-live":"polite"})
  if (all.length) topbar.append(scope,h("label","lib-search",icon("search"),input),count)
  topbar.append(h("span","grow"))
  if (board.library.managers.length) {
    if (kind==="runtime") topbar.append(tool("Client CLI 接入指南","terminal",()=>ctx.libraryCreate("cli"),"library-cli"))
    const add=button(h("span","",create),"plus",()=>ctx.libraryCreate(kind),"primary","library-create")
    add.setAttribute("aria-label",create)
    topbar.append(add)
  }
  if (!all.length) return introduction(ctx,kind)
  const cols=columns(board,kind)
  const body=h("tbody")
  const table=h("table",{className:"lib-table","data-resource":kind,"aria-label":title},
    h("thead","",h("tr","",cols.map(([name])=>h("th",{scope:"col"},name)),h("th",{"aria-label":"操作"}))),body)
  function clear() {
    state.term=state.project=""
    ctx.redraw()
  }
  const noMatch=h("div","lib-empty",icon("search"),hint("没有匹配的"+title),button("清除筛选",null,clear,"light"))
  function draw() {
    const term=state.term.trim().toLocaleLowerCase()
    const rows=all.filter(item=>{
      const projects=[item.projectId,...grants(item).map(g=>g.projectId)]
      if (state.project && !projects.includes(state.project)) return false
      return !term || [item.name,item.description,item.deviceName,item.harness,item.modelId,item.version,
        owner(board,item),harnesses(item),...projects.map(id=>projectName(board,id)),
        ...item.tools??[],...item.skills??[],...item.mcp??[]].join(" ").toLocaleLowerCase().includes(term)
    })
    count.textContent=rows.length.toLocaleString()
    noMatch.hidden=!!rows.length
    body.replaceChildren(...rows.map(item=>tableRow(ctx,item,cols)))
  }
  input.oninput=()=>{state.term=input.value;draw()}
  scope.onchange=()=>{state.project=scope.lastChild.value;draw()}
  draw()
  return h("section","library",table,noMatch)
}
