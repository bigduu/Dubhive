import { button, empty, h, hint, icon, stamp, tool } from "./ui.js"
import { picker } from "./triage-picker.js"
import { ticketDestinations } from "./workspace-context.js"
import { ticketCode } from "./ticket-code.js"

const metrics = {tokens:"Token", cost:"费用", duration:"耗时", count:"运行数"}
const groups = {agent:"智能体", project:"项目", harness:"执行端"}
const days = [1, 7, 30, 90]
const short = new Intl.NumberFormat("en", {notation:"compact", maximumFractionDigits:1})
const date = d => (d.getMonth()+1)+"/"+d.getDate()
const shift = (d,n) => new Date(d.getFullYear(), d.getMonth(), d.getDate()+n)
const failed = r => r.status === "failed" || r.outcome === "fail"
const duration = ms => ms > 0 && ms < 100 ? "<0.1 秒" : ms < 60000 ? Math.round(ms/100)/10+" 秒" :
  ms < 3600000 ? Math.round(ms/6000)/10+" 分" : Math.round(ms/360000)/10+" 小时"

function total(rows,key,currency) {
  if (key === "count") return rows.length
  let sum = null
  for (const run of rows) {
    if (run[key] == null || (key === "cost" && run.currency !== currency)) continue
    sum = (sum ?? 0) + run[key]
  }
  return sum
}

function format(value,key,currency) {
  if (value == null) return "—"
  if (key === "duration") return duration(value)
  if (key === "cost") return currency+" "+value.toLocaleString("en",{minimumFractionDigits:2,maximumFractionDigits:6})
  return short.format(value)
}

function trend(rows,start,end,state,segment,currency) {
  const weekly = state.interval === "week"
  const step = weekly ? 7 : 1
  const metric = state.metric
  const points = []
  let i = 0
  for (let day=start; day<end; day=shift(day,step)) {
    const next = Math.min(+shift(day,step),+end)
    const from = i
    while (i < rows.length && rows[i].time < next) i++
    const value = total(rows.slice(from,i),metric,currency)
    const label = date(day)+(weekly ? " – "+date(new Date(next-1)) : "")
    points.push({value,label})
  }
  const peak = Math.max(0,...points.map(p=>p.value))
  const max = metric==="count" || metric==="tokens" ? Math.ceil(peak/4)*4 : peak
  const title = (weekly?"每周":"每日")+metrics[metric]
  const readout = h("small","hint")
  const plot = h("div",{"aria-label":title,className:"usage-plot",role:"group"})
  for (const [j,{label,value}] of points.entries()) {
    const show = (points.length-1-j) % Math.ceil(points.length/(weekly?5:8)) === 0
    const text = label+" · "+format(value,metric,currency)
    const bar = h("i",value ? "usage-positive" : "")
    bar.style.height = (max && value ? value/max*100 : 0)+"%"
    const column = h("div",{tabIndex:0,role:"img","aria-label":text},bar, show && h("small","",label))
    column.onmouseenter = column.onfocus = () => { readout.textContent = text }
    column.onmouseleave = column.onblur = () => { readout.textContent = "" }
    plot.append(column)
  }
  return h("section","usage-panel",h("header","row",h("h3","",title),readout,h("span","grow"),
    segment("metric",metrics),segment("interval",{day:"按天",week:"按周"})),
    points.every(p=>p.value==null) ? h("div","usage-unreported", "这段时间没有上报"+metrics[metric]) :
      h("div","usage-chart",h("div","usage-axis",[1,.75,.5,.25,0].map(f=>h("small","",
        max || !f ? metric==="duration" ? duration(max*f) : String(+(max*f).toPrecision(3)) : ""))),plot))
}

function listRuns(ctx, rows) {
  const list = h("div","usage-runs")
  let offset = 0
  const more = button("查看更多运行","chevron",append,"quiet")
  function append() {
    more.remove()
    for (const r of rows.slice(offset,offset+20)) {
      const ticket = r.ticket
      const status = r.status === "unknown" ? "待核对" : r.outcome === "fail" ? "检查未通过" :
        r.status === "failed" ? "执行失败" : r.completed ? "已交付" : r.status === "running" ? "运行中" : "已结束"
      list.append(button([h("code","",ticketCode(ticket.number)), h("strong","truncate",ticket.title),
        h("span","truncate",r.scope), h("span","truncate",r.name),
        h("span","","第 "+r.generation+" 轮"), h("span","",status), h("time","",stamp(r.at)),icon("right")],
        null,event=>ctx.openTicket({...ticket,notice:{target:"assignment",targetId:r.id}},"board",event),"usage-run"))
    }
    offset += 20
    if (offset < rows.length) list.append(more)
  }
  append()
  return list
}

function ranking(ctx, rows, state, segment, update, currency) {
  const buckets = new Map()
  for (const row of rows) {
    const key = row[state.group]
    if (!buckets.has(key)) buckets.set(key,[])
    buckets.get(key).push(row)
  }
  const sorted = Array.from(buckets, ([key,runs])=>{
    const name = state.group==="agent" ? runs[0].name : state.group==="project" ? runs[0].scope : key
    const values = Object.keys(metrics).map(m=>[m,total(runs,m,currency)])
    return {key,runs,name,values,score:Object.fromEntries(values)[state.sort] ?? -1}
  }).sort((a,b)=>b.score-a.score)
  const max = sorted[0]?.score
  return h("section","usage-panel",h("header","row",h("h3","grow","排行榜"),segment("group",groups)),
    h("div","usage-rank usage-caption",h("span","",groups[state.group]),Object.entries(metrics).map(([key,text])=>
      button(text,state.sort===key?"down":null,()=>update({sort:key}),"usage-sort"))),
    sorted.map(({key,name,values,runs,score})=>{
      const bar = h("i")
      bar.style.width = (max>0 && score>0 ? score/max*100 : 0)+"%"
      const open = key === state.open
      const trigger = button([h("span","usage-name",icon(open?"chevron":"right"), h("span","truncate",name),h("span","usage-track",bar)),
        values.map(([m,value])=>h("span",{className:"truncate",title:value==null?"未上报":String(value)},format(value,m,currency)))],
        null,()=>update({open:open?null:key}),"usage-rank")
      trigger.setAttribute("aria-expanded",open)
      return [trigger, open && listRuns(ctx,runs)]
    }))
}

export function statisticsPage(ctx,topbar) {
  const {board} = ctx
  const saved = history.state?.statistics
  const state = {owner:board.user.id, days:"30", scope:"all", tab:"usage", metric:"tokens", interval:"day",
    group:"agent", sort:"tokens", ...(saved?.owner===board.user.id && saved)}
  const update = patch => {
    history.replaceState({...history.state,statistics:{...state,open:null,...patch}},"")
    ctx.redraw()
  }
  const segment = (key,options) => h("div","usage-segment",Object.entries(options).map(([id,title])=>{
    const item = button(title,null,()=>update({[key]:id}),"")
    item.setAttribute("aria-pressed",String(state[key]===id))
    return item
  }))
  function select(label,key,options) {
    const item = picker(label,key,options,key==="currency" ? currency : state[key],options.length>8)
    item.lastChild.onchange = e => update({[key]:e.target.value})
    return item
  }
  const scopes = ticketDestinations(board).map(p=>[p.id ?? "none",p.name])
  const names = new Map(scopes)
  const missing = state.scope !== "all" && !names.has(state.scope)
  const now = new Date()
  const start = shift(now,1-Number(state.days)), end = shift(now,1)
  const tickets = new Map(board.workIndex.map(t=>[t.id,t]))
  const rows = []
  for (const r of board.statistics) {
    const ticket = tickets.get(r.ticketId)
    if (!ticket) continue
    const project = ticket.projectId ?? "none"
    if (state.scope!=="all" && project!==state.scope) continue
    const time = Date.parse(r.at)
    if (time>=start && time<end) rows.push({...r,time,project,ticket,scope:names.get(project)})
  }
  rows.sort((a,b)=>a.time-b.time)
  const currencies = [...new Set(rows.map(r=>r.currency).filter(Boolean))].sort()
  const currency = currencies.includes(state.currency) ? state.currency : currencies[0]
  topbar.append(h("div","usage-tabs",segment("tab",{usage:"用量",errors:"错误"})), h("span","grow"),
    h("div","usage-filters",select("统计范围","days",days.map(n=>[String(n),n+" 天"])),
      select("筛选项目","scope",[["all","全部项目"],...scopes,...(missing ? [[state.scope,"已失去权限"]] : [])]),
      tool("刷新统计","refresh",()=>ctx.refresh(true))))
  const body = h("div","statistics")
  const summary = h("div","usage-summary")
  const card = (title,value,note)=>h("div","",h("small","",title+" · "+state.days+" 天"),h("strong","",value),h("span","",note))
  const failures = rows.filter(failed), uncertain = rows.filter(r=>r.status==="unknown")
  const count = rows.length
  body.append(summary)
  if (missing) return empty("lock","无法查看该项目","当前账号没有这个项目的查看权限。",button("查看全部项目","folder",()=>update({scope:"all"})))
  if (state.tab==="errors") {
    const exceptions = rows.filter(r=>failed(r)||r.status==="unknown")
    summary.append(card("失败运行",failures.length,"共 "+count+" 次运行"),
      card("失败率",count ? +(100*failures.length/count).toFixed(1)+"%" : "—","执行失败或检查未通过"),
      card("受影响智能体",new Set(exceptions.map(r=>r.agent)).size,uncertain.length+" 次待核对"))
    body.append(exceptions.length ? h("section","usage-panel",h("header","row",h("h3","","异常运行")),listRuns(ctx,exceptions.reverse())) :
      empty("levels","所选时间范围内没有异常运行","执行失败、检查未通过或需要核对的运行会显示在这里。"))
  } else {
    const amount = key=>format(total(rows,key,currency),key,currency)
    const reports = key=>rows.filter(r=>r[key]!=null && (key!=="cost" || r.currency===currency)).length+" / "+count+" 次上报"
    summary.append(card("费用",amount("cost"),reports("cost")),card("Token",amount("tokens"),reports("tokens")),
      card("耗时",amount("duration"),rows.filter(r=>r.duration!=null).length+" 次已完成"),
      card("运行数",count,failures.length+" 次失败 · "+uncertain.length+" 次待核对"))
    if (currencies.length>1) body.append(h("div","row",select("费用币种","currency",currencies.map(c=>[c,c])),hint("不同币种分别统计，未折算汇率。")))
    if (count) body.append(trend(rows,start,end,state,segment,currency),ranking(ctx,rows.reverse(),state,segment,update,currency))
    else body.append(empty("levels","所选时间范围内没有智能体运行","仅统计有权查看的工单运行。个人对话和人工交付不计入。",
      button("查看工单","tasks",()=>state.scope==="all" ? ctx.navigate("issues") : state.scope==="none" ? ctx.navigate("unfiled") : ctx.activate(state.scope,"board"))))
  }
  body.append(hint("按本地日期统计可见的工单执行轮次，不含私人对话。未上报的数据以 — 表示。"))
  return body
}
