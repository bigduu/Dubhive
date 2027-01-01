import { ticketCode } from "./ticket-code.js"
import { button, empty, h, hint, icon, stamp, tool } from "./ui.js"
import { ticketDestinations, ticketUrl } from "./workspace-context.js"
import { popup } from "./popup.js"

const types = {
  automation:["自动化进展","clock"], attention:["自动化待处理","warning"],
  mention:["提到了你","chat"], reply:["回复了你","chat"], comment:["添加了评论","chat"],
  assigned:["指派给你","person"], removed:["已移交负责人","person"], edited:["更新了工单","edit"],
  gate:["等待人工审查","workflow"], approved:["审查通过","check"], review:["待最终验收","inbox"],
  returned:["已打回返工","back"], rework:["已退回","back"], accepted:["验收通过","accept"],
  delivery:["提交了交付","doc"], attachment:["上传了附件","doc"], failed:["执行失败","warning"], unknown:["待人工核对","warning"],
}
const tabs = { inbox:"收件箱", snoozed:"已延后", archived:"已归档" }

export function notificationPage(ctx) {
  const { board, filters, api } = ctx
  const state = filters.notices ??= { tab:"inbox", unread:false, offset:0 }
  const data = board.notifications
  const projects = new Map(ticketDestinations(board).map(p=>[p.id,p.name]))
  const tickets = new Map(board.workIndex.map(t=>[t.id,t]))
  const bar = h("div","row notice-bar")
  const results = h("div",{ className:"notice-list", "aria-live":"polite" })
  const page = h("section",{ id:"notifications", "aria-label":"工单通知" },bar,results)
  const request = data=>api("/notifications",data)
  let loading = 0

  async function change(action, id, options={}) {
    try {
      await request({action,id,...options})
      await ctx.refresh(true)
    } catch(error) {
      ctx.toast(error.message)
      await ctx.refresh()
    }
  }

  function row(n) {
    const ticket = tickets.get(n.ticketId)
    if (ticket?.projectId !== n.projectId) return null
    const [status,glyph] = types[n.kind] ?? ["更新了工单","bell"]
    const archived = state.tab === "archived", snoozed = state.tab === "snoozed"
    const time = snoozed ? n.wakeAt : n.createdAt
    const when = new Date(time).toLocaleString("zh-CN",{ month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit" })
    const action = (label,icon,key)=>tool(label,icon,()=>change(key,n.id))
    const delay = (label, time)=>button(label,null,()=>{
      picker.querySelector("button").click()
      change("snooze",n.id,{until:time().toISOString()})
    },"nav-link")
    const picker = popup(tool("延后提醒","clock"),h("div","notice-delays",
      delay("1 小时后",()=>new Date(Date.now()+3600000)),
      delay("明天 09:00",()=>{const d=new Date(); d.setDate(d.getDate()+1); d.setHours(9,0,0,0); return d}),
      delay("一周后",()=>new Date(Date.now()+7*86400000))),"end")
    const jump = event=>{
      if (event.ctrlKey || event.metaKey) return
      event.preventDefault()
      ctx.openTicket({...ticket,notice:n},"notifications",event)
    }
    const href=ticketUrl(ticket)
    href.searchParams.set(n.target,n.targetId)
    return h("article",{ className:"notice-row", "data-kind":n.kind, "data-unread":!!n.unread },
      h("a",{className:"notice-open",href,onclick:jump},
        h("i","notice-dot"),icon(glyph),
        h("div","notice-copy",
          h("div","notice-context",h("span","truncate",projects.get(n.projectId)),
            h("code","",ticketCode(ticket.number)), h("span","notice-event",status)),
          h("strong","truncate",ticket.title),
          h("div",{className:"truncate",title:n.detail},[n.actorName,n.detail].filter(Boolean).join(" · "))),
        h("time",{dateTime:time,title:when},snoozed ? "提醒于 "+when : stamp(time))),
      h("div","notice-actions",
        !snoozed && (n.unread ? action("标为已读","check","read") : action("标为未读","bell","unread")),
        !archived && (snoozed ? action("取消延后","back","wake") : picker),
        archived ? action("移回收件箱","back","restore") : action("归档","inbox","archive")))
  }
  function emptyNotices() {
    if (state.unread) return empty("check","没有未读通知",null,
      button("查看全部通知","bell",()=>{ state.unread=false; load() }))
    if (state.tab==="snoozed") return empty("clock","没有已延后的通知","将通知延后，到时它会自动回到收件箱。")
    if (state.tab==="archived") return empty("inbox","没有已归档的通知","归档的通知保存在这里，随时可以移回收件箱。")
    return empty("bell","这里还没有通知","订阅工单后，新评论、交付与审查进度会出现在这里。",
      button("查看全部工单","tasks",()=>ctx.navigate("issues")))
  }
  function drawBar() {
    const groups = Object.entries(tabs).map(([key,label])=>{
      const el=button(label,null,()=>{ Object.assign(state,{tab:key,offset:0,unread:false}); load() },"quiet")
      el.setAttribute("aria-pressed",String(key===state.tab))
      const count = key==="inbox" ? data.unread : data[key]
      if(count) el.append(h("span","counter",count))
      return el
    })
    const only = button("仅未读","filter",()=>{ state.unread=!state.unread; state.offset=0; load() },"quiet")
    only.setAttribute("aria-pressed",String(state.unread))
    bar.replaceChildren(...groups,h("span","grow"))
    if(state.tab==="inbox"){
      bar.append(only)
      if(data.unread) bar.append(button("全部已读","check",()=>change("read-all",data.lastId),"quiet"))
    }
  }
  async function load() {
    const serial=++loading
    drawBar()
    if (!results.childElementCount) results.append(hint("正在读取通知…"))
    try {
      const {rows,more}=await request({action:"list",...state})
      if (serial!==loading || !page.isConnected) return
      if (!rows.length && state.offset) { state.offset=0; return load() }
      const children=rows.map(row).filter(Boolean)
      if (!children.length) children.push(emptyNotices())
      if (more || state.offset) {
        const pager = h("div","actions")
        const turn = delta=>{ state.offset+=delta; load(); page.scrollIntoView() }
        if (state.offset) pager.append(button("上一页","back",()=>turn(-40),"quiet"))
        if (more) pager.append(button("下一页","arrow",()=>turn(40),"quiet"))
        children.push(pager)
      }
      results.replaceChildren(...children)
    } catch(err) {
      if(serial===loading) results.replaceChildren(empty("warning","暂时无法读取通知",err.message,button("重试","refresh",load)))
    }
  }
  load()
  return [page]
}
