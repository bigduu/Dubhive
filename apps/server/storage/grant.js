export function projectPins(db,project) {
  const refs=db.query(`SELECT json_extract(pin.value,'$.id') id,g.kind FROM resource_grants g,json_each(g.refs) pin
    WHERE g.target=? AND g.revokedAt IS NULL`).all(project)
  return new Map(refs.map(s=>[s.id,s.kind]))
}

export function readOnlyResources(db,project,user) {
  const rows=db.query(`SELECT r.id FROM workspace_resources r JOIN resource_grants g ON g.resourceId=r.id
    WHERE g.target=? AND g.direct=1 AND g.revokedAt IS NULL AND r.owner<>?`).all(project,user)
  return new Set(rows.map(row=>row.id))
}

export function directSkill(db,project,key) {
  return db.query(`SELECT json_extract(r.body,'$.revision') revision FROM workspace_resources r
    JOIN resource_grants g ON g.resourceId=r.id WHERE r.kind='skill' AND r.id=?
    AND g.target=? AND g.direct=1 AND g.revokedAt IS NULL`).get(key,project)
}

export function agentHandle(db,project,key,revision) {
  return db.query(`SELECT CASE WHEN direct THEN resource ELSE id END handle FROM resource_grants
    WHERE kind='bot' AND target=? AND resourceId=? AND revision=? AND revokedAt IS NULL`).get(project,key,revision)?.handle
}

export const grantRow = row => row && { ...row, refs:JSON.parse(row.refs) }

export function grantStore(db) {
  const active='SELECT * FROM resource_grants WHERE revokedAt IS NULL AND '
  return {
    get:key=>grantRow(db.query('SELECT * FROM resource_grants WHERE id=?').get(key)),
    byDevice:device=>db.query(active+'device=?').all(device).map(grantRow),
    byResource:key=>db.query(active+'resourceId=?').all(key).map(grantRow),
    runtime:(project,device)=>grantRow(db.query(active+"kind='runtime' AND target=? AND device=?").get(project,device)),
    dependent:(project,bot)=>grantRow(db.query(active+"kind='bot' AND target=? AND id=?").get(project,bot)),
    revokedOwner:()=>db.query(`SELECT g.* FROM resource_grants g JOIN workspace_resources r ON g.resourceId=r.id
      JOIN access_users u ON u.id=r.owner WHERE g.revokedAt IS NULL AND u.disabled`).all().map(grantRow),
    delegated:()=>db.query(active+'direct=0').all().map(grantRow),
    revoke:(project,key,at)=>db.query('UPDATE resource_grants SET revokedAt=? WHERE target=? AND id=? AND revokedAt IS NULL')
      .run(at,project,key).changes,
    revokeBinding:(project,binding,at)=>db.query('UPDATE resource_grants SET revokedAt=? WHERE target=? AND binding=? AND revokedAt IS NULL')
      .run(at,project,binding),
  }
}
