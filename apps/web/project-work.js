import { code } from "./ticket-code.js"
import { ticketColumns } from "./view-model.js"
import { button, h, hint, icon } from "./ui.js"
import { projectState, showTickets } from "./project-model.js"

// A compact view of the project's own work. Never use a board query as a
// scratch filter here. Opening a ticket and returning preserves the queue.
export function projectWork(ctx, compact = false) {
  const {board:b,can} = ctx
  const rows = b.workIndex.filter(row=>row.projectId === b.projectId)
  const dispatch = can("dispatch")
  const head = h("header","row",h("strong","","项目工单"),h("small","hint grow",rows.length+" · 成员共享"),
    button("看板","board",()=>showTickets(ctx),"quiet"),
    dispatch && rows.length > 0 && button("新建工单","plus",ctx.newTicket,"quiet"))
  if (!rows.length) return h("section","project-tasks",head,
    h("div","project-blank",icon("tasks"),h("strong","",dispatch ? "创建第一张工单" : "还没有工单"),
      hint(dispatch ? "写下需求即可创建，稍后再安排负责人。" : "项目成员创建工单后会显示在这里。"),
      dispatch && button("新建工单","plus",ctx.newTicket,"light","first-issue")))
  const state = projectState(ctx)
  const input = h("input",{type:"search",name:"projectSearch",placeholder:"搜索编号、标题或负责人",
    "aria-label":"搜索项目工单",value:state.query})
  const list = h("div","project-task-groups")
  const reviews = new Set(b.reviews.filter(r=>r.projectId===b.projectId).map(r=>r.id))
  const filtersFor = {
    all:["全部",()=>true],
    active:["未完成",row=>!["accepted","duplicate"].includes(row.status)],
    review:["待我验收",row=>reviews.has(row.id)],
    triage:["待分配",row=>row.needsTriage],
  }
  const modes = Object.entries(filtersFor).filter(([key])=>
    key==="triage" ? dispatch : key!=="review" || can("review"))
  if (!modes.some(([key])=>key===state.mode)) state.mode="all"
  const controls = modes.map(([key,[text,test]])=>{
    const item = button([text,h("small","",rows.filter(test).length)],null,()=>{
      state.mode=key
      draw()
    },"quiet")
    item.value=key
    return item
  })
  function draw() {
    controls.forEach(el=>el.setAttribute("aria-pressed",String(el.value===state.mode)))
    const q=state.query.trim().toLowerCase()
    const columns = ticketColumns(b,rows)
    const groups = new Map(columns.map(c=>[c.id,[]]))
    for (const row of rows) {
      const owner = row.assigneeName || row.botName || ""
      if (!filtersFor[state.mode][1](row) || ![code(row),row.title,owner].join(" ").toLowerCase().includes(q)) continue
      groups.get(row.columnId)?.push(button([
        h("code","",code(row)),h("span","grow truncate",row.title),
        owner ? h("small","truncate",owner) : h("small","",row.needsTriage ? "待分配" : "未指派")
      ],null,event=>ctx.openTicket(row,ctx.tab,event),"project-task"))
    }
    const match = []
    for (const col of columns) {
      const items = groups.get(col.id)
      if (!items.length) continue
      const group = h("div","task-lines",items)
      const toggle = button([icon("right"),h("span","point "+col.stage),h("span","truncate",col.name),
        h("small","",items.length),col.hidden && h("small","","已隐藏")],null,()=>{
        if (group.hidden) state.folded.delete(col.id)
        else state.folded.add(col.id)
        sync()
      },"task-group-toggle")
      function sync() {
        group.hidden=state.folded.has(col.id)
        toggle.setAttribute("aria-expanded", String(!group.hidden))
      }
      sync()
      match.push(h("div","project-group",toggle,group))
    }
    list.replaceChildren(...match)
    if (!match.length) list.append(h("div","project-blank",hint("没有匹配的工单"),button("清除筛选","refresh",()=>{
      state.mode="all"
      state.query=input.value=""
      draw()
      input.focus()
    },"quiet")))
  }
  input.oninput=()=>{ state.query=input.value;draw() }
  draw()
  return h("section","project-tasks"+(compact ? " compact" : ""),head,
    h("div","task-search",icon("search"),input),h("div","task-scopes",controls),list)
}
