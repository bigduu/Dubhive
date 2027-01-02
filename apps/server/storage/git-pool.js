export function repositoryStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS client_repositories (
    device TEXT PRIMARY KEY, manifest TEXT NOT NULL CHECK(json_valid(manifest))
  ) STRICT`)
  const bindings=`FROM resource_grants g JOIN entities e ON e.project=g.target AND e.kind='device' AND e.id=g.binding
    JOIN client_repositories c ON c.device=g.device`
  const active="g.revokedAt IS NULL AND g.kind IN ('runtime','bot') AND g.binding<>g.device"
  return {
    replace(device,items) {
      return db.query(`INSERT INTO client_repositories VALUES(?,?)
        ON CONFLICT(device) DO UPDATE SET manifest=excluded.manifest WHERE manifest<>excluded.manifest`)
        .run(device,JSON.stringify(items)).changes
    },
    byDevice:device=>db.query(`SELECT g.target,e.body ${bindings} WHERE ${active} AND g.device=?`).all(device)
      .map(row=>({project:row.target,device:JSON.parse(row.body)})),
    options:project=>db.query(`SELECT g.binding deviceId,item.value->>'$.key' key,item.value->'$.git' git
      ${bindings} JOIN json_each(c.manifest) item
      WHERE ${active} AND NOT json_extract(e.body,'$.revoked')
        AND g.target=? AND json_extract(item.value,'$.projectId')=g.target`)
      .all(project).map(row=>({...row,git:JSON.parse(row.git)})),
  }
}
