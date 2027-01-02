import { button, empty, field, h, hint, icon, select, stamp, submit, warning } from "./ui.js"
import { scopeActions, ticketDestination, ticketDestinations } from "./workspace-context.js"
import { receipt } from "./command.js"
import { code } from "./ticket-code.js"
import { actionLink, automationTarget, canWait, createWait, showHook, waitLabel } from "./ticket-wait.js"

const intervals = { hourly: "每小时", daily: "每天", weekly: "每周", cron:"自定义 Cron" }
const kinds = { schedule: "定时", webhook: "Webhook", children: "子工单", reply: "指定回复", ci: "CI" }
const icons = { schedule: "clock", webhook: "terminal", children: "tasks", reply: "chat", ci: "workflow" }
const statuses = { attention: "待人工处理", waiting: "等待中", paused: "已暂停", fired: "已触发", cancelled: "已取消", ignored: "已忽略" }
const routine = rule => ["schedule", "webhook"].includes(rule.kind)
const stateName = rule => rule.status === "waiting" && routine(rule) ? "已开启" : statuses[rule.status]
const trigger = (b, rule) => routine(rule) ? intervals[rule.interval] ?? "Webhook" : waitLabel(b, rule)
const fullDate = value => new Date(value).toLocaleString("zh-CN", { hour12: false })
const timestamp = value => value && h("time", { dateTime: value, title: fullDate(value) }, stamp(value))
const projectName = board => board.projectId ? ticketDestination(board).name : "无项目 · 工作空间"
const presets = [
  { name:"每周交付复盘", kind:"schedule", interval:"weekly",
    title:"整理本周的交付进度", acceptance:"列出已完成事项、未解决的风险和下一步建议。" },
  { name:"构建通知", kind:"webhook",
    title:"核对构建结果", acceptance:"提供构建状态、失败原因和需要跟进的事项。" },
]

function createRule(ctx, state, original, preset) {
  const target = automationTarget(ctx)
  if (!target.available) return ctx.dialog({
    title: "暂无可用的执行目标", eyebrow: projectName(ctx.board),
    fields: [hint(ctx.board.projectId ?
      "请先为项目授权能执行任务的智能体，或配置项目工作流。Git 执行环境需要通过工作流使用。" :
      "请为智能体开启「允许工作空间派工」，或配置可执行的工作空间工作流。")],
    actions: [button("查看智能体", "bot", () => ctx.navigate(ctx.board.projectId?"bots":"agents"))],
  })
  const command = receipt()
  const name = field("规则名称", "name", { maxLength: 120, placeholder: "例如，每周交付回顾" })
  const kind = select("触发方式", "kind", [["schedule", "定时"], ["webhook", "Webhook"]], "schedule")
  const rate = select("执行频率", "interval", Object.entries(intervals), "daily")
  const cron=field("Cron 表达式","cron",{value:original?.cron || "0 9 * * 1-5",maxLength:120})
  const timezone=field("时区","timezone",{value:original?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone})
  const custom=h("div","stack",cron,timezone,hint("分 时 日 月 周 · 示例 0 9 * * 1-5 表示每个工作日 09:00。"))
  const first = new Date()
  first.setHours(first.getHours() + 1, 0, 0, 0)
  const local = new Date(first.valueOf() - first.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
  const when = field("首次触发 · 本机时间", "nextAt", { type: "datetime-local", value: local })
  const time = h("div", "auto-times", rate, when)
  const zone = hint("按固定间隔重复，以本机时区 " + Intl.DateTimeFormat().resolvedOptions().timeZone + " 显示。暂停期间错过的任务不会补发。")
  const eventType=field("匹配事件类型","eventType",{value:original?.eventType||"",optional:true,maxLength:80,placeholder:"例如 release.published，留空接收全部"})
  const hook = hint("创建后显示回调地址和密钥。同一事件编号只触发一次，外部请求无法更改工单内容。")
  function toggle() {
    const external = kind.lastChild.value === "webhook"
    const calendar = rate.lastChild.value === "cron"
    time.hidden = rate.lastChild.disabled = external
    zone.hidden = when.hidden = when.lastChild.disabled = external || calendar
    custom.hidden = cron.lastChild.disabled = timezone.lastChild.disabled = external || !calendar
    hook.hidden = eventType.hidden = eventType.lastChild.disabled = !external
  }
  rate.lastChild.onchange = toggle
  kind.lastChild.onchange = toggle
  const ticket = [
    field("标题", "title", { maxLength: 160, placeholder: "每次触发时新建的工单" }),
    field("说明", "description", { rows: 3, optional: true, maxLength: 4000 }),
    field("验收标准", "acceptance", { rows: 2, maxLength: 2000, placeholder: "智能体需要交付什么？" }),
  ]
  if (preset) {
    name.lastChild.value = preset.name
    kind.lastChild.value = preset.kind
    rate.lastChild.value = preset.interval ?? "daily"
    for (const label of ticket) label.lastChild.value = preset[label.lastChild.name] ?? ""
  }
  if(original){
    name.lastChild.value=original.name
    kind.lastChild.value=original.kind
    kind.lastChild.disabled=true
    rate.lastChild.value=original.interval || "daily"
    if(original.nextAt && new Date(original.nextAt)>new Date()){
      const planned=new Date(original.nextAt)
      when.lastChild.value=new Date(planned.valueOf()-planned.getTimezoneOffset()*60000).toISOString().slice(0,16)
    }
    for (const label of ticket) label.lastChild.value=original.template[label.lastChild.name]
    const input=target.field.lastChild
    input.value=original.dispatch.botId ? "bot:"+original.dispatch.botId : "workflow:"+original.dispatch.workflowId
    input.onchange()
  }
  toggle()
  let result
  ctx.dialog({
    title: original ? "编辑自动化规则" : "新建自动化规则", eyebrow: projectName(ctx.board), wide: true, className: "automation-editor",
    fields: [h("div", "auto-setup",
      h("div", "stack", name, kind, time, custom, zone, eventType, hook,
        h("h3", "", "工单模板"), ticket),
      h("div", "stack", target.field, target.preview,
        hint("每次触发都会按左侧模板新建工单，并直接派给所选版本。请核对调用范围和执行设备。")))],
    actions: [submit(original?"保存修改":"创建并开启", "check")],
    watch: b => [b.bots, b.workflows, b.devices.map(d => [d.id, d.revoked, d.harnesses, d.checkoutId, d.repositoryUnavailable])],
    onSubmit(data) {
      const rule = { name: data.get("name"), kind: original?.kind || data.get("kind"), dispatch: target.payload(),
        template: Object.fromEntries(["title", "description", "acceptance"].map(key => [key, data.get(key)])) }
      if(rule.kind==="webhook")rule.eventType=data.get("eventType").trim()
      if (rule.kind==="schedule" && data.get("interval")==="cron"){
        Object.assign(rule,{interval:"cron",cron:data.get("cron"),timezone:data.get("timezone")})
      } else if (rule.kind === "schedule") {
        const nextAt = new Date(data.get("nextAt"))
        if (!(nextAt > new Date())) throw Error("首次触发时间应晚于当前时间。")
        if (nextAt.getTime() - Date.now() > 365 * 86400000) throw Error("首次触发时间应在未来 365 天内。")
        rule.nextAt = nextAt.toISOString()
        rule.interval = data.get("interval")
      }
      if(original)return {...command("automations/"+original.id+"/edit",{...rule,revision:original.revision}),success:"已更新规则"}
      return { ...command("automations", rule), success: "已创建自动化规则", after: response => {
        result = response
        Object.assign(state, { query: "", filter: "all", tab: "rules" })
      }, reopen: fresh => { if (rule.kind === "webhook") showHook(fresh, result, rule) } }
    },
  })
}

function chooseTicket(ctx) {
  const candidates = ctx.board.tickets.filter(t => canWait(ctx.board, t))
  const input = h("input", { type: "search", placeholder: "搜索工单编号或标题", "aria-label": "搜索工单" })
  const list = h("div", "results")
  input.oninput = () => {
    const query = input.value.trim().toLowerCase()
    const rows = candidates.filter(t => (code(t) + " " + t.title).toLowerCase().includes(query))
    list.replaceChildren(...rows.map(t => button([h("code", "", code(t)), h("span", "truncate", t.title)],
      "tasks", () => createWait(ctx, t), "result")))
    if (!rows.length) list.append(hint("没有匹配的工单。"))
  }
  input.oninput()
  ctx.dialog({ title: "选择要等待的工单", eyebrow: projectName(ctx.board),
    fields: candidates.length ? [h("label", "search", icon("search"), input), list] :
      [hint("没有可设置等待的工单。请选择待办或可续接的工单。")],
    actions: [button("查看工单", "tasks", () => ctx.navigate("board"))],
    watch: b => [b.tickets, b.automations], live: chooseTicket })
}

function ticketLink(ctx, id) {
  const ticket = ctx.board.workIndex.find(t => t.id === id)
  if (!ticket) return null
  return button([h("code", "", code(ticket)), h("span", "truncate", ticket.title)], "tasks",
    event => ctx.openTicket(ticket, "automations", event), "quiet auto-ticket")
}

function execute(ctx, rule, action) {
  const path = "automations/" + rule.id + "/" + action
  const data = { revision: rule.revision, operationId: crypto.randomUUID() }
  const rotate = action === "rotate"
  const title = { pause: "暂停规则", resume: "恢复规则", cancel: routine(rule) ? "删除规则" : "取消等待", rotate: "重新生成密钥" }[action]
  if (action === "pause" || action === "resume") {
    ctx.closeModal()
    return ctx.save({ path, data, success: action === "pause" ? "规则已暂停" : "规则已恢复" })
  }
  let result
  ctx.dialog({ title, eyebrow: rule.name,
    fields: [warning(rotate ? "原密钥将立即失效。请同步更新发送端的密钥。" :
      rule.ciMode === "repair" ? "将解除 CI 验收限制并停止自动打回。已派发的修复任务会继续执行。" :
      "此操作不可撤销。已创建的工单与已开始的执行都会保留。")],
    actions: [submit("确认" + title, null, "", rotate ? "primary" : "danger")],
    watch: b => b.automations.find(r => r.id === rule.id)?.revision,
    onSubmit: () => ({ path, data, after: response => { result = response },
      success: rotate ? null : "操作已完成", reopen: fresh => { if (rotate) showHook(fresh, result, rule) } }),
  })
}

const openRule = (ctx,rule) => ctx.tab==="rules" ? ctx.openAutomation(rule.projectId,rule.id) : detail(ctx,rule.id)

function runRow(ctx, rule, run, compact = false) {
  return h("div", "auto-run",
    h("div", "row", icon(run.status === "fired" ? "check" : run.status === "attention" ? "warning" : "history"),
      !compact && button(rule.name, null, () => openRule(ctx,rule), "quiet truncate"),
      h("span", "grow", statuses[run.status]), timestamp(run.at)),
    actionLink(run, rule),
    run.eventId && h("code", "hint", "事件 " + run.eventId), run.reason && hint(run.reason),
    ticketLink(ctx, run.ticketId))
}

function detail(ctx, id) {
  const rule = ctx.board.automations.find(r => r.id === id)
  if (!rule) return ctx.closeModal()
  const { template, status } = rule
  const manage = ctx.can("manage") || (!routine(rule) && ctx.board.user.id === rule.actor)
  const controls = manage && !["cancelled", "fired"].includes(status)
  const pause = status === "waiting"
  const line = (label, content) => content && h("div", "auto-fact", h("span", "", label), h("div", "", content))
  const revision = rule.dispatch?.botRevision ?? rule.dispatch?.workflowRevision
  ctx.dialog({ title: rule.name, eyebrow: projectName(ctx.board) + " · " + kinds[rule.kind] + " · " + stateName(rule), drawer: true, className: "automation-detail",
    fields: [
      controls && routine(rule) && h("div","row",
        rule.actor===ctx.board.user.id && button("编辑规则","edit",()=>createRule(ctx,null,rule),"quiet"),
        pause && button("立即运行","play",()=>{
          const command=receipt()
          ctx.dialog({title:"立即运行",fields:[hint("现在新建一张工单并派给「"+rule.targetName+"」。不改变下一次计划。")],
            actions:[submit("确认运行","play")],onSubmit:()=>command("automations/"+id+"/run",{revision:rule.revision})})
        })),
      rule.cron && hint(rule.cron+" · "+rule.timezone+" · 接下来三次（本机时间） "+rule.upcoming.map(fullDate).join("、")),
      status === "attention" ? warning(rule.reason || "请核对触发条件。") : rule.reason && hint(rule.reason),
      h("div", "auto-facts", line("触发条件", trigger(ctx.board, rule)), line("创建人", rule.actorName),
        line("匹配事件",rule.eventType),
        line("执行目标", rule.targetName && rule.targetName + (revision ? " · v" + revision : "")),
        line("下次触发", rule.nextAt && fullDate(rule.nextAt)), line("等待截止", rule.deadline && fullDate(rule.deadline)),
        line("最近触发", rule.lastRunAt && fullDate(rule.lastRunAt)),
        line("绑定提交", rule.sha && h("code", "", rule.sha)),
        line("自动打回", rule.ciMode === "repair" && (rule.repairs || 0) + " / " + rule.maxRepairs + " 次"),
        line("工单", ticketLink(ctx, rule.ticketId))),
      rule.instruction && h("div", "", h("h3", "", rule.ciMode === "repair" ? "打回时的修复要求" : "续接要求"), h("p", "prose", rule.instruction)),
      template && h("div", "auto-template", h("h3", "", "工单模板"), h("strong", "", template.title),
        template.description && h("p", "prose", template.description), hint("验收标准"), h("p", "prose", template.acceptance)),
      h("section", "auto-history", h("h3", "", "运行记录"), rule.runs.length ?
        rule.runs.map(run => runRow(ctx, rule, run, true)) : hint("暂无运行记录。")),
    ],
    actions: controls ? [
      button(routine(rule) ? "删除规则" : "取消等待", "trash", () => execute(ctx, rule, "cancel"), "quiet"),
      (rule.kind === "webhook" || rule.kind === "ci" && !rule.connectionId && status === "waiting") &&
        button("重新生成密钥", "refresh", () => execute(ctx, rule, "rotate")),
      routine(rule) && button(pause ? "暂停规则" : "恢复规则", pause ? "pause" : "play", () => execute(ctx, rule, pause ? "pause" : "resume")),
    ] : [],
    watch: b => b.automations.find(r => r.id === id), live: next => detail(next, id),
  })
}

function row(ctx, rule, ticket, scopeName) {
  const enabled = rule.status === "waiting"
  const toggle = ctx.tab!=="rules" && routine(rule) && ctx.can("manage") && ["paused", "waiting"].includes(rule.status)
  const switcher = toggle && button(null, null, () => execute(ctx, rule, enabled ? "pause" : "resume"), "auto-switch")
  if (toggle) {
    switcher.title = enabled ? "暂停规则" : "恢复规则"
    switcher.setAttribute("role", "switch")
    switcher.setAttribute("aria-label", switcher.title + " · " + rule.name)
    switcher.setAttribute("aria-checked", String(enabled))
  }
  const at = enabled ? rule.nextAt ?? rule.deadline ?? rule.lastRunAt : rule.updatedAt
  const dateLabel = !enabled ? "更新" : rule.nextAt ? "下次" : rule.deadline ? "截止" : "上次"
  const summary = [scopeName,trigger(ctx.board, rule), rule.targetName,
    (rule.status === "attention" || rule.ciMode === "repair") && rule.reason].filter(Boolean).join(" · ")
  return h("article", { className: "auto-row", "data-status": rule.status, "data-automation": rule.id },
    button([icon(icons[rule.kind]),
      h("span", "auto-copy",
        h("strong", "truncate", ticket && h("code", "", code(ticket) + " "), rule.name),
        h("small", { className: "truncate", title: summary }, summary)),
      h("span", "auto-actor truncate", rule.actorName),
      h("span", "auto-at", at ? [dateLabel + " ", timestamp(at)] : "尚未触发")],
    null, () => openRule(ctx,rule), "auto-open"),
    toggle ? switcher : icon("right"))
}

function automationState({filters,board,tab}) {
  const key = tab === "rules" ? "ruleIndex" : "automation"
  const owner = board.user.id + "/" + board.projectId
  if (filters[key]?.owner !== owner) filters[key] = { owner, tab:"rules", query:"", filter:"all", scope:"" }
  return filters[key]
}

export function automationEditor(ctx,id,preset) {
  const state = automationState(ctx)
  if (id) return detail(ctx,id)
  if (ctx.can("manage")) createRule(ctx,state,null,preset)
}

export function automationPage(ctx) {
  const { board } = ctx
  const directory = ctx.tab==="rules"
  const scopes = ticketDestinations(board)
  const names = new Map(scopes.map(s=>[s.id,s.name]))
  const writable = scopes.filter(s=>scopeActions(board,s.id)?.manage)
  const rules = directory ? board.ruleDirectory : board.automations
  const state = automationState(ctx)
  const scopeKey = s => s.id ?? "none"
  if (!scopes.some(s => scopeKey(s) === state.scope)) state.scope = ""
  const canCreate = () => directory ? writable.some(s => !state.scope || scopeKey(s) === state.scope) : ctx.can("manage")
  const tickets = new Map(board.tickets.map(t => [t.id, t]))
  const tabs = { rules:"自动化规则", ...(!directory && board.projectId && {waits:"工单等待"}), history:"运行记录" }
  function add(preset) {
    if (!canCreate()) return
    if (!directory) return createRule(ctx,state,null,preset)
    const selected = writable.find(s=>scopes.length === 1 || scopeKey(s)===state.scope)
    if (selected) return ctx.openAutomation(selected.id,null,preset)
    ctx.dialog({title:"新建自动化规则",eyebrow:"选择目标范围",
      fields:[hint("规则在工作空间统一管理。每次触发只会使用目标范围内已授权的智能体和工作流。"),
        writable.map(s=>button(s.name,s.id?"folder":"stack",()=>{
          ctx.closeModal()
          ctx.openAutomation(s.id,null,preset)
        },"result"))],watch:b=>[b.projectActions,b.workspaceActions,b.projects]})
  }
  if (!Object.hasOwn(tabs,state.tab)) state.tab="rules"
  const bar = h("div", "row auto-bar")
  const results = h("div", { className: "auto-results", "aria-live": "polite" })
  const root = h("section", { id: "automations", "aria-label": directory?"工作空间自动化":board.projectId?"项目自动化":"无项目自动化" },
    h("div","row",directory ? [h("span","grow hint","定时或 Webhook 触发 · 每次创建独立工单"),
      button("查看单次预约","clock",()=>ctx.navigate("scheduled"),"quiet")] :
      [button("全部自动化","back",()=>ctx.navigate("rules"),"quiet"),hint(projectName(board))]),
    bar, !directory && board.intake.paused && warning("项目接单已暂停。恢复前不会自动派工。"), results)
  const query = h("input", { type: "search", value: state.query, "aria-label": "搜索自动化", placeholder: "搜索自动化" })
  const search = h("label", "search", icon("search"), query)
  query.oninput = () => { state.query = query.value; draw() }

  function toolbar() {
    const actions = Object.entries(tabs).map(([key, name]) => {
      const tab = button(name, null, () => {
        Object.assign(state, { tab: key, query: "", filter: "all" })
        query.value = ""
        toolbar()
        draw()
      }, "quiet")
      tab.setAttribute("aria-pressed", String(key === state.tab))
      return tab
    })
    const waits = state.tab === "waits"
    const type = h("select", { "aria-label": "筛选触发方式" }, new Option("全部类型", "all"),
      Object.entries(kinds).filter(([kind]) => state.tab === "history" || routine({ kind }) !== waits)
        .map(([key, name]) => new Option(name, key, false, key === state.filter)))
    type.onchange = () => { state.filter = type.value; draw() }
    const destination=h("select",{"aria-label":"筛选目标范围"},new Option("全部范围",""),
      scopes.map(s=>new Option(s.name,s.id??"none",false,(s.id??"none")===state.scope)))
    destination.onchange=()=>{state.scope=destination.value;toolbar();draw()}
    const create = waits ? ctx.can("dispatch") && button("新建等待", "plus", () => chooseTicket(ctx), "primary")
      : state.tab === "rules" && canCreate() && button("新建规则", "plus", () => add(), "primary")
    bar.replaceChildren(...actions, h("span", "grow"), search, type)
    if (directory) bar.append(destination)
    if (create) bar.append(create)
  }

  function noMatches() {
    return empty("search", "没有匹配的结果", "请更换关键词或筛选条件。",
      button("清除筛选", "cross", () => {
        Object.assign(state,{query:"",filter:"all"})
        query.value = ""
        toolbar()
        draw()
      }, "light"))
  }

  function draw() {
    const q = state.query.trim().toLowerCase()
    const searching = q || state.filter !== "all"
    const matches = rule => (state.filter === "all" || state.filter === rule.kind)
    const text = rule => {
      const t = tickets.get(rule.ticketId)
      return [rule.name, names.get(rule.projectId), rule.actorName, rule.targetName, rule.template?.title, trigger(board, rule),
        t && code(t), t?.title].join(" ").toLowerCase()
    }
    const filtered = rules.filter(rule=>matches(rule) && (!state.scope || (rule.projectId??"none")===state.scope))
    if (state.tab === "history") {
      const runs = filtered.flatMap(rule => rule.runs.map(run => ({ rule, run })))
        .filter(({ rule, run }) => !q || [text(rule), run.eventId, run.reason].join(" ").toLowerCase().includes(q))
        .sort((a, b) => b.run.at.localeCompare(a.run.at))
      results.replaceChildren(...(runs.length ? [hint("每条规则和等待显示最近 20 条记录。"),
        ...runs.map(({ rule, run }) => runRow(ctx, rule, run))] :
        [searching ? noMatches() : empty("history", "暂无运行记录", "触发结果和关联工单会显示在这里。")]))
      return
    }
    const regular = state.tab === "rules"
    const visible = filtered.filter(rule => routine(rule) === regular && rule.status !== "cancelled" && (!q || text(rule).includes(q)))
    const sections = ["attention", "waiting", "paused", "fired"].flatMap(status => {
      const group = visible.filter(r => r.status === status)
      return !group.length ? [] : h("section", "auto-section",
        h("h3", "", stateName(group[0]), h("span", "", group.length)),
        group.map(rule => row(ctx, rule, tickets.get(rule.ticketId), directory && names.get(rule.projectId))))
    })
    if (!sections.length) sections.push(
      searching ? noMatches() :
      regular ? empty("clock", "还没有自动化规则",
        canCreate() ? "每次触发都会创建并派发工单。选择模板后可修改内容和执行目标。" : "管理员创建的规则会显示在这里。",
        canCreate() && h("div","auto-presets",presets.map(preset =>
          button([h("strong","",preset.name),h("small","hint",preset.title)],icons[preset.kind],()=>add(preset),"light")))) :
      empty("history", "还没有等待中的工单", "可在工单详情设置等待子工单、指定成员回复或 CI 通过。"))
    results.replaceChildren(...sections)
  }
  toolbar()
  draw()
  return root
}
