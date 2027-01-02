import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { searchIndex } from './storage/search-index.js'
import { privateScope } from './storage/knowledge.js'
import { check, field } from './data.js'
import { searchExcerpt } from './search-excerpt.js'

// Only current ticket text and user comments are searchable. Never include
// execution prompts, private conversations, historical versions or tool logs.
export function workspaceSearch(db, library) {
  const index = searchIndex(db)
  return (state, query) => {
    check(state.user,'请先登录。',401)
    const q = field(query,'搜索词',120).toLowerCase()
    const {user,projects} = state
    const match = text => text?.toLowerCase().includes(q)
    const matches = projects.filter(p=>match(p.name))
    const selected = new Set(matches.map(p=>p.id))
    const replies = new Map()
    for (const c of index.comments(user)) {
      if (!replies.has(c.ticket) && match(c.text)) replies.set(c.ticket,c)
    }
    const found = []
    const number = /^d-\d+$/i.test(q) && Number(q.slice(2))
    for (const {description,criteria,assignee,agent,...row} of index.tickets(user)) {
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
    const personal=privateScope(user)
    for (const {project,id,title} of index.documents(user)) {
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
