import { resourceRow } from './workspace.js'
import { grantRow } from './grant.js'
import { WORKSPACE_SCOPE } from '../../../packages/resource-wire.js'

export function agentActivity(db,bindings) {
  return db.query(`SELECT NULLIF(a.project,?1) projectId, a.id,
      a.body->>'$.ticketId' ticketId, a.body->>'$.generation' generation,
      a.body->>'$.status' status, a.body->>'$.outcome' outcome,
      a.body->>'$.thread.id' threadId, a.body->>'$.createdAt' createdAt,
      a.body->>'$.startedAt' startedAt, a.body->>'$.completedAt' completedAt,
      a.body->>'$.updatedAt' updatedAt
    FROM json_each(?2) b JOIN entities a ON a.project=b.value->>0 AND a.kind='assignment'
      AND a.body->>'$.botId'=b.value->>1
    JOIN workspace_tickets t ON t.id=a.body->>'$.ticketId' AND t.scope=a.project
    ORDER BY a.rowid DESC`).all(WORKSPACE_SCOPE,JSON.stringify(bindings))
}

export function ownedResources(db,owner) {
  return db.query(`SELECT r.*,d.seen FROM workspace_resources r LEFT JOIN devices d ON d.device=r.id
    WHERE r.owner=? ORDER BY r.rowid`).all(owner).map(resourceRow)
}

export function listedMember(db,key) {
  return db.query('SELECT id,name,disabled FROM access_users WHERE id=? AND NOT guest').get(key)
}

export function visibleGrants(db,visible) {
  return db.query(`SELECT g.*,d.seen FROM resource_grants g LEFT JOIN devices d ON d.device=g.device
    WHERE g.revokedAt IS NULL AND g.target IN (SELECT value FROM json_each(?)) ORDER BY g.rowid`).all(JSON.stringify(visible)).map(grantRow)
}

export function skillSummary(db,project,key,revision) {
  return db.query('SELECT name,description FROM project_skill_versions WHERE project=? AND id=? AND revision=?')
    .get(project,key,revision)
}
