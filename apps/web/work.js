import { workspaceTicket } from "./ticket-entry.js"
import { badge, button, empty, h, icon, stamp, tool } from "./ui.js"
import { liveCard } from "./live.js"
import { laneControls } from "./columns.js"
import { swimBoard, swimControl } from "./swimlanes.js"
import { collectionPage } from "./view-toolbar.js"
import { sections, ticketColumns } from "./view-model.js"
import { peek, tableView, tags, workRows } from "./view-table.js"
import { gantt } from "./view-gantt.js"
import { movable } from "./dnd.js"
import { attributes, phases } from "./ticket-display.js"
import { intakeControls } from "./control.js"
import { detail, ticketState, latest } from "./ticket-actions.js"

function ticketCard(ctx, item) {
  const { board:b, view:{ model:m,value:v } }=ctx
  const show=key=>v.props.includes(key)
  const last=m.local?latest(b,item):null
  const issue=last && ["rework","failed","unknown","cancelled","stopped","resolved"].includes(last.status)
  const metadata = { ...item, priority:show("priority")?item.priority:"none",
    dueDate:show("dueDate")?item.dueDate:null, assigneeName:show("assignee")?item.assigneeName:null }
  const agent=last?.kind==="human" && last.submitterId===item.assigneeId?"人工交付":
    last?[last.botName,last.harnessId && last.harness].filter(Boolean).join(" · "):item.botName
  const tag=(glyph,name,extra="")=>h("div","tag "+extra,icon(glyph),h("span","truncate",name))
  return h("button",{className:"ticket",type:"button","data-ticket":item.id,
    onclick:e=>ctx.openTicket(item,ctx.tab,e)},
    h("div","ticket-top",h("code","",item.code), (v.mode==="board" && v.boardGroup!=="status")
      ? h("span","hint",item.status==="backlog"?item.columnName:ticketState(b,item)) : badge(ticketState(b,item),item.status)),
    h("strong","",item.title),
    show("description") && item.description && h("p","card-description",item.description),
    attributes(metadata),
    show("startDate") && item.startDate && tag("calendar",item.startDate+" 开始"),
    show("labels") && tags(item),
    show("childCount") && item.childCount>0 && tag("stack","子工单 "+item.childAccepted+" / "+item.childCount),
    show("project") && tag("folder",item.project,"project-tag"),
    show("workflow") && (last?.workflow || item.workflowName) &&
      tag(item.humanStage?"person":"workflow",item.humanStage ? item.humanStage+" · "+item.handlerName :
        [item.workflowName || last?.workflow?.name,
          item.workflowStage && ["running","scheduled","queued"].includes(item.status) && (v.mode!=="board" || v.boardGroup!=="stage") && item.workflowStage]
          .filter(Boolean).join(" · "),"run-tag"),
    m.attributes.map(f=>show(f.id) && item[f.id] && tag("tag",f.name+" · "+item[f.id])),
    show("goal") && item.goalTitle && tag("flag",item.goalTitle),
    issue && h("div","alert-text",[phases[last.status],last.notice || last.note].filter(Boolean).join(" · ")),
    item.status==="scheduled" && h("div","attachment",icon("clock"),stamp(item.runAt)),
    last?.status==="running" && liveCard(last),
    show("bot") && agent && h("div","ticket-meta",icon(last?.kind==="human"?"person":"bot"),
      h("span","truncate",agent),last && !last.workflow && h("span","","第 "+last.generation+" 轮")),
    show("createdAt") && tag("clock",stamp(item.createdAt)))
}

function statusColumns(ctx,items) {
  const {board:b,view:{model:m,value:v}}=ctx
  if (!m.local) return sections(m,items,"status",v.empty).filter(s=>!v.hidden.includes(s.id))
    .map(s=>({id:s.id,name:s.label,cards:s.items,stage:s.id}))
  const ids=new Map(items.map(t=>[t.id,t]))
  const byColumn=new Map()
  for (const t of items) {
    if (!byColumn.has(t.columnId)) byColumn.set(t.columnId,[])
    byColumn.get(t.columnId).push(t)
  }
  const relevant=v.tree.op==="and"?v.tree.nodes.filter(n=>n.key==="column" || n.key==="status"):[]
  const includes=(node,id)=>node.not !== node.values.includes(id)
  const columns = ticketColumns(b,items)
  return columns.filter(c=>!c.hidden && !v.hidden.includes(c.id) && relevant.every(node=>{
    if (node.key==="column") return includes(node,c.id)
    const states=c.stage==="queued"?["queued","scheduled"]:c.stage==="running"?["running","unknown"]:[c.stage]
    return states.some(s=>includes(node,s))
  })).map(c=>({ ...c, cards:v.sort==="manual" && c.stage!=="duplicate" ? b.ticketOrder[c.id].ids.map(id=>ids.get(id)).filter(Boolean) :
    byColumn.get(c.id) || [] })).filter(c=>v.empty || c.cards.length)
}

function ticketBoard(ctx,items) {
  const { model:m,value:v,collapsed }=ctx.view
  const swim=v.mode==="swimlane"
  const status=swim || v.boardGroup==="status"
  const staged=m.local && !swim && v.boardGroup==="stage"
  const controlled=m.local && (status || staged)
  const columns=status?statusColumns(ctx,items):sections(m,items,v.boardGroup,v.boardGroup==="stage" && v.empty).map(s=>({id:s.id,name:s.label,cards:s.items,stage:staged?"workflow":"group"}))
  if (!columns.length || (items.length && !columns.some(c=>c.cards.length))) {
    return empty("board","对应的看板列已隐藏",null,button("切换到列表","list",()=>ctx.view.layout("list")))
  }
  const heading=({id,name,cards,stage})=>h("div","lane-head",h("span","dot"),h("h3",{title:name},name),
    h("span","count",cards.length),controlled && ctx.can("dispatch") && stage==="backlog" &&
      tool("添加工单","plus",()=>workspaceTicket(ctx,ctx.board.projectId,{goalId:ctx.filters.goalId,columnId:id})))
  const preview=(entry,item)=>{
    const wrap = entry.matches(".ticket-wrap") ? entry : h("div","ticket-preview",entry)
    wrap.append(peek(ctx,item))
    return wrap
  }
  const cards=(row,column)=>column.cards.map((item,index)=>preview(controlled && item.status!=="duplicate"?
    movable(ctx,ticketCard(ctx,item),row,column,index,move=>detail(ctx,item.id,move)):ticketCard(ctx,item),item))
  if (swim && m.local) return swimBoard(ctx,columns,heading,cards)
  if (swim) {
    const header=h("div","swim-head swim-grid",columns.map(c=>h("div","lane "+c.stage,heading(c))))
    const rows=sections(m,items,v.rows)
    const cells=rows.map(r=>{
      const key=v.rows+"/"+r.id
      const ids=new Set(r.items.map(t=>t.id))
      const body=h("div",{className:"swim-grid",hidden:collapsed.has(key)},columns.map(c=>{
        const subset=c.cards.filter(t=>ids.has(t.id))
        return h("div",{"data-lane":c.id,className:"lane "+c.stage},subset.map(t=>preview(ticketCard(ctx,t),t)))
      }))
      const toggle=button([h("strong","truncate",r.label),h("small","",r.items.length)],"right",()=>{
        if (body.hidden) collapsed.delete(key)
        else collapsed.add(key)
        body.hidden=!body.hidden
        toggle.setAttribute("aria-expanded",String(!body.hidden))
      },"swim-toggle")
      toggle.setAttribute("aria-expanded",String(!body.hidden))
      return h("section",{"data-swimlane":r.id},toggle,body)
    })
    return h("div","lanes swimlanes",h("div","swim-track",header,cells))
  }
  const grid=h("div",columns.length===1?"lanes single":"lanes",columns.map(c=>
    h("section",{className:"lane "+c.stage,"data-lane":c.id},heading(c),
      c.cards.length?cards(columns,c):h("p","lane-empty","暂无工单"))))
  if (controlled && !staged) laneControls(ctx,grid)
  return grid
}

function emptyWork(ctx) {
  const { model, value, saved } = ctx.view
  const create = (!model.local || ctx.can("dispatch")) && button("新建工单","plus",ctx.newTicket)
  const browse = () => button("查看全部工单","tasks",()=>{
    if (model.tab !== "issues") return ctx.navigate("issues")
    value.base = "issues"
    ctx.redraw()
  })
  if (saved) return empty("filter","这个视图中还没有工单","符合视图条件且你有权限查看的工单会出现在这里。")
  switch (value.base) {
    case "mine":
      return empty("person","没有指派给我的未完成工单","你负责的工单会显示在这里，验收后自动移出。",
        button("查看我创建的工单","new",()=>ctx.navigate("created")))
    case "created":
      return empty("new","你还没有创建工单","在工作空间记录需求，项目和负责人可以稍后再选。",create)
    case "subscribed":
      return empty("bell","还没有订阅工单","打开工单，点击右上角的铃铛即可订阅进展。",browse())
    case "scheduled":
      return empty("clock","没有已预约的工单","派工时勾选「指定时间派工」，在这里查看或取消预约。",browse())
    case "running":
      return empty("bot","没有正在执行的工单","智能体接单后，在这里查看执行进度和会话。",browse())
    case "checks":
      return empty("check","没有待核对的执行","设备离线、等待停止或结果不明的执行会显示在这里。",
        button("查看运行中的工单","bot",()=>ctx.navigate("running")))
    case "unfiled":
      return empty("inbox","还没有无项目工单","可以先记录需求，之后再归入项目。",create)
    case "board":
      return empty("tasks","这个项目还没有工单",null,create)
    default:
      return empty("tasks","还没有工单","输入一段需求即可创建。项目可选，负责人可以留给待分配队列。",create)
  }
}

export function renderWork(ctx,topbar) {
  const {model:m,value:v}=ctx.view
  if (m.local && v.mode==="swimlane") ctx.boardControls.append(swimControl(ctx,ctx.redraw))
  return collectionPage(ctx,topbar || ctx.boardControls,(items,clear,change)=>{
    if (!items.length && clear && (v.term || v.tree.nodes.length || ctx.view.saved)) return empty("search","没有匹配的工单",null,
      button(ctx.view.saved ? "恢复视图筛选" : "清除筛选","refresh",clear))
    if (!items.length && (!m.local || !["board","swimlane"].includes(v.mode))) return emptyWork(ctx)
    if (v.mode==="list") return workRows(ctx,items)
    if (v.mode==="table") return tableView(ctx,items,change)
    if (v.mode==="gantt") return gantt(ctx,items)
    return ticketBoard(ctx,items)
  },m.local && intakeControls(ctx))
}
