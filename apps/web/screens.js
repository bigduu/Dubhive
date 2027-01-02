import { preferencePage } from "./preferences.js"
import { directory, inbox } from "./projects.js"
import { activity, overview } from "./project-detail.js"
import { workspacePlugins } from "./workspace-plugins.js"
import { libraryPage } from "./library.js"
import { notificationPage } from "./notifications.js"
import { documentsPage } from "./workspace-documents.js"
import { chatPage, personalPage } from "./chat.js"
import { repositoryList } from "./repositories.js"
import { statisticsPage } from "./statistics.js"
import { connectionsPage, usagePage } from "./connections.js"
import { squadPage } from "./collaboration.js"
import { automationPage } from "./automations.js"
import { goals } from "./goals.js"
import { renderWork } from "./work.js"
import { triageList } from "./triage.js"
import { ticketPage } from "./ticket.js"
import { workspaceWorkflows } from "./workflows.js"
import { allViews } from "./saved-views.js"
import { access, bots, devices, projectSkills, teams } from "./settings.js"
import { knowledge } from "./knowledge.js"
import { projectGuide } from "./device-guide.js"

// Only this layer imports page renderers. Menus, routing and access checks
// can use the page catalog without loading another page's implementation.
export const screens = {
  directory, library:libraryPage, plugins:workspacePlugins, teams, squads:squadPage, statistics:statisticsPage,
  personal:personalPage, documents:(ctx,bar,extra)=>documentsPage(ctx,bar,extra.rail),
  notifications:notificationPage, triage:(ctx,bar,extra)=>triageList(ctx,extra.triageProject),
  inbox, work:renderWork, views:allViews, workflows:workspaceWorkflows,
  automations:automationPage, preferences:preferencePage,
  overview, goals, board:ctx=>renderWork(ctx), activity, bots, chat:chatPage,
  usage:usagePage, repositories:repositoryList, connections:connectionsPage,
  skills:projectSkills, knowledge, devices, cli:projectGuide, access,
  ticket:(ctx,bar,extra)=>ticketPage(ctx,extra.ticket),
}
