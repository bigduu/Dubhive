function decode(row) {
  const files = JSON.parse(row.files)
  if (files.length) row.files = files
  else delete row.files
  return row
}

export function projectVersions(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS project_skill_versions (
    project TEXT NOT NULL REFERENCES access_projects, id TEXT NOT NULL, revision INTEGER NOT NULL,
    name TEXT NOT NULL, description TEXT NOT NULL, text TEXT NOT NULL, createdAt TEXT NOT NULL,
    files TEXT NOT NULL DEFAULT '[]', PRIMARY KEY(project,id,revision)
  ) STRICT`)
  const select = 'SELECT id,revision,name,description,text,files,createdAt FROM project_skill_versions WHERE project=?'
  const all = db.query(select + ' ORDER BY rowid')
  const history = db.query(select + ' AND id=? AND revision<=? ORDER BY revision')

  return {
    all:project => all.all(project).map(decode),
    through:(project,ref) => history.all(project,ref.id,ref.revision).map(decode),
    latest(project,key) {
      const row=db.query(`SELECT revision, files FROM project_skill_versions
        WHERE project=? AND id=? ORDER BY revision DESC LIMIT 1`).get(project,key)
      return row && decode(row)
    },
  }
}

export function addVersion(db,project,key,{revision,name,description,text,createdAt,files=[]}) {
  db.query(`INSERT INTO project_skill_versions(project,id,revision,name,description,text,createdAt,files)
    VALUES(?,?,?,?,?,?,?,?)`).run(project,key,revision,name,description,text,createdAt,JSON.stringify(files))
}

export function removeVersions(db,project,key) {
  db.query('DELETE FROM project_skill_versions WHERE project=? AND id=?').run(project,key)
}

export function projectVersion(db,project,pin) {
  const row=db.query('SELECT id,revision,name,text,files FROM project_skill_versions WHERE project=? AND id=? AND revision=?')
    .get(project,pin.id,pin.revision)
  return row && decode(row)
}

export function hasSkill(db,project,key) {
  return !!db.query('SELECT 1 FROM project_skill_versions WHERE project=? AND id=?').get(project,key)
}

export function workspaceVersion(db,member,pin) {
  const row=db.query(`SELECT body FROM workspace_resources WHERE id=?1 AND kind='skill' AND
    (owner=?2 OR EXISTS (SELECT 1 FROM workspace_use WHERE resource=workspace_resources.id AND member=?2 AND revision=?3))`)
    .get(pin.id,member,pin.revision)
  const doc=row && JSON.parse(row.body)
  return doc && !doc.revoked && doc.versions.find(v=>v.revision===pin.revision)
}
