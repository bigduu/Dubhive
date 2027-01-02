import { button, h, hint, icon, submit } from "./ui.js"
import { receipt } from "./command.js"
import { code } from "./ticket-code.js"
import { scopeActions, ticketDestinations } from "./workspace-context.js"

const path = ticket => "tickets/" + encodeURIComponent(ticket.id) + "/duplicate"
const terms = text => text.normalize("NFKC").toLocaleLowerCase()
const pairs = title => {
  const text = terms(title).replace(/\s/g,"")
  return new Set(Array.from(text, (_,i)=>text.slice(i,i+2)))
}

// Rank within the current reader's index. Recent updates break similarity ties.
function candidates(board, ticket) {
  const words = pairs(ticket.title)
  return board.workIndex.filter(t => t.id !== ticket.id && t.status !== "duplicate" &&
    scopeActions(board,t.projectId)?.dispatch).map(t => {
      const other = pairs(t.title)
      const shared = [...other].filter(s => words.has(s)).length
      return { ticket:t, score:shared / (words.size + other.size) }
    }).sort((a,b)=>b.score-a.score).map(x=>x.ticket)
}

export function markDuplicate(ctx, ticket) {
  const search = h("input",{type:"search",placeholder:"搜索标题或工单编号", "aria-label":"搜索原工单"})
  const list = h("div","duplicate-options")
  const confirm = submit("确认标记","check")
  const command = receipt()
  let rows, names, selected
  function draw() {
    const term = terms(search.value.trim())
    const matches = rows.filter(t=>terms(code(t)+" "+t.title).includes(term))
    list.replaceChildren(...matches.slice(0,60).map(t => {
      const row = button([h("code","",code(t)),h("span","truncate grow",t.title),
        h("small","truncate",names.get(t.projectId)),t.id === selected?.id && icon("check")],null,
        () => { selected = t; draw(); confirm.focus() },"duplicate-option")
      row.setAttribute("aria-pressed", String(selected?.id===t.id))
      row.title = t.title + " · " + names.get(t.projectId)
      return row
    }))
    if (!matches.length) list.append(hint(rows.length ? "没有匹配的工单" : "暂无可关联的原工单，需要在两端都有派工权限。"))
    if (matches.length>60) list.append(hint("已显示前 60 项，输入标题或编号缩小范围。"))
    confirm.disabled = !selected
  }
  function load(board) {
    names = new Map(ticketDestinations(board).map(p=>[p.id,p.name]))
    rows = candidates(board,ticket)
    selected = rows.find(t=>t.id===selected?.id && t.version===selected.version)
    draw()
  }
  search.oninput = () => { selected = undefined; draw() }
  search.onkeydown = e => {
    if (e.isComposing || !["ArrowDown","Enter"].includes(e.key)) return
    e.preventDefault()
    list.querySelector("button")?.focus()
  }
  load(ctx.board)
  ctx.dialog({
    title:"标记为重复", eyebrow:code(ticket),
    fields:[search,list,hint("「"+ticket.title+"」将停止处理。原工单不变，评论和附件不会转移。")],
    actions:[confirm],
    watch:b=>[b.projectId,b.tickets.find(t=>t.id===ticket.id)?.version,b.permissions],
    sync:fresh=>load(fresh.board),
    onSubmit() {
      if (!selected) return
      return {...command(path(ticket), { version:ticket.version, targetId:selected.id, targetVersion:selected.version }),
        success:"已标记为重复"}
    },
  })
}

function link(ctx, row) {
  return button([h("code","",code(row)),h("span","truncate",row.title),h("span","hint",row.columnName)],null,
    event=>ctx.openTicket(row,"board",event),"related-ticket")
}

export function duplicateBanner(ctx, ticket) {
  if (ticket.status !== "duplicate") return null
  const original = ctx.board.workIndex.find(t=>t.id===ticket.duplicateOf)
  const restore = () => ctx.save({...receipt()(path(ticket),{version:ticket.version,targetId:null}),
    success:"已恢复至待办"})
  return h("div","row duplicate-banner",icon("copy"),
    original ? ["重复于",link(ctx,original)] : "重复工单 · 原工单不可见", h("span","grow"),
    ctx.can("dispatch") && button("不是重复",null,restore,"quiet","restore-duplicate"))
}

export function duplicateBacklinks(ctx, ticket) {
  const rows = ctx.board.workIndex.filter(t=>t.duplicateOf===ticket.id)
  return rows.length ? h("div","duplicate-links",hint("重复项 · "+rows.length),rows.map(t=>link(ctx,t))) : null
}
