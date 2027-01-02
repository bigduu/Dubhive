import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { visibleTicketScopes } from './access-store.js'
import { check, field } from './data.js'
import { searchExcerpt } from './search-excerpt.js'

// Only current ticket text and user comments are searchable. Never include
// execution prompts, private conversations, historical versions or tool logs.
export function workspaceSearch(db, library) {
  const tickets = db.query(`SELECT t.id,t.number,t.projectId,
    t.body->>'title' title,t.body->>'status' status,t.body->>'description' description,
    t.body->>'acceptance' criteria,t.body->>'assigneeName' assignee,a.body->>'botName' agent
    FROM workspace_tickets t LEFT JOIN entities a ON a.kind='assignment' AND a.project=t.scope
      AND a.id=t.body->>'assignmentId'
    WHERE t.scope IN (${visibleTicketScopes}) ORDER BY t.body->>'updatedAt' DESC`)
  const comments = db.query(`SELECT c.id,t.id ticket,c.body->>'body' text
    FROM entities c JOIN workspace_tickets t ON t.id=c.body->>'ticketId' AND t.scope=c.project
    WHERE c.kind='activity' AND c.body->>'kind'='comment' AND c.project IN (${visibleTicketScopes})
    ORDER BY c.rowid DESC`)
  const docs = db.query(`SELECT project,id,body->>'title' title FROM entities
    WHERE kind='knowledge' AND (project IN (${visibleTicketScopes}) OR project=?2)
    ORDER BY body->>'updatedAt' DESC`)
  return (state, query) => {
    check(state.user,'请先登录。',401)
    const q = field(query,'搜索词',120).toLowerCase()
    const {user,projects} = state
    const match = text => text?.toLowerCase().includes(q)
    const matches = projects.filter(p=>match(p.name))
    const selected = new Set(matches.map(p=>p.id))
    const replies = new Map()
    for (const c of comments.iterate(user.id)) {
      if (!replies.has(c.ticket) && match(c.text)) replies.set(c.ticket,c)
    }
    const found = []
    const number = /^d-\d+$/i.test(q) && Number(q.slice(2))
    for (const {description,criteria,assignee,agent,...row} of tickets.iterate(user.id)) {
      const direct = number===row.number || match(row.title)
      const text = [description,criteria].find(match)
      const comment = replies.get(row.id)
      if (!direct && !text && !comment && !selected.has(row.projectId) && !match(assignee) && !match(agent)) continue
      if (!direct && (text || comment)) {
        row.excerpt=searchExcerpt(text || comment.text,q)
        if (!text) row.notice={target:'activity',targetId:comment.id}
      }
      if (number===row.number) found.unshift(row)
      else if (found.length<50) found.push(row)
      if (found.length>=50 && (!number || found[0].number===number)) break
    }
    const result = {tickets:found.slice(0,50),projects:matches.slice(0,16),documents:[],agents:[]}
    if (user.guest) return result
    const personal='private-documents:'+user.id
    for (const {project,id,title} of docs.iterate(user.id,personal)) {
      if (!match(title)) continue
      result.documents.push({id,title,private:project===personal,
        projectId:project===personal || project===WORKSPACE_SCOPE ? null : project})
      if (result.documents.length>=16) break
    }
    result.agents=library.snapshot(state).items.filter(a=>a.kind==='bot' && (a.canEdit || a.canInvoke) && match(a.name))
      .slice(0,16).map(({id,name})=>({id,name}))
    return result
  }
}
