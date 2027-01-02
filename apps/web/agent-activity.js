import { button, h, hint, icon, stamp } from "./ui.js"
import { phases } from "./ticket-display.js"
import { ticketCode } from "./ticket-code.js"

const duration = run => {
  if (!run.completedAt || !run.startedAt) return ""
  const seconds = Math.max(1,Math.round((Date.parse(run.completedAt)-Date.parse(run.startedAt))/1000))
  return seconds<60 ? seconds+" 秒" : Math.floor(seconds/60)+" 分 "+seconds%60+" 秒"
}

export function agentActivity(ctx,id,runs) {
  const board=ctx.board
  const projects=new Map(board.projects.map(p=>[p.id,p.name])).set(null,"无项目")
  const tickets=new Map(board.workIndex.map(t=>[t.id,t]))
  const rows=runs.filter(r=>tickets.has(r.ticketId) && tickets.get(r.ticketId).projectId===
    (board.projectId ?? r.projectId))
  const unique=Array.from(new Set(rows.map(r=>r.ticketId)),key=>tickets.get(key))
  const pending=rows.filter(r=>["running","queued","unknown"].includes(r.status))
  const week=rows.filter(r=>Date.parse(r.createdAt)>Date.now()-7*86400000)
  const state=ctx.filters.agentHistory ??= new Map()
  const key=(board.projectId ?? "workspace")+"/"+id
  const head=h("div","agent-switch")
  const list=h("div","agent-history")
  function row(item,run,current=false) {
    const t=run ? tickets.get(item.ticketId) : item
    const extra=run ? ["第 "+item.generation+" 轮",duration(item)] : []
    if (!board.projectId) extra.unshift(projects.get(t.projectId))
    const info=extra.filter(Boolean).join(" · ")
    const status=item.outcome==="fail" ? "未通过" : phases[item.status] ?? item.status
    const target = run ? {"data-agent-run":item.id} : {"data-agent-ticket":item.id}
    const notice=run && {target:"thread",targetId:item.threadId ?? item.thread?.id ?? item.id}
    return h("button",{type:"button",className:current?"agent-current-row":"agent-job",...target,
      onclick:e=>ctx.openTicket({projectId:t.projectId,id:t.id,notice},board.projectId?"bots":"issues",e)},
      h("code","",ticketCode(t.number)),h("span","agent-who",h("strong","truncate",t.title),
        info && h("span","truncate",info)),
      h("span","",status),h("time","",stamp(item.updatedAt || item.createdAt)),icon("right"))
  }
  function draw(mode) {
    state.set(key, mode)
    const history=mode==="runs"
    for (const el of head.children) el.setAttribute("aria-pressed",String(el.value===mode))
    const entries=history ? rows : unique
    list.replaceChildren(...entries.slice(0,5).map(item=>row(item,history)))
    if (entries.length>5) {
      const expand=h("details","agent-more",h("summary","","查看其余 "+(entries.length-5)+" 条"))
      expand.ontoggle=()=>{
        if (expand.open && expand.childElementCount===1) expand.append(...entries.slice(5).map(item=>row(item,history)))
      }
      list.append(expand)
    }
  }
  for (const [value,label,count] of [["tickets","相关工单",unique.length],["runs","运行记录",rows.length]]) {
    const tab=button([label,h("small","",count)],null,()=>draw(value),"agent-tab")
    tab.value=value
    head.append(tab)
  }
  draw(state.get(key) ?? "tickets")
  return [
    h("section","agent-part",h("h3","","当前执行"),pending.length ? h("div","agent-history",pending.map(r=>row(r,true,true))) :
      hint(board.projectId ? "当前项目暂无执行中的任务。" : "可见范围内暂无执行中的任务。")),
    h("section","agent-recent",h("h3","row","最近工作",hint("近 7 天 "+week.length+" 次派工")),
      rows.length ? [head,list] : hint(board.projectId?"项目内的派工记录会显示在这里。":"这里显示你有权查看的工单运行记录，不包含私人对话。"))
  ]
}
