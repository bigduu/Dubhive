import { WORKSPACE_ID, WORKSPACE_SCOPE } from '../../../packages/resource-wire.js'

export const runtimeOnline = (stamp, now = Date.now()) => !!stamp && stamp > now - 20000

export function runtimePresence(stamp) {
  return { online:runtimeOnline(stamp), lastSeenAt:stamp ? new Date(stamp).toISOString() : null }
}

// Physical IDs are valid only on their original runtime grant. All other
// project queues and heartbeats use project-local binding IDs.
const projectBindings = `FROM resource_grants g JOIN devices d ON d.device=g.device`
const validBinding = `g.binding IS NOT NULL AND g.kind IN ('runtime','bot')
  AND (g.binding<>g.device OR (g.kind='runtime' AND g.target=d.project))
  AND g.target NOT IN ('${WORKSPACE_ID}', '${WORKSPACE_SCOPE}')`

export function runtimeSeen(db, project, clientGroups) {
  if (project === WORKSPACE_SCOPE) {
    const rows = db.query(`SELECT c.binding,d.seen FROM workspace_chat_bindings c JOIN devices d ON d.device=c.device
      JOIN workspace_resources r ON r.id=c.device AND r.owner=c.owner AND r.kind='runtime'
      JOIN access_users u ON u.id=r.owner
      WHERE NOT u.disabled AND NOT json_extract(r.body,'$.revoked') AND json_extract(r.body,'$.sharedProjects')`).all()
    return new Map(rows.map(r=>[r.binding,r.seen]))
  }
  const rows = db.query(`SELECT g.binding,g.device,d.seen ${projectBindings}
    WHERE g.target=? AND g.revokedAt IS NULL AND ${validBinding}`).all(project)
  if (clientGroups) {
    // Group aliases only within this response. Never publish a source device ID.
    const groups = new Map()
    for (const {binding,device} of rows) {
      if (!groups.has(device)) groups.set(device,groups.size)
      clientGroups.set(binding,groups.get(device))
    }
  }
  return new Map(rows.map(r=>[r.binding,r.seen]))
}

export function runtimeBindings(db) {
  // Only a specific existing claim may need an archived binding for a late receipt.
  const bindings = db.query(`SELECT g.binding,g.target,max(g.revokedAt IS NULL) enabled,e.body
    ${projectBindings} JOIN entities e ON e.project=g.target AND e.kind='device' AND e.id=g.binding
    WHERE g.device=? AND ${validBinding} AND (g.revokedAt IS NULL OR g.binding=?)
    GROUP BY g.binding,g.target`)
  const original = db.query(`SELECT e.body FROM entities e WHERE e.project=?1 AND e.kind='device' AND e.id=?2
    AND EXISTS (SELECT 1 FROM resource_grants WHERE device=?2 AND binding=?2 AND target=?1
      AND kind='runtime' AND revokedAt IS NULL)`)
  const running = db.query(`SELECT 1 FROM entities WHERE project=? AND json_extract(body,'$.deviceId')=?
    AND kind IN ('assignment','routing','chat-turn') AND json_extract(body,'$.status') IN ('running','unknown') LIMIT 1`)

  function direct({project,device}) {
    if (project===WORKSPACE_ID || project===WORKSPACE_SCOPE || device.revoked) return null
    const row = original.get(project,device.id)
    const projection = row && JSON.parse(row.body)
    return projection && !projection.revoked ? {project,device:projection} : null
  }

  function forDevice(registration, prior = null) {
    return bindings.all(registration.id,prior).map(row => {
      const device = JSON.parse(row.body)
      return { project:row.target, device, legacy:row.binding===registration.id,
        enabled:!!row.enabled && !device.revoked && !registration.revoked }
    })
  }

  return { direct, forDevice, busy:({project,device}) => !!running.get(project,device.id) }
}
