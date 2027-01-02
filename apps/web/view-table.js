import { avatar, button, h, icon, stamp, tool } from "./ui.js"
import { phase, lead, priority } from "./project-display.js"
import { defaultDirection, sections } from "./view-model.js"
import { due, ticketPhases as phases } from "./ticket-display.js"
import { cardField } from "./portfolio.js"
import { tableTools } from "./view-edits.js"

export function peek(ctx,item) {
  const preview=tool(ctx.board.preferences.ticketOpen === "preview" ? "侧栏预览" : "侧栏预览 · Shift + 点击", "panel", e=>{
    e.stopPropagation()
    ctx.openTicket(item,ctx.tab,{preview:true})
  })
  preview.classList.add("issue-peek")
  preview.setAttribute("aria-haspopup","dialog")
  return preview
}

export function sectionRows(ctx,items,render) {
  const { model, value:v, collapsed } = ctx.view
  return sections(model,items,v.group).map(s=>{
    if (!s.label) return render(s.items)
    const id = v.group + "/" + s.id
    const panel = h("div",{className:"section-rows",hidden:collapsed.has(id)},render(s.items))
    const title = v.group==="priority" ? priority(s.id) : model.project && v.group==="status" ? phase(s.id) : h("strong","truncate",s.label)
    const heading = button([title,h("small","",s.items.length)],"right",()=>{
      if (panel.hidden) collapsed.delete(id)
      else collapsed.add(id)
      panel.hidden=!panel.hidden
      heading.setAttribute("aria-expanded",String(!panel.hidden))
    },"view-group-head")
    heading.setAttribute("aria-expanded",String(!panel.hidden))
    return h("section",{"data-group-key":id},heading,panel)
  })
}

const sizes = { name:235, title:265, number:85, status:106, priority:90, progress:136, leadId:144, total:82, assignee:158,
  dueDate:132,startDate:118,targetDate:118,createdAt:124,updatedAt:124,labels:148,project:155 }
function resize(event,table,key,v) {
  event.preventDefault()
  event.stopPropagation()
  const handle = event.currentTarget
  const start = handle.parentElement.getBoundingClientRect().width
  const x = event.clientX
  handle.setPointerCapture(event.pointerId)
  table.classList.add("resizing")
  handle.onpointermove=e=>{
    const width = Math.round(Math.min(720,Math.max(key===v.columns[0]?155:72,start+e.clientX-x)))
    v.widths[key]=width
    table.style.setProperty("--cell-"+key,width+"px")
  }
  handle.onlostpointercapture=()=>{
    table.classList.remove("resizing")
    handle.onpointermove=null
    if (v.widths[key]) table.dispatchEvent(new Event("resized"))
  }
}

export function ownerLabel(r) {
  const none=r.assignee==="without"
  return h("span","view-owner",none?icon("person"):r.actor==="bot"?icon("bot"):avatar({id:r.assigneeId,name:r.owner}),
    h("span","truncate",r.owner))
}
export const statusLabel = row => h("span","work-state",h("span","point "+row.status),
  h("span","truncate",row.status==="backlog" ? row.columnName || phases.backlog : phases[row.status]))
export const tags = row => row.labels?.length ? h("span","view-tags",row.labels.map(name=>h("span","",name))) : null
const missing = () => h("span","view-missing","—")
function cell(r,key,mark) {
  if (key==="name") return h("span","project-name",mark(r),h("strong","truncate",r.name))
  if (key==="stage") return r.stageName
  if (key==="title") return h("strong","truncate",r.title)
  if (key==="status") return mark?phase(r.status):statusLabel(r)
  if (key==="number") return h("code","",r.code)
  if (key==="priority") return r.priority==="none"?missing():priority(r.priority)
  if (key==="progress") return r.total?h("span","completion",h("progress",{value:r.accepted,max:r.total}),Math.round(r.progress*100)+"%"):missing()
  if (key==="total") return r.total?r.accepted+" / "+r.total:missing()
  if (key==="leadId") return lead(r)
  if (key==="assignee") return ownerLabel(r)
  if (key==="dueDate") return due(r) || missing()
  if (key==="labels") return tags(r) || missing()
  if (key==="parent") return r.parentTitle || missing()
  if (key==="childCount") return r.childCount ? r.childAccepted+" / "+r.childCount : missing()
  if (key==="updatedAt" || key==="createdAt") return stamp(r[key]) || missing()
  const data = {goal:"goalTitle",bot:"botName",creator:"creatorName",workflow:"workflowName"}[key] || key
  return (key==="bot" && !r.botId ? null : r[data]) ?? missing()
}

export function tableView(ctx,items,change,mark) {
  const { model:m,value:v } = ctx.view
  const table = h("div","view-table "+(mark?"project-table":"issue-table"))
  const template = v.columns.map((key,i)=>{
    const size = sizes[key] || 144
    const base = i===0 ? "minmax("+size+"px,1fr)" : size+"px"
    if (v.widths[key]) table.style.setProperty("--cell-"+key,v.widths[key]+"px")
    return "var(--cell-"+key+","+base+")"
  }).join(" ")
  table.style.setProperty("--view-columns",(mark?"":"36px ")+template)
  const tools=tableTools(ctx,items,table)
  table.addEventListener("resized",change)
  function heading(key) {
    const sort = () => {
      v.dir=v.sort===key ? (v.dir==="asc"?"desc":"asc") : defaultDirection(key)
      v.sort=key
      change()
    }
    const title = Object.hasOwn(m.order,key)?button([m.fields[key],v.sort===key && icon(v.dir==="asc"?"up":"down")],null,
      sort,"cell-sort"):h("span","",m.fields[key])
    return h("div",{className:"view-th","data-sort":key,"aria-sort":v.sort===key?(v.dir==="asc"?"ascending":"descending"):"none"},
      title,h("span",{className:"resize-cell",title:"拖动调整列宽，双击恢复",onpointerdown:e=>resize(e,table,key,v),
        ondblclick:()=>{delete v.widths[key];change()}}))
  }
  function row(r) {
    const open=e=>mark?ctx.activate(r.id):ctx.openTicket(r,ctx.tab,e)
    return h("div",{className:"view-tr "+(mark?"project-row":"issue-row"),
      "data-ticket":mark?null:r.id, onclick:e=>{ if (!e.target.closest("button,label,input,.project-pop"))open(e) }},
      !mark && tools.checkbox(r),
      v.columns.map(k=>{
        let value=cell(r,k,mark)
        if (k===v.columns[0]) value=button(value,null,open,"view-open")
        else if (mark && ["status","leadId","priority","targetDate"].includes(k))
          value=cardField(ctx,r.id,k,value?.textContent || r[k] || "未设置",value)
        else if (!mark) {
          const action=tools.action(r,k)
          if (action) {
            value=button(value,null,action,"view-edit")
            value.setAttribute("aria-label","编辑"+m.fields[k]+" · "+r.title)
          }
        }
        const csv=k==="labels"?r.labels.join(", "):["startDate","createdAt","updatedAt","targetDate","dueDate"].includes(k)?r[k]||"":null
        const el=h("span",{"data-field":k,"data-csv":csv,className:"view-td truncate"},value,
          !mark && k===v.columns[0] && peek(ctx,r))
        el.title=el.textContent
        return el
      }))
  }
  table.append(h("div","view-head",!mark && h("label","select-row",tools.header),v.columns.map(heading)),...sectionRows(ctx,items,rows=>rows.map(row)).flat())
  return h("div","view-table-wrap",tools.controls,table)
}

export function workRows(ctx,items) {
  const { value:v,model:m }=ctx.view
  const shown = key => v.props.includes(key)
  const row = r => {
    const title = h("span","work-label truncate",r.title)
    const check = r.stopRequestedAt ? "等待停止" : r.status==="unknown" ? "结果不明" : "设备离线"
    const time = v.base==="checks"?h("small","alert-text",check):h("time","",stamp(v.base==="scheduled"?r.runAt:r.updatedAt))
    return h("div","index-item",h("button",{type:"button",className:"compact-issue index-row","data-ticket":r.id,title:r.title,onclick:e=>ctx.openTicket(r,ctx.tab,e)},
      h("code","",r.code),statusLabel(r),shown("priority") && r.priority!=="none" && priority(r.priority),title,
      shown("childCount") && r.childCount>0 && h("small","",icon("stack"),r.childAccepted+"/"+r.childCount),
      m.attributes.map(f=>shown(f.id) && r[f.id] && h("span",{className:"truncate row-goal",title:f.name+" · "+r[f.id]},r[f.id])),
      shown("labels") && tags(r),shown("startDate") && r.startDate && h("time","",r.startDate),
      shown("dueDate") && due(r),shown("project") && h("span","truncate row-project",r.project),
      shown("goal") && r.goalTitle && h("span","truncate row-goal",r.goalTitle),
      shown("workflow") && r.workflowName && h("span","truncate row-flow",r.workflowName),
      shown("bot") && r.botId && r.assigneeId && h("span","truncate",r.botName),
      shown("assignee") && ownerLabel(r),shown("createdAt") && h("time","",stamp(r.createdAt)),time,
      shown("description") && r.description && h("span","row-description truncate",r.description)),peek(ctx,r))
  }
  return h("div","work-index"+(m.local?" ticket-list":""),sectionRows(ctx,items,rows=>rows.map(row)))
}
