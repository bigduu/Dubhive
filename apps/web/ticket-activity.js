import { unscoped } from "./workspace-context.js"
import { assistants, assistanceTools } from "./collaboration.js"
import { avatar, button, h, hint, icon, stamp } from "./ui.js"

function events(board, id) {
  const rows = (board.activity ?? []).filter(row => row.ticketId === id)
  for (const turn of board.assists ?? []) {
    if (turn.ticketId !== id) continue
    const idx = rows.findIndex(r=>r.id===turn.commentId)
    if (idx >= 0) rows[idx] = {...rows[idx],assistStatus:turn.status}
  }
  for (const file of board.artifacts ?? []) {
    if (file.ticketId === id && file.kind === "upload") rows.push({
      ...file, body:"上传了 "+file.name+" · v"+file.revision, glyph:"doc",
    })
  }
  for (const item of board.assignments) {
    if (item.ticketId !== id) continue
    const add = (createdAt, action, glyph, actorName) => {
      if (createdAt) rows.push({ createdAt, body: action, glyph, actorName, item })
    }
    if (item.kind === "human") add(item.createdAt, "提交了人工交付", "person", item.submitterName)
    else {
      add(item.createdAt, item.runAt ? "已预约" : item.instruction ? "收到追加指令" : "收到派工", "bot", item.botName)
      add(item.startedAt, "开始执行", "pulse", item.botName)
      add(item.completedAt, item.status === "returned" ? "打回返工" : "提交了交付", "doc", item.botName)
      if (item.stopRequest) add(item.stopRequest.at, "请求停止执行", "history", item.stopRequest.by)
      if (item.resolution) add(item.resolution.at, "核对并结束本轮", "check", item.resolution.by)
      if (item.stoppedAt) add(item.stoppedAt, "已确认停止", "history", item.deviceName)
      const result = { failed: "未执行", cancelled: "已取消派工", unknown: "等待核对" }
      if (result[item.status]) add(item.updatedAt, result[item.status], "history", item.botName)
    }
    if (item.decision) {
      const accept = ["accept","approve"].includes(item.decision)
      add(item.reviewedAt, item.decision === "approve" ? "审查通过" : accept ? "验收通过" : "退回返工", accept ? "check" : "back", item.reviewer)
    }
  }
  return rows.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
}

function locate(form, key, id) {
  const node = form.querySelector('[data-' + key + '="' + CSS.escape(id) + '"]')
  if (!node) return
  for (let el = node.parentElement; el && el !== form; el = el.parentElement) {
    if (el.tagName === "DETAILS") el.open = true
  }
  node.focus({ preventScroll: true })
  node.scrollIntoView({ block:"center" })
  node.animate([{ backgroundColor:getComputedStyle(node).getPropertyValue("--active") },{ backgroundColor:"transparent" }],1600)
}

function bodyText(row) {
  const names=row.mentions?.map(m=>"@"+m.name)
  if (!names?.length) return row.body
  const pattern = new RegExp("("+names.map(name=>name.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")).join("|")+")","g")
  return row.body.split(pattern).map(text=>names.includes(text) ? h("strong","notice-mention",text) : text)
}

function entry(form, row, original, jumpTo, reply) {
  const comment = row.kind === "comment"
  const jump = () => locate(form,"assignment",row.item.id)
  return h("li", { className: "activity-entry", tabIndex:-1, "data-activity":row.id, "data-kind": row.kind || "assignment" },
    comment ? avatar({ id: row.actorId, name: row.actorName })
      : h("span", "activity-mark", icon(row.glyph || (row.kind === "created" ? "plus" : "edit"))),
    h("div", "activity-content",
      h("div", "activity-info", h("strong", "", row.actorName), !comment && row.body,
        row.botId && h("span","assist-target","智能体协助 · 工单 v"+row.assistedVersion),
        row.assistStatus && h("span","assist-target",row.assistStatus==="queued"?"协助排队中":"正在协助"),
        row.item && button("第 " + row.item.generation + " 轮", "arrow", jump, "quiet"),
        h("time", { dateTime: row.createdAt, title: new Date(row.createdAt).toLocaleString() }, stamp(row.createdAt)),
        comment && reply && button("回复","back",()=>reply(row),"quiet notice-reply")),
      original && button(h("span","truncate",original.actorName+"　"+original.body),"chat",()=>jumpTo(original.id),"reply-quote"),
      comment && h("p", "prose", bodyText(row))))
}

function composer(ctx, ticket, form, state) {
  const error = h("p", { className: "error", role: "alert", hidden: true })
  const input = h("textarea", { name: "body", maxLength: 4000, rows: 2, value: state.draft,
    placeholder: unscoped(ctx.board.projectId) ? "添加评论，输入 @ 提及工作空间成员…" : "添加评论，输入 @ 提及成员或邀请智能体…", "aria-label": "工单评论" })
  const replying=h("div","reply-banner")
  const options=h("div",{ className:"mention-menu", hidden:true })
  const audience=h("span","hint")
  const warning=h("div","assist-warning")
  const tools=h("div","row assist-tools")
  function invite(target) {
    state.target=target
    input.value="@"+target.name+" "+input.value
    input.focus()
    input.oninput()
    options.hidden=true
  }
  form.syncTools=board=>{
    if (unscoped(board.projectId)) {
      state.bots=[]
      tools.hidden=true
      return
    }
    state.bots=assistants(board)
    tools.replaceChildren(...assistanceTools({...ctx,board},ticket,invite))
    tools.hidden=!tools.children.length
  }
  form.syncTools(ctx.board)
  // Match the longest project name at a token boundary. Neither an email
  // address nor a longer name that starts with the same letters is a mention.
  function recipients() {
    const people = new Set()
    for (const token of state.draft.matchAll(/(?:^|\s)@/g)) {
      const tail = state.draft.slice(token.index + token[0].length)
      const user = state.people.find(p=>tail.startsWith(p.name) &&
        /^[\s，。！？、：；,.!?:;)]|^$/.test(tail.slice(p.name.length)))
      if (user && user.name!==state.target?.name) people.add(user)
    }
    return [...people]
  }
  function reply(row) {
    state.reply=row
    state.operationId=null
    replying.hidden=!row
    replying.replaceChildren()
    if(row) replying.append(h("span","truncate","回复 "+row.actorName+"　"+row.body),
      button("取消回复",null,()=>reply(null),"quiet"))
    input.focus()
  }
  if (state.reply) reply(state.reply)
  else replying.hidden=true
  form.replyTo=reply
  function propose() {
    const text=input.value.slice(0,input.selectionStart)
    const query=text.match(/(?:^|\s)@([^@\n]*)$/)?.[1]
    options.hidden=query===undefined
    if (options.hidden) return
    const filter=p=>p.name.toLowerCase().includes(query.toLowerCase())
    const matches=[...state.people.filter(filter),...state.bots.filter(filter)]
    options.hidden=!matches.length
    options.replaceChildren(...matches.map(p=>button([avatar(p),p.name,p.ref&&h("small","",p.description)],null,()=>{
      if(p.ref) state.target=p
      input.setRangeText("@"+p.name+" ",text.length-query.length-1,text.length,"end")
      options.hidden=true
      input.focus()
      input.oninput()
      options.hidden=true
    },"nav-link")))
  }
  options.onkeydown=e=>{
    if(e.key==="Escape"){ options.hidden=true; input.focus() }
    if(e.key==="ArrowDown") { e.preventDefault(); e.target.nextElementSibling?.focus() }
    if(e.key==="ArrowUp") { e.preventDefault(); (e.target.previousElementSibling||input).focus() }
  }
  const submit = button("发送评论", "send", post, "primary", "post-comment")
  const confirm = button("确认当前版本", "check", () => {
    state.version = ticket.version
    state.operationId = null
    update()
  }, "light")
  const stale = h("div", "row", hint("工单已更新，请核对后再发送。"), confirm)
  function update() {
    if (state.target && ![...state.draft.matchAll(/(?:^|\s)@/g)].some(token=>{
      const tail=state.draft.slice(token.index+token[0].length)
      return tail.startsWith(state.target.name) && /^[\s，。！？、：；,.!?:;)]|^$/.test(tail.slice(state.target.name.length))
    })) delete state.target
    warning.hidden=!state.target
    submit.lastChild.textContent=state.target?"发送并邀请":"发送评论"
    if (state.target) warning.replaceChildren("邀请 "+state.target.name+"（"+state.target.description+"）。将发送工单要求、最新交付摘要及所回复的评论。结果对项目公开。",
      button("仅评论",null,()=>{delete state.target;state.operationId=null;update()},"quiet"))
    audience.textContent=recipients().map(p=>"@"+p.name).join(" ") || "⌘ / Ctrl + Enter 发送"
    stale.hidden = !state.draft || state.version === ticket.version
    submit.disabled = !stale.hidden || !input.value.trim()
  }
  function post() {
    if (submit.disabled || form.querySelector("fieldset").disabled) return
    state.operationId ||= crypto.randomUUID()
    ctx.submitCommand({
      path: state.target ? "collaboration/ask" : "tickets/" + encodeURIComponent(ticket.id) + "/comment",
      data: { operationId: state.operationId, version: ticket.version, body: input.value.trim(),
        ...(state.target && {...state.target.ref,ticketId:ticket.id,confirm:true}),
        mentions:recipients().map(p=>p.id),replyTo:state.reply?.id },
      after() {
        reply(null)
        input.value = ""
        input.oninput()
      },
    }, error, form.querySelector("fieldset"))
  }
  input.oninput = () => {
    if (!state.draft) state.version = ticket.version
    state.draft = input.value
    state.operationId = null
    propose()
    update()
  }
  input.onkeydown = event => {
    if(!event.isComposing && !options.hidden) {
      if(event.key==="Escape") { options.hidden=true; event.stopPropagation(); return }
      if(event.key==="ArrowDown") { event.preventDefault(); options.firstElementChild?.focus(); return }
    }
    if (!event.isComposing && event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      post()
    }
  }
  update()
  const mention=button("@ 提及",null,()=>{
    input.focus()
    const start=input.selectionStart
    input.setRangeText(start && !/\s/.test(input.value[start-1])?" @":"@",start,input.selectionEnd,"end")
    input.oninput()
  },"quiet")
  const editor=h("div", { id: "ticket-comment" }, replying, options, input, warning, tools, stale, error,
    h("div", "row", mention, audience, submit))
  editor.onfocusout=e=>{if(!editor.contains(e.relatedTarget))options.hidden=true}
  return editor
}

// Keep the editor mounted on incoming comments. Drafts survive work status
// changes only for this user and ticket, and require explicit reconfirmation.
export function ticketActivity(ctx, ticket, form, previous) {
  const scope = [ctx.board.user.id, ctx.board.projectId, ticket.id].join("/")
  const state = form.feed = previous?.feed?.scope === scope ? previous.feed : { scope, draft: "" }
  const sortedPeople = board => [...(board.mentionable ?? [])].sort((a,b)=>b.name.length-a.name.length)
  state.people=sortedPeople(ctx.board)
  const rows = h("ol", "activity-rows")
  const all = button("全部", null, () => filter(false), "quiet")
  const comments = button("评论", null, () => filter(true), "quiet", "filter-comments")
  const more = button("显示更早动态", "history", () => { state.expanded = true; draw() }, "quiet")
  const section = h("section", { id: "ticket-activity", "aria-label": "工单动态" },
    h("div", "row", h("h3", "grow", "动态"), h("div", "activity-toggle", all, comments)),
    more, rows, ticket.canComment && composer(ctx, ticket, form, state))
  form.querySelector(".issue-fields").append(section)
  let entries, signature
  function filter(value) {
    state.comments = value
    state.expanded = false
    draw()
  }
  function draw() {
    const discussion = entries.filter(row => row.kind === "comment")
    const visible = state.comments ? discussion : entries
    all.setAttribute("aria-pressed", String(!state.comments))
    comments.setAttribute("aria-pressed", String(!!state.comments))
    comments.textContent = "评论 " + discussion.length
    more.hidden = state.expanded || visible.length <= 8
    const lines = more.hidden ? visible : visible.slice(-8)
    const byId = new Map(discussion.map(e=>[e.id,e]))
    const jumpTo=id=>{ if(!state.expanded){state.expanded=true;draw()} locate(form,"activity",id) }
    rows.replaceChildren(...(lines.length ? lines.map(row => entry(form, row, byId.get(row.replyTo), jumpTo, form.replyTo))
      : [h("li", "hint", state.comments ? "还没有评论" : "暂无动态")]))
  }
  form.syncActivity = board => {
    state.people=sortedPeople(board)
    form.syncTools?.(board)
    const ids = [...(board.activity ?? []),...(board.artifacts ?? [])]
      .filter(row => row.ticketId === ticket.id).map(row => row.id).join("/")+
      JSON.stringify(board.assists?.filter(a=>a.ticketId===ticket.id))
    if (signature === ids) return
    signature = ids
    entries = events(board, ticket.id)
    draw()
  }
  const params=new URL(location.href).searchParams
  const activity=params.get("activity"), assignment=params.get("assignment")
  const link = activity || assignment
  if(activity && state.link !== link) {state.expanded=true;state.comments=false}
  form.syncActivity(ctx.board)
  if(link && state.link !== link && params.get("ticket")===ticket.id) {
    requestAnimationFrame(()=>{
      if(form.isConnected) {
        state.link=link
        locate(form,activity?"activity":"assignment",link)
      }
    })
  }
}
