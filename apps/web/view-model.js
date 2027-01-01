import { ticketCode } from "./ticket-code.js"
import { stageOptions, workflowStage } from "./workflow-stages.js"
import { ticketDestinations, unscoped } from "./workspace-context.js"
import { states, priorities } from "./project-profile.js"

export const projectModes = { list: "表格", board: "看板", swimlane: "泳道", timeline: "时间线" }
export const ticketModes = { board: "看板", list: "列表", table: "表格", swimlane: "泳道", gantt: "甘特图" }
export const workScopes = { unfiled:"无项目", issues: "全部工单", mine: "指派给我", created: "我创建的", subscribed: "已订阅", running: "运行中", scheduled: "已预约", checks: "待核对" }
export const phases = { backlog: "待办", queued: "排队中", scheduled: "已预约", running: "进行中", unknown: "待核对", review: "待验收", accepted: "已验收", duplicate:"重复" }
// Duplicate tickets form a read-only group, never a handoff destination.
export const ticketColumns = (board,rows) => rows.some(t=>t.status==="duplicate")
  ? [...board.boardColumns, {id:"duplicate",name:phases.duplicate,stage:"duplicate"}] : board.boardColumns
export const priorityOrder = ["urgent", "high", "medium", "low", "none"]
export const defaultDirection = key => ["priority", "progress", "updatedAt", "createdAt", "total"].includes(key) ? "desc" : "asc"
export const shape = mode => ({ table: "display", gantt: "timeline" }[mode] || mode)
const projectFields = { name: "名称", priority: "优先级", status: "状态", progress: "进度", leadId: "负责人",
  total: "工单数", startDate: "开始日期", targetDate: "目标日期", updatedAt: "最近活动", createdAt: "创建时间" }
const issueFields = { title: "标题", stage: "流程阶段", number: "编号", status: "状态", priority: "优先级", assignee: "负责人",
  project: "项目", dueDate: "截止日期", startDate: "开始日期", labels: "标签", createdAt: "创建时间", updatedAt: "更新时间",
  bot: "执行智能体", creator: "创建者", goal: "目标", workflow: "工作流", parent:"父工单", childCount:"子任务进度", dependencyCount: "前置工单" }
const byName = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" })
const selected = (choices, key, fallback) => typeof key === "string" && Object.hasOwn(choices, key) ? key : fallback
const unique = values => Array.from(new Set(values))
const no = "without"
const dates = { missing: "无日期", exists: "已设置", today: "今天", tomorrow: "明天", week: "本周",
  next7: "未来 7 天", last7: "过去 7 天", month: "本月", last30: "过去 30 天" }
const localDate = value => {
  if (!value || /^\d{4}-\d{2}-\d{2}$/.test(value)) return value
  const d = new Date(value)
  return [d.getFullYear(), String(d.getMonth()+1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-")
}
export function dateKeys(value, today, open) {
  if (!value) return ["missing"]
  const day = localDate(value)
  const diff = (Date.parse(day) - Date.parse(today)) / 86400000
  const dow = (new Date(today).getUTCDay() + 6) % 7
  return ["exists", open && diff < 0 && "late", diff === 0 && "today", diff === 1 && "tomorrow",
    diff + dow >= 0 && diff + dow < 7 && "week", diff >= 0 && diff < 7 && "next7",
    diff <= 0 && diff > -7 && "last7", diff <= 0 && diff > -30 && "last30",
    day.slice(0,7) === today.slice(0,7) && "month"].filter(Boolean)
}

function records(board, project, local) {
  const names = new Map(ticketDestinations(board).map(p => [p.id,p.name]))
  if (project) {
    const active = new Map()
    for (const t of board.workIndex) {
      if ((active.get(t.projectId) || "") < t.updatedAt) active.set(t.projectId, t.updatedAt)
    }
    return board.projects.map(item => {
      const p = board.profiles[item.id], s = board.stats[item.id]
      return { ...p, ...s, ...item, progress: s.total ? s.accepted / s.total : null,
        updatedAt: [p.updatedAt,active.get(item.id)].filter(Boolean).sort().at(-1) }
    })
  }
  const index = new Map(board.workIndex.map(row => [row.id, row]))
  const columns = new Map()
  if (local) for (const c of board.boardColumns) {
    for (const id of board.ticketOrder[c.id].ids) columns.set(id, { column:c, position:columns.size })
  }
  return (local ? board.tickets : board.workIndex).map(ticket => {
    const row = index.get(ticket.id) ?? ticket
    const placement = columns.get(ticket.id)
    const projectId = local ? board.projectId : row.projectId
    const assignee = row.assigneeId ? "member:" + row.assigneeId : row.botId && row.status !== "backlog" ? "bot:" + row.botId : no
    return { ...row, ...ticket, ...workflowStage(row,board), projectId, project: names.get(projectId), projectStatus: unscoped(projectId) ? no : board.profiles[projectId].status,
      columnId: placement?.column.id ?? row.columnId, columnName: placement?.column.name ?? row.columnName,
      position: placement?.position ?? columns.size,
      priority: row.priority ?? "none", labels: row.labels ?? [], assignee, actor: assignee.split(":")[0],
      owner: assignee === no ? "未指派" : (row.assigneeName || row.botName || "未指派"),
      parent:row.parentId || no, childCount:row.childCount ?? 0, childAccepted:row.childAccepted ?? 0,
      code: ticketCode(ticket.number) + (row.originalNumber ? " → " + ticketCode(row.originalNumber) : ""), bot: row.botId || no, goal: row.goalId || no,
      workflow: row.workflowId || no, creator: row.creatorId || no,
      state: row.needsCheck ? "check" : row.needsTriage ? "triage" :
        row.botId && row.status === "running" ? "running" : ["queued","scheduled"].includes(row.status) ? "pending" : "idle",
    }
  })
}

export function collection(board, tab, now = new Date()) {
  const project = tab === "projects", local = tab === "board"
  const scope = project || local ? tab : "issues"
  const all = records(board, project, local)
  const attributes = project ? [] : local ? board.ticketFields || [] : board.ticketCatalog?.fields ?? []
  const extra = Object.fromEntries(attributes.map(f=>[f.id,f.name]))
  const fields = project ? projectFields : { ...issueFields, ...extra }
  for (const row of all) for (const f of attributes) row[f.id] = row.attributes?.[f.id]
  const modes = project ? projectModes : ticketModes
  const groups = project ? { status: "状态", priority: "优先级", leadId: "负责人" } :
    { status: "状态", stage: "流程阶段", assignee: "负责人 / 智能体", ...(!local && {project: "项目"}), priority: "优先级", bot: "执行智能体", goal: "目标", parent: "父工单", workflow: "工作流", creator: "创建者" }
  const filters = new Map()
  const today = localDate(now)
  function field(key, title, glyph, labels, value = r => r[key], date = false) {
    const options = labels instanceof Map ? labels : new Map(Object.entries(labels))
    const counts = new Map()
    const values = new Map()
    for (const r of all) {
      const keys = [value(r)].flat().map(x => x || no)
      values.set(r.id, keys)
      for (const id of keys) counts.set(id, 1 + (counts.get(id) ?? 0))
    }
    filters.set(key, { key, title, glyph, options, counts, values, date })
  }
  const dynamic = (id, name, fallback, list = all) => {
    const result = new Map()
    if (fallback) result.set(no, fallback)
    for (const r of list) if (r[id] && r[id] !== no && r[name]) result.set(r[id], r[name])
    return result
  }
  const date = (key, late = false) => field(key, fields[key], "calendar",
    late ? { late: "已逾期", ...dates } : dates, r => dateKeys(r[key], today, late && !["accepted","duplicate","completed","cancelled"].includes(r.status)), true)
  for (const f of attributes) {
    const choices = new Map([[no,"未设置"]])
    for (const value of f.type==="select" ? f.options : all.map(row=>row[f.id])) {
      if (value) choices.set("attr:"+value,value)
    }
    field(f.id,f.name,"tag",choices,r=>r[f.id] ? "attr:"+r[f.id] : no)
  }
  if (!project) field("actor", "负责人类型", "group", { member: "成员", bot: "智能体", without: "未指派" })
  field("status", "状态", "pulse", project ? states : phases)
  if (!project) field("stage", "流程阶段", "workflow", stageOptions(board,all,local))
  if (local) field("column", "看板列", "board", new Map(ticketColumns(board,all).map(c => [c.id, c.name + (c.hidden ? "（已隐藏）" : "")])), r => r.columnId)
  if (!project) field("state", "执行与分配", "bot", { triage: "待分配", pending: "已排队或预约", running: "智能体执行中", idle: "无活跃执行", check: "待核对" })
  if (!project) {
    field("reading","阅读状态","book",{unread:"未读",read:"已读"},r=>r.unread?"unread":"read")
    field("follow","订阅","bell",{yes:"已订阅",no:"未订阅"},r=>r.subscribed?"yes":"no")
  }
  field("priority", "优先级", "levels", new Map(priorityOrder.map(k => [k, priorities[k]])))
  if (project) {
    field("leadId", "负责人", "person", dynamic("leadId", "leadName", "未指定"))
    field("progress", "进度", "pulse", { empty: "无工单", new: "尚未验收", active: "部分验收", done: "全部验收" },
      r => !r.total ? "empty" : !r.accepted ? "new" : r.total === r.accepted ? "done" : "active")
    date("targetDate", true)
  } else {
    field("assignee", "负责人", "person", dynamic("assignee", "owner", "未指派"))
    field("creator", "创建者", "new", dynamic("creator", "creatorName", "未知创建者"))
    if (!local) {
      field("project", "项目", "folder", dynamic("id", "name", "无项目", ticketDestinations(board)), r => r.projectId)
      field("projectStatus", "项目状态", "portfolio", { ...states, [no]: "无项目" })
    }
    field("bot", "执行智能体", "bot", dynamic("bot", "botName", "无执行智能体"))
    field("workflow", "工作流", "workflow", dynamic("workflow", "workflowName", "未使用工作流"))
    field("goal", "目标", "flag", dynamic("goal", "goalTitle", "未归类"))
    field("parent", "父工单", "stack", dynamic("parent", "parentTitle", "无父工单"))
    const labels = new Map([[no, "无标签"]])
    for (const label of unique(all.flatMap(r => r.labels))) labels.set("tag:"+label,label)
    field("labels", "标签", "tag", labels, r => r.labels.length ? r.labels.map(s => "tag:"+s) : no)
    field("relation", "工单关系", "workflow", { yes: "有前置工单", no: "无前置工单",parent:"有子工单",child:"是子工单",root:"顶层工单" },
      r => [r.dependencyCount ? "yes" : "no",r.parentId ? "child" : "root",...(r.childCount ? ["parent"] : [])])
    date("dueDate",true)
  }
  date("startDate")
  date("createdAt")
  date("updatedAt")
  const order = { ...(!project && local && { manual: "手动顺序" }), ...fields }
  delete order.labels
  const props = project ? { priority: "优先级", status: "状态", progress: "进度", leadId: "负责人", total: "工单数", targetDate: "目标日期" } :
    { priority: "优先级", ...(local && { description: "描述" }), assignee: "负责人", startDate: "开始日期", dueDate: "截止日期",
      ...(!local && { project: "项目" }), labels: "标签", childCount:"子任务进度", goal: "目标", workflow: "工作流", bot: "执行智能体", createdAt: "创建时间", ...extra }
  const defaults = {
    mode: local ? "board" : "list", sort: local ? "manual" : tab === "mine" ? "dueDate" : tab === "scheduled" ? "runAt" : "updatedAt",
    dir: local || ["mine","scheduled"].includes(tab) ? "asc" : "desc", group: "none", boardGroup: "status",
    rows: project ? (filters.get("leadId").counts.size > 1 ? "leadId" : "priority") : "assignee", zoom: "week",
    columns: project ? ["name","priority","status","progress","leadId","total","targetDate"] :
      ["title","number","status","priority","assignee",...(!local ? ["project"] : []),"dueDate","labels"],
    props: Object.keys(props).filter(k => !["startDate","description","createdAt"].includes(k)),
    hidden: [], widths: {}, empty: local || project, children:true, term: "", base: local || project ? tab : tab in workScopes ? tab : "issues", tree: { op:"and", nodes:[] },
  }
  if (!local && !project) order.runAt = "预约时间"
  const laneOptions = project ? { leadId: "负责人", priority: "优先级" } :
    { assignee: "负责人 / 智能体", stage:"流程阶段", bot: "执行智能体", priority: "优先级", goal: "目标", parent:"父工单", ...(!local && { project: "项目" }) }
  return { project, local, scope, tab, attributes, fields, groups, modes, filters, order, defaults, all, props, laneOptions, userId: board.user.id }
}

// Treat saved definitions as data. Only known field keys may influence rendering.
export function normalize(model, raw) {
  const d = model.defaults
  const x = raw && typeof raw === "object" ? raw : {}
  const keys = (value, allowed, fallback) => Array.isArray(value)
    ? unique(value.filter(k => typeof k === "string" && Object.hasOwn(allowed, k))) : fallback
  const columns = keys(x.columns, model.fields, d.columns)
  const first = d.columns[0]
  const widths = Object.fromEntries(Object.keys(model.fields).filter(k => Number.isFinite(x.widths?.[k]))
    .map(k => [k, Math.max(72, Math.min(720, x.widths[k]))]))
  let count = 0
  function tree(node, depth) {
    const nodes = []
    if (depth < 4 && Array.isArray(node?.nodes)) for (const item of node.nodes) {
      if (++count > 80) break
      if (Array.isArray(item?.nodes)) {
        const sub = tree(item, depth+1)
        if (sub.nodes.length) nodes.push(sub)
      } else if (model.filters.has(item?.key) && Array.isArray(item.values)) {
        const values = unique(item.values.filter(v => typeof v === "string" && v.length <= 160)).slice(0,300)
        if (values.length) nodes.push({ key:item.key, not:!!item.not, values })
      }
    }
    return { op:node?.op === "or" ? "or" : "and", nodes }
  }
  return { mode:selected(model.modes,x.mode,d.mode), sort:selected(model.order,x.sort,d.sort),
    dir:selected({ asc:1, desc:1 },x.dir,d.dir), group:selected({ none:1,...model.groups },x.group,d.group),
    boardGroup:selected(model.groups,x.boardGroup,d.boardGroup), rows:selected(model.laneOptions,x.rows,d.rows),
    zoom:selected({day:1,week:1,month:1},x.zoom,d.zoom), columns:[first,...columns.filter(k => k!==first)],
    props:keys(x.props,model.props,d.props), hidden:Array.isArray(x.hidden) ? unique(x.hidden.filter(k => typeof k === "string" && k.length < 100)).slice(0,100) : [],
    widths, empty:typeof x.empty === "boolean"?x.empty:d.empty, children:x.children!==false, term:typeof x.term === "string" ? x.term.slice(0,200) : "",
    base:model.scope === "issues" ? selected(workScopes,x.base,d.base) : d.base, tree:tree(x.tree,0) }
}

export function matches(row, model, node) {
  if (node.nodes) return !node.nodes.length || node.nodes[node.op === "or" ? "some" : "every"](n => matches(row,model,n))
  const field = model.filters.get(node.key)
  const keys = field.values.get(row.id)
  const match = node.values.some(value => {
    if (!field.date || !value.startsWith("range:")) return keys.includes(value)
    const [,from,to] = value.split(":")
    const when = localDate(row[node.key])
    return when && (!from || when >= from) && (!to || when <= to)
  })
  return node.not ? !match : match
}

const rank = (order,key) => order.indexOf(key)
export function visibleRows(m, v) {
  const term = v.term.trim().toLocaleLowerCase()
  const items = m.all.filter(r => {
    if (!v.children && r.parentId) return false
    if ((m.tab === "unfiled" || v.base === "unfiled") && !unscoped(r.projectId)) return false
    if (v.base === "created" && r.creatorId !== m.userId) return false
    if (v.base === "subscribed" && !r.subscribed) return false
    if (v.base === "mine" && !(r.assigneeId === m.userId && !["accepted","duplicate"].includes(r.status))) return false
    if (v.base === "checks" && !r.needsCheck) return false
    if (["running","scheduled"].includes(v.base) && r.status !== v.base) return false
    const values = m.project ? [r.name,r.leadName] : [r.code,r.title,r.description,r.owner,r.botName,r.project,r.goalTitle,r.workflowName,r.stageName,...r.labels,...Object.values(r.attributes || {})]
    return (!term || values.join(" ").toLocaleLowerCase().includes(term)) && matches(r,m,v.tree)
  })
  if (v.sort === "manual") return items.sort((a,b) => a.position - b.position)
  const statusOrder = Object.keys(m.project ? states : phases)
  const get = r => {
    if (v.sort === "priority") return r.priority === "none" ? null : -rank(priorityOrder,r.priority)
    if (v.sort === "status") return rank(statusOrder,r.status)
    if (v.sort === "stage" && !m.project) return r.stageRank
    if (v.sort==="childCount") return r.childCount?r.childAccepted/r.childCount:null
    const key = { assignee:"owner", bot:"botName", creator:"creatorName", goal:"goalTitle", parent:"parentTitle", workflow:"workflowName", leadId:"leadName" }[v.sort]
    return r[key || v.sort] ?? null
  }
  return items.sort((a,b) => {
    const x = get(a), y = get(b)
    if (x == null || y == null) return Number(x == null) - Number(y == null)
    return (typeof x === "number" ? x-y : byName.compare(x,y)) * (v.dir === "asc" ? 1 : -1)
  })
}

export function sections(model, items, key, empty = false) {
  if (!key || key === "none") return [{ id:"all", items }]
  const f = model.filters.get(key)
  const buckets = new Map(Array.from(f.options, ([id,label]) => [id,{ id,label,items:[] }]))
  for (const row of items) {
    const id = f.values.get(row.id)[0]
    buckets.get(id)?.items.push(row)
  }
  return [...buckets.values()].filter(s => empty || s.items.length)
}
