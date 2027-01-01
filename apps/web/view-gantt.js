import { h, button, icon } from "./ui.js"
import { sectionRows } from "./view-table.js"

const day=86400000
const month=d=>d.getUTCFullYear()+"年"+(d.getUTCMonth()+1)+"月"
const date=d=>(d.getUTCMonth()+1)+"/"+d.getUTCDate()

// Plot calendar days in UTC. Limit both track width and DOM size for outlier dates.
export function gantt(ctx,items) {
  const {value:v}=ctx.view
  const now=new Date()
  const today=Date.UTC(now.getFullYear(),now.getMonth(),now.getDate())
  const ranges=new Map()
  let min=Infinity,max=-Infinity
  for (const item of items) {
    if (!item.startDate && !item.dueDate) continue
    const start=Date.parse(item.startDate || item.dueDate)
    const end=Date.parse(item.dueDate || item.startDate)
    min=Math.min(min,start)
    max=Math.max(max,end)
    ranges.set(item.id,[start,end])
  }
  const step={day:1,week:7,month:30}[v.zoom]
  const from=(ranges.size?min:today)-step*day
  const span=Math.max((max-from)/day+1+step, {day:18,week:56,month:180}[v.zoom])
  const pos=time=>(time-from)/day/span*100
  const width=Math.min(28000, Math.max(690,span*({day:50,week:15,month:4}[v.zoom])))
  const ticks=[]
  const stride=Math.max(1,Math.ceil(span/step/240))
  for (let i=0;i<span;i+=step*stride) {
    const d=new Date(from+i*day)
    if (v.zoom==="month") d.setUTCDate(1)
    const label=v.zoom==="month"?month(d):date(d)
    const offset=Math.max(0,pos(d.getTime()))
    if (offset>98 || (ticks.length && offset-ticks.at(-1).offset<38/width*100)) continue
    ticks.push({offset,label})
  }
  const nowOffset=pos(today+day/2)
  const current = ()=>nowOffset>=0 && nowOffset<100 && h("span",{className:"gantt-now",style:"left:"+nowOffset+"%",title:"今天"})
  function row(item) {
    const range=ranges.get(item.id)
    const label=range?[item.startDate,item.dueDate].filter(Boolean).join(" – "):"未排期"
    const bar=range && h("span",{className:"gantt-bar "+item.status,title:label,
      style:"left:"+pos(range[0])+"%;width:"+((range[1]-range[0])/day+1)/span*100+"%"},label)
    return h("button",{type:"button",className:"gantt-row","data-ticket":item.id,
      title:item.title+" · "+label,onclick:e=>ctx.openTicket(item,ctx.tab,e)},
      h("span","gantt-name",h("code","",item.code),h("span","truncate",item.title)),
      h("span","gantt-track",current(),bar || h("span","hint","未排期")))
  }
  const zoom=Object.entries({day:"日",week:"周",month:"月"}).map(([key,title])=>{
    const btn=button(title,null,()=>{ v.zoom=key;ctx.redraw() },"gantt-zoom")
    btn.setAttribute("aria-pressed",String(v.zoom===key))
    return btn
  })
  return h("div",{className:"gantt-chart",style:"--track:"+width+"px;--grid:"+100*step*stride/span+"%"},
    h("div","gantt-row gantt-header",h("div","gantt-name",icon("timeline"),h("span","grow","工单"),zoom),
      h("div","gantt-track",ticks.map(({label,offset})=>h("span",{className:"gantt-tick",style:"left:"+offset+"%"},label)),current())),
    sectionRows(ctx,items,rows=>rows.map(row)))
}
