import { preferencePage, settingsPages } from "./preferences.js"
import { activity, directory, inbox, overview } from "./projects.js"
import { libraryPage } from "./library.js"
import { notificationPage } from "./notifications.js"
import { documentsPage } from "./workspace-documents.js"
import { chatPage, personalPage } from "./chat.js"
import { repositoryList } from "./repositories.js"
import { statisticsPage } from "./statistics.js"
import { connectionsPage, usagePage } from "./connections.js"
import { squadPage } from "./collaboration.js"
import { automationPage } from "./automations.js"
import { renderWork } from "./work.js"
import { triageList } from "./triage.js"
import { ticketPage } from "./ticket.js"
import { workspaceWorkflows } from "./workflows.js"
import { allViews } from "./saved-views.js"
import { access, bots, devices, projectSkills, teams } from "./settings.js"
import { knowledge } from "./knowledge.js"
import { projectGuide } from "./device-guide.js"

// Navigation, data requirements and rendering share one page definition.
// A project filter (e.g. Triage) never grants the page project context.
const space = (label, glyph, render, options) => ({ label, glyph, render, scope:"workspace", section:"work", ...options })
const project = (label, glyph, render, options) => ({ label, glyph, render, scope:"project", section:"work", ...options })
const team = (label, glyph, render, group, options) =>
  space(label, glyph, render, { section:"bots", group, library:true, ownToolbar:true, ...options })

const resource = (label, glyph, group, options) =>
  team(label, glyph, libraryPage, group, { view:"directory", ...options })

export const pages = {
  agents: resource("全部智能体","bot","智能体",{agent:true}),
  myAgents: resource("我的智能体","person","智能体",{agent:true}),
  squads: team("智能体小队","group",squadPage,"智能体"),
  runtimes: resource("执行环境","device","资源"),
  librarySkills: resource("Skills","skill","资源"),
  mcp: resource("MCP","workflow","资源"),
  teams: team("成员与团队","group",teams,"管理",{admin:true,ownToolbar:false}),
  statistics: team("统计","levels",statisticsPage,"管理",{library:false,hub:"statistics",view:"statistics"}),

  personal: space("个人对话","chat",personalPage,{section:"chat",library:true,hub:"personal",view:"personal",detail:"chat",ownToolbar:true}),
  documents: space("知识库","doc",(ctx,bar,extra)=>documentsPage(ctx,bar,extra.rail),
    {section:"knowledge",hub:"documents",view:"documents",detail:"doc",ownToolbar:true}),
  notifications: space("通知","bell",notificationPage),
  triage: space("待分配 · Triage","triage",(ctx,bar,extra)=>triageList(ctx,extra.triageProject)),
  inbox: space("待我验收","inbox",inbox),
  checks: space("待核对","warning",renderWork),
  views: space("全部视图","stack",allViews,{ownToolbar:true}),
  projects: space("全部项目","portfolio",directory,{guest:true,view:"projects"}),
  issues: space("全部工单","tasks",renderWork),
  mine: space("我的工作","person",renderWork),
  created: space("我创建的","new",renderWork),
  subscribed: space("已订阅","star",renderWork),
  running: space("运行中","bot",renderWork),
  scheduled: space("已预约","calendar",renderWork),
  unfiled: space("无项目","inbox",renderWork),
  workflows: space("工作流","workflow",workspaceWorkflows,{ownToolbar:true}),
  rules: space("自动化","clock",automationPage,{hub:"ruleDirectory"}),
  ...Object.fromEntries(Object.entries(settingsPages).map(([key,[label,glyph]]) =>
    [key,space(label,glyph,preferencePage,{section:"preferences",guest:true,view:"preferences"})])),

  overview: project("概览","dashboard",overview,{guest:true,pinned:true}),
  board: project("工单","board",ctx=>renderWork(ctx),{guest:true,pinned:true}),
  activity: project("动态","history",activity,{guest:true}),
  goals: project("目标","target",ctx=>renderWork(ctx),{guest:true}),
  bots: project("智能体","bot",bots),
  chat: project("项目对话","chat",chatPage,{permission:"dispatch",pinned:true}),
  automations: project("自动化","clock",automationPage,{scope:"optional",unscopedLabel:"无项目自动化"}),
  usage: project("运行统计","pulse",usagePage),
  repositories: project("Git 仓库","git",repositoryList,{permission:"manage"}),
  connections: project("项目连接","workflow",connectionsPage,{permission:"manage"}),
  skills: project("Skill","skill",projectSkills),
  knowledge: project("知识库","book",knowledge),
  devices: project("执行设备","device",devices),
  cli: project("设备接入","terminal",projectGuide),
  access: project("项目权限","lock",access,{permission:"manage"}),
  ticket: project("工单","tasks",(ctx,bar,extra)=>ticketPage(ctx,extra.ticket),{scope:"optional",guest:true}),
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
  const { library, hub } = pages[key]
  return (!board.view || board.view === pages[key].view) && (!library || board.library) && (!hub || board[hub])
}

export function pageParams(key, params, url) {
  const { library, agent, hub, view } = pages[key]
  if (view && (params.has("scope") || view === "documents")) params.set("view",view)
  if (library) params.set("library","1")
  if (agent && url.get("agent")) params.set("agent",url.get("agent"))
  if (hub) params.set("hub",key)
  return params
}
