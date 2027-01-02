export const settingsPages = {
  preferences: ["偏好设置", "display"],
  appearance: ["外观", "sun"],
  shortcuts: ["快捷键", "command"],
}

// The screen defaults to the page key. Filters never grant project access.
const space = (label, glyph, options) => ({ label, glyph, scope:"workspace", section:"work", ...options })
const project = (label, glyph, options) => ({ label, glyph, scope:"project", section:"work", ...options })
const team = (label, glyph, group, options) =>
  space(label, glyph, { section:"bots", group, library:true, ownToolbar:true, ...options })
const resource = (label, glyph, group, options) =>
  team(label, glyph, group, { screen:"library", view:"directory", ...options })
const issues = (label, glyph) => space(label, glyph, { screen:"work", collection:true })

export const pages = {
  agents: resource("全部智能体","bot","智能体",{agent:true}),
  myAgents: resource("我的智能体","person","智能体",{agent:true}),
  squads: team("智能体小队","group","智能体"),
  runtimes: resource("执行环境","device","资源"),
  librarySkills: resource("Skills","skill","资源"),
  mcp: resource("MCP","workflow","资源"),
  plugins: team("插件管理","cube","管理",{admin:true,library:false,view:"plugins",viewOnly:true}),
  teams: team("成员与团队","group","管理",{admin:true,ownToolbar:false}),
  statistics: team("统计","levels","管理",{library:false,hub:"statistics",view:"statistics"}),

  personal: space("个人对话","chat",{section:"chat",library:true,hub:"personal",view:"personal",detail:"chat",ownToolbar:true}),
  documents: space("知识库","doc",{section:"knowledge",hub:"documents",view:"documents",detail:"doc",ownToolbar:true}),
  notifications: space("通知","bell"),
  triage: space("待分配 · Triage","triage"),
  inbox: space("待我验收","inbox"),
  checks: issues("待核对","warning"),
  views: space("全部视图","stack",{ownToolbar:true}),
  projects: space("全部项目","portfolio",{screen:"directory",collection:true,guest:true,view:"projects"}),
  issues: issues("全部工单","tasks"),
  mine: issues("我的工作","person"),
  created: issues("我创建的","new"),
  subscribed: issues("已订阅","star"),
  running: issues("运行中","bot"),
  scheduled: issues("已预约","calendar"),
  unfiled: issues("无项目","inbox"),
  workflows: space("工作流","workflow",{ownToolbar:true}),
  rules: space("自动化","clock",{screen:"automations",hub:"ruleDirectory"}),
  ...Object.fromEntries(Object.entries(settingsPages).map(([key,[label,glyph]]) =>
    [key,space(label,glyph,{section:"preferences",guest:true,screen:"preferences",view:"preferences"})])),

  overview: project("概览","dashboard",{guest:true,pinned:true}),
  board: project("工单","board",{guest:true,pinned:true,collection:true}),
  activity: project("动态","history",{guest:true}),
  goals: project("目标","target",{guest:true}),
  bots: project("智能体","bot"),
  chat: project("项目对话","chat",{permission:"dispatch",pinned:true}),
  automations: project("自动化","clock",{scope:"optional",unscopedLabel:"无项目自动化"}),
  usage: project("运行统计","pulse"),
  repositories: project("Git 仓库","git",{permission:"manage"}),
  connections: project("项目连接","workflow",{permission:"manage"}),
  skills: project("Skill","skill"),
  knowledge: project("知识库","book"),
  devices: project("执行设备","device"),
  cli: project("设备接入","terminal"),
  access: project("项目权限","lock",{permission:"manage"}),
  ticket: project("工单","tasks",{scope:"optional",guest:true}),
}

const entries = Object.entries(pages)
export const projectLinks = entries.filter(([key,p])=>p.scope !== "workspace" && key !== "ticket")
export const workspaceTabs = entries.filter(([,p])=>p.scope === "workspace" && p.section !== "preferences")
export const teamGroups = [...new Set(workspaceTabs.filter(([,p])=>p.section === "bots").map(([,p])=>p.group))]

export const localView = key => pages[key].scope !== "workspace"
export const routeProject = (key,id) => localView(key) || pages[key].detail ? id : null

// This only controls visible navigation. Each endpoint rechecks access.
export function canOpen(key, board) {
  const page = pages[key]
  if (board.user.guest && !page.guest) return false
  if (page.admin && !board.user.admin) return false
  return !page.permission || board.permissions.includes(page.permission)
}

export function resolveView(params) {
  const view = params.get("view")
  if (params.get("ticket")) return "ticket"
  if (!params.has("project") && view === "knowledge") return "documents"
  if (!params.has("project") && view === "chat") return "personal"
  if (view !== "ticket" && Object.hasOwn(pages,view)) return view
  return params.get("project") ? "overview" : "projects"
}

export function pageReady(key,board) {
  const { library, hub, view, viewOnly } = pages[key]
  return (board.view === view || !board.view && !viewOnly) && (!library || board.library) && (!hub || board[hub])
}

export function pageParams(key, params, url) {
  const { library, agent, hub, view } = pages[key]
  if (view && (params.has("scope") || view === "documents")) params.set("view",view)
  if (library) params.set("library","1")
  if (agent && url.get("agent")) params.set("agent",url.get("agent"))
  if (hub) params.set("hub",key)
  return params
}
