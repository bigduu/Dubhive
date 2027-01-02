import { agentActivity } from "./agent-activity.js"
import { avatar, button, empty, h, hint, icon, submit, tool } from "./ui.js"
import { picker } from "./triage-picker.js"
import { inventory } from "./harnesses.js"
import { receipt } from "./ticket-edit.js"

const kinds = {
  bot: ["智能体", "bot", "新建智能体", "选择执行环境，设置工作指令，按需授权给项目。"],
  runtime: ["执行环境", "device", "连接设备", "在电脑或服务器上运行 DubHive Client。创建智能体时，可选择这台设备上的 Bamboo、Codex 等执行端。"],
  skill: ["Skill", "skill", "新建 Skill", "编写指引或接入本地 Skill。项目只会收到你授权的版本。"],
  localSkill: ["本地 Skill", "terminal"],
  mcp: ["MCP", "workflow", "接入 MCP", "先在 Client 配置 MCP 和允许调用的工具，再连接设备。"],
}
const spacing = kind => /[A-Z]/.test(kinds[kind][0]) ? " " : ""
const byTab = { agents:"bot", myAgents:"bot", runtimes:"runtime", librarySkills:"skill", mcp:"mcp" }
const projectName = (board, id) => board.projects.find(p => p.id === id)?.name ?? "项目不可见"
const owner = (board, item) => item.ownerId === board.user.id ? "我" :
  item.ownerName || (board.library?.members ?? board.users)?.find(u => u.id === item.ownerId)?.name
const runtime = item => [item.deviceName, item.harness].filter(Boolean).join(" · ")
const harnesses = item => !item.harnesses ? item.harness :
  item.harnesses.filter(h => !h.status || h.status === "ready").map(h => h.name).join("、") || "暂无可用执行端"
const version = item => item.version || "v" + item.revision
const grants = item => item?.grants ?? []
const find = (board,item) => item.fromQueue ? queueAgent(board,item.id) :
  board.library?.items.find(r=>r.resourceId===item.resourceId)
const deviceFor = (board,item) => item.canEdit && item.kind==="runtime" && board.library.devices.find(d=>d.id===item.id)
const needsDevice = item => ["localSkill","mcp"].includes(item.kind)
const prerequisite = (board,item) => needsDevice(item) &&
  board.library.items.find(row=>row.kind==="runtime" && row.id===item.deviceId && row.canEdit)
function targets(board,item) {
  const runtime=prerequisite(board,item)
  return board.projects.filter(p=>board.library.managers.includes(p.id) &&
    (!item.allowedProjects || item.allowedProjects.includes(p.id)) &&
    (!needsDevice(item) || grants(runtime).some(g=>g.projectId===p.id)) &&
    !grants(item).some(g=>g.projectId===p.id))
}

function marker(item) {
  return item.kind === "bot" ? avatar(item) : h("span","lib-icon",icon(kinds[item.kind][1]))
}

function summary(board,item) {
  const fact = (name,value) => value && h("div","",h("dt","",name),h("dd","",value))
  const access = item.canEdit && item.kind==="bot" && board.library.bots.find(b=>b.id===item.id)?.access
  const scope = access?.mode==="members" ? ["所有者", ...access.memberIds.map(id=>(board.library.members ?? board.users).find(u=>u.id===id)?.name || "不可用成员")].join("、") :
    item.personal ? "仅所有者" : access ? "全部派工成员" : ""
  const chips = (name,list) => list?.length ? fact(name,h("div","lib-chips",list.map(v => h("span","",v)))) : null
  return h("div","lib-summary",
    h("div","lib-identity",marker(item),h("strong","",item.name)),
    item.description && hint(item.description),
    h("dl","lib-properties",
      fact("所有者",owner(board,item)),
      fact("调用范围",scope),
      item.allowedProjects && fact("可授权范围",item.allowedProjects.map(id=>projectName(board,id)).join("、")),
      ["skill","localSkill","bot"].includes(item.kind) && fact("版本",version(item)),
      item.kind === "runtime" ? fact("可用执行端",harnesses(item)) : fact("执行环境",runtime(item)),
      item.kind === "bot" && item.canEdit && fact("模型",item.modelId || "执行端默认"),
      item.kind === "bot" && item.canInvoke && [fact("状态",state(item)),
        fact("工作空间派工",item.workspaceShared ? "已授权" : "仅自己")],
      item.kind === "bot" && item.canEdit && fact("工作空间派工",item.workspaceShared ? "按调用范围共享" : "仅自己"),
      item.kind === "bot" && (item.canEdit || item.allowChat || item.canInvoke) && fact("无项目对话", item.allowChat ? "按调用范围共享" : "仅所有者"),
      chips("Skill",item.skills), chips("MCP",item.mcp), chips("工具",item.tools)))
}

// Only catalog entries visible to this user participate in these dialogs.
// A changed permission, source version or destination invalidates an open confirmation.
function watchEntry(board,item) {
  const row=find(board,item)
  if (!row) return null
  if (row.canInvoke) return row
  const {online, ...settings}=row
  return [settings,deviceFor(board,row)?.refreshId,grants(prerequisite(board,row)),board.library.managers,board.projects.map(p=>[p.id,p.name])]
}

function authorize(ctx,item) {
  const board=ctx.board
  const options=targets(board,item)
  if (!item.canShare || !options.length) return
  const data={resourceId:item.resourceId,revision:item.revision}
  const to=picker("目标项目","targetId",[["","选择可管理的项目"],...options.map(p=>[p.id,p.name])],"",options.length>6)
  const confirm=submit("确认授权","check")
  confirm.id="library-confirm-grant"
  confirm.disabled=true
  to.onchange=()=>{confirm.disabled=!to.lastChild.value}
  const save=receipt()
  const policy={
    bot:"调用者须满足智能体调用权限和目标项目派工权限。"+(item.localOnly ? "仅可使用当前项目已直连的设备。" : "随附的执行环境、Skill 和 MCP 仅供它使用。")+"修改配置或调用范围后需重新授权。单独调整工作空间派工不影响项目授权。",
    runtime:"授权后，项目可在这台设备上执行任务。本地 Skill 和 MCP 需单独授权。",
    localSkill:"仅列出已获设备授权的项目。目标项目可以为智能体配置此版本的本地 Skill。",
    skill:"目标项目获得只读版本。后续修改不会自动替换已授权的内容。",
    mcp:"仅列出已获设备授权的项目。将开放上面列出的整组工具。请核对工具可访问的数据和服务。",
  }
  ctx.dialog({title:"授权到项目",eyebrow:kinds[item.kind][0],className:"lib-modal",
    fields:[summary(board,item),to,h("div","lib-scope",icon("lock"),
      h("div","",h("p","",policy[item.kind]),hint(item.localOnly ? "不会向其他项目开放会话、工作目录或 Git 仓库。" : "项目之间隔离会话和工作目录。授权不包含 Git 仓库，可在项目中单独绑定。")))],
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
      h("p","","「"+projectName(ctx.board,grant.projectId)+"」将失去这项授权。请先核对依赖它的智能体和工作流。"),
      item.kind==="runtime" && hint("此项目在该设备上的本地 Skill 和 MCP 授权会同时撤销。")],
    actions:[confirm],watch: next=>watchEntry(next,item),
    onSubmit:()=>({...save("/library/revoke",{grantId:grant.id}),success:"已撤销项目授权"})})
}

export function showResource(ctx,kind,id,grant=false) {
  const item=ctx.board.library?.items.find(row=>row.kind===kind && row.id===id && row.canEdit)
  if (!item) return ctx.toast("资源或访问权限已变化，请刷新目录。")
  if (grant && item.canShare && targets(ctx.board,item).length) return authorize(ctx,item)
  detail(ctx,item)
}

// Ticket details use the queue's detached runtime projection. They never
// fetch a project or open the owner's editor just to look up an agent.
function queueAgent(board,id) {
  if (board.scope!=="workspace" || board.projectId!==null || board.user.guest) return
  const agent=board.bots?.find(b=>b.id===id && b.canInvoke)
  if (!agent) return
  const device=board.devices.find(d=>d.id===agent.deviceId)
  if (!device) return
  const harness=device.harnesses?.find(h=>h.id===(agent.harnessId ?? device.defaultHarnessId))
  return {kind:"bot",id,name:agent.name,description:agent.description,revision:agent.revision,
    ownerId:agent.ownerId,ownerName:agent.ownerName,deviceName:device.name,harness:harness?.name ?? device.harness,
    online:device.online,allowChat:agent.allowChat,workspaceShared:agent.workspaceShared,canInvoke:true,fromQueue:true}
}

export function showWorkspaceAgent(ctx,id) {
  const item=ctx.board.library?.items.find(row=>row.kind==="bot" && row.id===id && (row.canEdit || row.canInvoke)) ??
    queueAgent(ctx.board,id)
  if (!item) {
    ctx.toast("智能体不可用或调用权限已变化。")
    return false
  }
  if (byTab[ctx.tab]==="bot") openAgent(ctx,item)
  else detail(ctx,item)
  return true
}

function disconnect(ctx,item) {
  const save=receipt()
  ctx.dialog({title:"断开设备连接",eyebrow:"工作空间",
    fields:[h("strong","",item.name),hint("依赖这台设备的智能体和项目将无法再使用它。在执行机器上核对已启动的任务，重新连接需再次配对。")],
    actions:[submit("断开连接",null,"","danger")],watch:next=>watchEntry(next,item),
    onSubmit:()=>({...save("/library/devices/"+encodeURIComponent(item.id)+"/revoke",{}),success:"已断开设备连接"})})
}

function configuration(ctx,item,device) {
  const {library}=ctx.board
  if (device && !device.revoked) return h("section","lib-config",
    inventory(device),hint("工作区 · "+device.workspace),
    !device.legacyGit && hint("需要处理代码任务时，先授权给项目，再从下方项目授权进入 Git 仓库设置。"),
    h("div","row",device.harnesses && (!device.supportsRefresh ? hint("升级 Client 后可远程刷新。") :
      device.refreshId ? hint("等待 Client 空闲时刷新。") : submit("重新发现执行端","refresh","","light")),
      button("断开连接",null,()=>disconnect(ctx,item),"quiet","library-disconnect")))
  const bot=item.kind==="bot" && library.bots.find(row=>row.id===item.id)
  const skill=item.kind==="skill" ? library.projectSkills.find(row=>row.id===item.id) : null
  const text=bot?.instructions || skill?.versions.find(v=>v.revision===item.revision)?.text
  if (text) return h("details","lib-preview",h("summary","",bot ? "工作指令":"指引正文"),h("pre","",text))
}

function memberAccess(ctx,item) {
  if (!item.recipients) return
  const {board}=ctx
  const runtime=prerequisite(board,item)
  const options=board.library.members.filter(u=>u.id!==board.user.id && !u.disabled &&
    !item.recipients.some(r=>r.member===u.id) && (!runtime || runtime.recipients.some(r=>r.member===u.id)))
  function change(grant) {
    const save=receipt()
    const member=!grant && picker("工作空间成员","member",[["","选择成员"],...options.map(u=>[u.id,u.name])],"",options.length>6)
    const confirm=submit(grant?"撤销使用权":"确认授权","check","",grant?"danger":"primary")
    if (member) {
      confirm.disabled=true
      member.onchange=()=>{confirm.disabled=!member.lastChild.value}
    }
    ctx.dialog({title:grant?"撤销使用权":"授予成员使用权",eyebrow:kinds[item.kind][0],
      fields:[h("strong","",item.name),member,grant ? hint("「"+grant.name+"」依赖此项的智能体将停止运行，已授权的项目不受影响。"+
        (item.kind==="runtime"?"此成员在此设备上的本地 Skill 和 MCP 使用权也会撤销。":"")) :
        h("div","lib-scope",icon("lock"),h("div","",
          h("p","","成员可以将它绑定到自己的智能体，不能编辑或转授给其他人或项目。"),
          hint(item.kind==="runtime"?"成员可以在此机器上运行任务。请确认本机工具、账号和模型可用范围。本地 Skill 和 MCP 需分别授权。":
            item.kind==="skill"?"仅允许使用当前版本 v"+item.revision+"，后续更新不会自动同步。":
            item.kind==="mcp"?"授权整组工具，请确认其可访问的服务和数据。":"仅授权当前设备上的指定版本。")))],
      actions:[confirm],watch:next=>watchEntry(next,item),
      onSubmit:()=>({...save(grant?"/library/unuse":"/library/use",{resourceId:item.resourceId,revision:item.revision,
        member:grant?grant.member:member.lastChild.value,...(grant && {grantId:grant.id})}),
        success:grant?"已撤销成员使用权":"已授予成员使用权",reopen:fresh=>showResource(fresh,item.kind,item.id)})})
  }
  return h("section","lib-grants",h("div","row",h("h3","grow","成员使用权"),
    !!options.length && !item.localOnly && item.canShare && button("授予使用权","plus",()=>change(),"light","library-member-use")),
    item.recipients.map(r=>h("div","lib-project",icon("person"),h("span","grow",r.name),
      item.kind==="skill" && hint("固定 v"+r.revision),button("撤销使用权",null,()=>change(r),"quiet"))),
    !options.length && !item.recipients.length && hint(runtime?"请先为成员授权此设备。":"暂无其他可授权成员。"))
}

function detail(ctx,item) {
  const board=ctx.board
  const eligible=item.canShare
  const device=deviceFor(board,item)
  const runtime=prerequisite(board,item)
  const needsRuntime=eligible && runtime && targets(board,runtime).length>0
  const refresh=device && !device.revoked && device.supportsRefresh && !device.refreshId
  const save=receipt()
  const available=eligible && targets(board,item).length>0
  const projectRows=grants(item).map(grant=>h("div","lib-project",icon("folder"),
    h("span","grow",projectName(board,grant.projectId)),
    item.kind==="skill" && grant.revision && h("span","hint","固定 v"+grant.revision),
    ["runtime","bot"].includes(item.kind) && board.library.managers.includes(grant.projectId) &&
      h("button",{type:"button",className:"quiet","data-git-project":grant.projectId,
        "aria-label":"配置「"+projectName(board,grant.projectId)+"」的 Git 仓库",
        onclick:()=>{ctx.closeModal();ctx.activate(grant.projectId,"repositories")}},icon("git"),"仓库"),
    grant.targetResourceId && h("button",{
      type:"button",className:"light","data-open-project":grant.projectId,
      "aria-label":"在「"+projectName(board,grant.projectId)+"」中打开",
      onclick:()=>ctx.libraryOpen({kind:item.kind,projectId:grant.projectId,
        id:grant.targetResourceId,deviceId:grant.targetDeviceId}),
    },"打开",icon("arrow")),
    grant.canRevoke && h("button",{type:"button",className:"quiet","data-revoke":grant.id,
      onclick:()=>revoke(ctx,item,grant)},"撤销授权")))
  const actions=[
    item.kind==="bot" && (item.allowChat || (item.canEdit && board.library.devices.find(d=>d.id===item.deviceId)?.sharedProjects)) &&
      button("开始对话","chat",()=>personalChat(ctx,item),"light","library-chat"),
    item.canEdit && ["bot","skill"].includes(item.kind) &&
      button("编辑","edit",()=>ctx.libraryCreate(item.kind,item),"light","library-edit"),
    item.canInvoke && !item.fromQueue && board.scope==="workspace" && ctx.can("dispatch") &&
      button("新建工单","plus",()=>ctx.createTicketForAgent(item.id),"primary","library-create-ticket"),
    (device && !device.revoked || item.borrowed && item.kind==="runtime") && button("新建智能体","bot",()=>ctx.libraryCreate("bot",item),"light","library-bot"),
    needsRuntime && button("授权设备","device",()=>authorize(ctx,runtime),"light","library-prerequisite"),
    eligible && !board.projects.length && button("新建项目","plus",ctx.newProject,"primary"),
    available && button("授权到项目","plus",()=>authorize(ctx,item),"primary","library-grant"),
  ].filter(Boolean)
  ctx.dialog({title:kinds[item.kind][0]+spacing(item.kind)+"详情",eyebrow:"工作空间",drawer:true,className:"lib-modal",
    fields:[summary(board,item),item.canEdit && configuration(ctx,item,device),memberAccess(ctx,item),
      item.canInvoke && h("div","lib-scope",icon("lock"),
        hint(item.ownerId===board.user.id ? "前往团队智能体管理配置与项目授权。" :
          "你可以在工作空间派工。智能体的配置和共享设置由所有者管理。")),
      (!item.canInvoke && !item.borrowed || projectRows.length>0) && h("section","lib-grants",h("h3","",item.canInvoke ? "可见的项目授权" : "项目授权"),projectRows.length ? projectRows :
        hint("尚未授权。创建资源不会自动开放给项目。")),
      item.problem ? hint(item.problem) : eligible && board.projects.length>0 && !board.library.managers.length ?
        hint("有可管理的项目后，即可在这里授权。") :
        needsRuntime && hint("先把「"+runtime.name+"」授权给目标项目，再单独授权这项能力。")],
    actions,watch:next=>watchEntry(next,item),
    onSubmit:refresh ? ()=>({...save("/library/devices/"+encodeURIComponent(item.id)+"/refresh",{}),
      success:"已请求刷新，Client 将在空闲时重新检测。",reopen:fresh=>showResource(fresh,item.kind,item.id)}) : null,
    live:fresh=>{
      const latest=find(fresh.board,item)
      if (latest) return detail(fresh,latest)
      fresh.closeModal()
      fresh.toast("资源或访问权限已变化。")
    }})
}

function state(item) {
  const draft=item.kind==="bot" && !item.deviceId && !item.canInvoke && !item.allowChat
  return h("span",{className:"lib-state","data-online":!draft && !!item.online},
    draft ? "待绑定" : item.online ? "在线" : "离线")
}

function columns(board,kind) {
  const name=[kind==="runtime" ? "设备" : kinds[kind][0],item=>h("span","lib-identity",marker(item),h("strong","truncate",item.name))]
  const extras={
    bot:[["状态",state],["所有者",item=>owner(board,item)],["执行环境",item=>runtime(item)],["模型",item=>item.canEdit ? item.modelId || "默认" : null]],
    runtime:[["状态",state],["可用执行端",harnesses]],
    skill:[["来源",item=>item.kind==="localSkill" ? item.deviceName : "工作空间"],["版本",version]],
    mcp:[["设备",item=>item.deviceName],["工具",item=>item.tools?.join("、")]],
  }
  return [name,...extras[kind],[kind==="bot" ? "使用范围" : "授权项目",item=>item.borrowed ? "已获使用权" : item.workspaceShared || item.allowChat ? h("span","lib-origin",item.workspaceShared ? "工作空间" : "个人对话",
    grants(item).length>0 && h("small","", "+" + grants(item).length + " 项目")) : grants(item).length ? h("span","lib-origin",
    h("span","truncate",projectName(board,item.grants[0].projectId)),
    item.grants.length>1 && h("small","","+"+(item.grants.length-1))) : h("span","hint",kind==="bot" ? "仅自己" : "尚未授权")]]
}

export function openAgent(ctx,item,event) {
  const view=ctx.tab==="myAgents" ? "myAgents" : "agents"
  const url=new URL(location.href)
  url.search=new URLSearchParams({view,agent:item.resourceId})
  if (event?.metaKey || event?.ctrlKey) return window.open(url,"_blank","noopener")
  ctx.closeModal()
  ctx.visit(url,{fromAgents:true})
  return ctx.navigate(view,false)
}

export function personalChat(ctx,item) {
  ctx.filters.startConversation={id:item.id,revision:item.revision}
  ctx.navigate("personal")
}

function agentProfile(ctx,topbar,item) {
  const {board:b}=ctx
  const back=()=>history.state?.fromAgents ? history.back() : ctx.navigate(ctx.tab)
  topbar.append(tool("返回智能体列表","back",back,"workspace-agent-back"))
  if (!item) return empty("lock","智能体不可用","资源或你的访问权限已变化。",button("返回列表","back",back,"light"))
  document.title=item.name+" · 智能体 · Dubhive"
  const bot=item.canEdit && b.library.bots.find(row=>row.id===item.id)
  const runnable=!item.imported && b.library.runnable.includes(item.id)
  const talk=item.allowChat || (bot && b.library.devices.some(d=>d.id===item.deviceId && d.sharedProjects))
  const edit=()=>ctx.libraryCreate("bot",item)
  const settings=()=>detail(ctx,item)
  const grant=item.canShare && targets(b,item).length
  const visible=item.grants
  topbar.append(h("strong","truncate",item.name),h("span","grow"))
  if (talk) topbar.append(tool("开始对话","chat",()=>personalChat(ctx,item),"profile-chat"))
  if (bot) topbar.append(tool("编辑智能体","edit",edit,"profile-edit"))
  if (runnable && ctx.can("dispatch")) topbar.append(button("新建工单","plus",()=>ctx.createTicketForAgent(item.id),"primary","profile-create-ticket"))
  const fact=(label,value)=>value && h("div","",h("dt","",label),h("dd","",value))
  const access=bot?.access?.mode==="members"?"指定成员":bot?.access?.mode==="private"?"仅自己":"全部派工成员"
  const group=(title,items)=>h("section","agent-part",h("h3","row",h("span","grow",title+" · "+items.length),
    button("管理","edit",()=>ctx.libraryCreate("bot",item,title==="MCP"?"mcp":"skills"),"quiet")),items.length ? h("div","agent-chips",items.map(t=>h("span","",t))) : hint("尚未配置 "+title))
  return h("article",{id:"agent-detail",className:"workspace-agent","data-agent-id":item.resourceId},
    h("div","agent-split",
      h("div","agent-main",
        h("header","agent-identity",avatar(item),h("div","grow",h("h1","",item.name),item.description && h("p","",item.description))),
        agentActivity(ctx,item.resourceId,item.activity ?? []),
        bot && [h("section","agent-part",h("h3","row",h("span","grow","工作指令"),button("编辑","edit",()=>ctx.libraryCreate("bot",item,"instructions"),"quiet")),
          h("p","prose agent-instructions",bot.instructions)),
          group("Skills",item.skills),group("MCP",item.mcp)],
        !bot && hint(item.imported?"这项智能体仅限授权项目使用。":"可用范围由智能体所有者管理。")),
      h("aside","agent-meta",
        h("section","agent-part",h("h3","","属性"),h("dl","",
          fact("状态",state(item)),fact("所有者",owner(b,item)),fact("设备",item.deviceName),
          fact("执行端",item.harness),bot && fact("模型",item.modelId || "执行端默认"),
          bot && fact("调用范围",access),!item.imported && fact("无项目派工",runnable ? "可使用" : "不可用"),
          bot && fact("版本",version(item))),item.problem && hint(item.problem)),
        bot && button("全部设置","display",edit,"agent-setting"),
        (bot || visible.length>0) && h("section","agent-part agent-grant-list",
          h("h3","row",h("span","grow","项目授权 · "+visible.length),grant>0 && tool("授权到项目","plus",()=>authorize(ctx,item),"profile-grant")),
          !visible.length && hint("尚未授权给项目。"),
          visible.map(g=>h("button",{type:"button",className:"agent-resource","data-open-project":g.projectId,
            onclick:()=>ctx.libraryOpen({kind:"bot",projectId:g.projectId,id:g.targetResourceId})},
            icon("folder"),h("span","truncate grow",projectName(b,g.projectId)),icon("right"))),
          button(bot || visible.some(g=>g.canRevoke) ? "管理授权" : "查看授权","lock",settings,"quiet","agent-grants")))))
}

function tableRow(ctx,item,cols) {
  const open=event=>item.kind==="bot" ? openAgent(ctx,item,event) : detail(ctx,item)
  const props={"data-kind":item.kind,"data-resource-id":item.resourceId,"data-id":item.id,"data-device":item.deviceId,
    className:"library-item",onclick:open}
  const cells=cols.map(([label,value],index)=>{
    const node=value(item)
    const cell=h("td","",index ? node || "—" : button(node,null,null,"lib-open"))
    cell.title=cell.textContent
    return cell
  })
  const share=item.canShare && targets(ctx.board,item).length>0
  const action=share ? tool("授权到项目","plus",event=>{event.stopPropagation();authorize(ctx,item)}) : tool("查看详情","right",null)
  action.dataset.action=share ? "grant":"open"
  return h("tr",props,cells,h("td","lib-action",action))
}

function introduction(ctx,kind,add) {
  const [title,glyph,,help]=kinds[kind]
  const mine=ctx.tab==="myAgents"
  return h("div","lib-intro",h("div","lib-icon",icon(glyph)),
    h("h2","",mine ? "你还没有创建智能体" : "还没有"+spacing(kind)+title),
    hint(add ? help : "请联系资源所有者为项目授权。"),add)
}

export function libraryPage(ctx,topbar) {
  const {board,tab,filters}=ctx
  const kind=byTab[tab]
  const [title,,create]=kinds[kind]
  const all=board.library.items.filter(item=>
    (item.kind===kind || (kind==="skill" && item.kind==="localSkill")) &&
    (tab!=="myAgents" || item.ownerId===board.user.id))
  const agent=new URL(location.href).searchParams.get("agent")
  if (kind==="bot" && agent) return agentProfile(ctx,topbar,all.find(item=>item.resourceId===agent))
  const state=(filters.library??={})[tab]??={term:"",project:""}
  if (state.project && !board.projects.some(p=>p.id===state.project)) state.project=""
  const input=h("input",{type:"search",name:"librarySearch",id:"library-search",value:state.term,
    placeholder:"搜索"+title,"aria-label":"搜索"+title})
  const scope=picker("筛选项目","project",[["","全部项目"],...board.projects.map(p=>[p.id,p.name])],
    state.project,board.projects.length>6)
  scope.classList.add("lib-filter")
  const count=h("span",{className:"lib-count","aria-live":"polite"})
  if (all.length && board.projects.length) topbar.append(scope)
  if (all.length) topbar.append(h("label","lib-search",icon("search"),input),count)
  topbar.append(h("span","grow"))
  let add
  if (board.library.canCreate) {
    if (kind==="skill") topbar.append(tool("导入 SKILL.md 或版本包","download",()=>ctx.libraryCreate("import"),"library-import"))
    if (kind==="runtime") topbar.append(button("接入指南","terminal",()=>ctx.libraryCreate("cli"),"quiet","library-cli"))
    add=button(h("span","",create),"plus",()=>ctx.libraryCreate(kind),"primary","library-create")
    add.setAttribute("aria-label",create)
    if (all.length) topbar.append(add)
  }
  if (!all.length) return introduction(ctx,kind,add)
  const cols=columns(board,kind)
  const body=h("tbody")
  const table=h("table",{className:"lib-table","data-resource":kind,"aria-label":title},
    h("thead","",h("tr","",cols.map(([name])=>h("th",{scope:"col"},name)),h("th",{"aria-label":"操作"}))),body)
  function clear() {
    state.term=state.project=""
    ctx.redraw()
  }
  const noMatch=h("div","lib-empty",icon("search"),hint("没有匹配的"+spacing(kind)+title),button("清除筛选",null,clear,"light"))
  function draw() {
    const term=state.term.trim().toLocaleLowerCase()
    const rows=all.filter(item=>{
      const projects=grants(item).map(g=>g.projectId)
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
  return h("section","library",
    kind==="runtime" && h("p","lib-runtime-note","设备上的 DubHive Client 接收任务，调用智能体选定的执行端（如 Bamboo 或 Codex）。项目需授权后才能使用。"),
    table,noMatch)
}
