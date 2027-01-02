import { configureNative } from './native-projects.js'
import { check } from './data.js'
import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { commandContext } from './workspace-context.js'
import { completePairing } from './client-commands.js'
import { configureCatalog } from './ticket-catalog.js'
import { defineField } from './ticket-fields.js'
import { tableEdit, tableUndo } from './table.js'

// Read the actor inside the transaction. A caller can select a target, never
// an identity or an inherited project grant.
export function memberCommands({ access, setup, search, personalAgents, drafts, preferences, tickets,
  resourceCommand, catalog, addresses, editTicket, subscription, store, notifications, views, scoped }) {
  return function memberCommand(req, path, body, origin, event) {
    if (path==='/api/search') return search(access.snapshot(req),body.query)
    const user = access.current(req)
    check(user, '请先登录。', 401)
    if (path === '/api/model-profiles') return setup.models.request(user,body)
    if (path === '/api/plugins/clients') return setup.request(user,body)
    if (path === '/api/account/agent-drafts') return personalAgents(user,body)
    if (path === '/api/account/ticket-drafts') return drafts(user,body)
    if (path === '/api/account/preferences') return preferences.save(user,body)
    check(!user.guest || path.startsWith('/api/projects/') || path==='/api/notifications',
      '访客只能查看已获授权的项目。',403)
    const moving = /^\/api\/tickets\/([^/]+)\/move$/.exec(path)
    if (moving) return tickets.move(user,moving[1],body,event)
    const resource = /^\/api\/library\/(grant|revoke|use|unuse|member|pair|skills|bots|devices\/[^/]+\/(?:refresh|revoke))$/.exec(path)
    if (resource) {
      const result=resourceCommand(user,resource[1],body,event,origin)
      return resource[1] === 'pair' ? completePairing(result, origin, addresses) : result
    }
    const sharedDoc = /^\/api\/workspace\/(knowledge(?:\/(?:folders|restore|history|discussion|comment))?)$/.exec(path)
    if (sharedDoc) return catalog.workspaceDocument(user,sharedDoc[1],body)
    const privateDoc = /^\/api\/me\/(knowledge(?:\/(?:folders|restore|history|publish|search))?)$/.exec(path)
    if (privateDoc) return catalog.privateDocument(user,privateDoc[1],body)
    if (path === '/api/tickets/undo') return tableUndo(user, body, access, editTicket, store, event)
    if (path === '/api/tickets/edit') return tableEdit(user, body, access, editTicket, store, event)
    if (path === '/api/notifications') return notifications.command(user, body)
    const view = /^\/api\/views(?:\/([^/]+)(\/delete)?)?$/.exec(path)
    if (view) return views.command(user, view[1], !!view[2], body, event)
    const [p, route] = commandContext(path)
    if (p === WORKSPACE_SCOPE) check(body.projectId == null, '工单或对话的上下文不一致。',409)
    // Opening a ticket needs no directory snapshot, project notification or execution update.
    const personal = /^tickets\/([^/]+)\/(follow|read|pin)$/.exec(route)
    if (personal) return subscription(user, p, personal[1], personal[2], body)
    return scoped(access.commandScope(user,p), route, body, origin, event)
  }
}

export function scopedCommands({ chatCommand, projectDocument, repos, recheck, links, automations, configureCapacity,
  artifacts, workflowCommand, store, layout, order, ticketCommand, recheckWork, projectResource, addresses }) {
  return function scopedCommand(scope, route, body, origin, event) {
    const p = scope.projectId
    if (route.startsWith('collaboration/')) {
      Object.assign(event,{ project:p, action:route })
      return chatCommand(scope, route, body)
    }
    if (route === 'knowledge/history' || route === 'knowledge/discussion') return projectDocument(scope,route,body)
    if (route.startsWith('chats/')) {
      if (route === 'chats/ticket') Object.assign(event, { project:p, action:'tickets' })
      return chatCommand(scope, route, body)
    }
    Object.assign(event, { project: p, action: route })
    if (route === 'knowledge' || route.startsWith('knowledge/')) return projectDocument(scope,route,body)
    if (route === 'native-projects') {
      const result = configureNative(store,scope,body)
      recheck(p)
      return result
    }
    if (route === 'repositories') {
      const repo=repos.save(scope,body)
      recheck(p)
      return repo
    }
    if (route === 'repositories/retry') return repos.retry(scope,body)
    if (route === 'connections') return links.command(scope,body)
    if (route === 'automations' || route.startsWith('automations/')) return automations.command(scope, route, body, links.bind)
    if (route === 'capacity') return configureCapacity(scope,body)
    const upload = /^tickets\/([^/]+)\/artifacts$/.exec(route)
    if (upload) return artifacts.upload(scope, upload[1], body)
    if (route === 'workflows' || route.startsWith('workflows/')) {
      const result = workflowCommand(scope, route, body)
      if (route === 'workflows') {
        recheckWork(p === WORKSPACE_SCOPE ? null : p)
        automations.recheck(p === WORKSPACE_SCOPE ? null : p)
      }
      return result
    }
    if (route === 'ticket-catalog') return configureCatalog(store,layout,scope,body)
    if (route === 'ticket-fields') return defineField(store, scope, body)
    if (route === 'columns') return layout.save(scope, body)
    const move = /^tickets\/([^/]+)\/order$/.exec(route)
    if (move) return order.move(scope, move[1], body, layout.snapshot(p).boardColumns)
    if (route === 'goals' || route === 'tickets' || route.startsWith('tickets/')) {
      if (route === 'tickets/intake' && body.paused === false) automations.tick(p)
      return ticketCommand(scope, route, body)
    }
    const result = projectResource(scope, route, body, origin, event)
    if (route === 'pair') return completePairing(result, origin, addresses)
    if (route === 'bots' || route.endsWith('/revoke')) {
      recheck(p)
    }
    return result
  }
}

// Device reports, their successors and due automations commit together.
// Publish only after a successful commit, never from a rolled-back command.
export function commandTransaction(db, automations, events) {
  const commit = db.transaction((run, event) => {
    const result = run(event)
    if (event.project && !['poll','progress'].includes(event.action)) automations.tick(event.project)
    for (const project of event.projects ?? []) automations.tick(project)
    return result
  })
  return run => {
    const event = {}
    const result = commit.immediate(run, event)
    if (event.refresh) events.recheck()
    if (event.project) events.notify(event.project, event.action)
    for (const project of event.projects ?? []) events.notify(project, 'edit')
    return result
  }
}
