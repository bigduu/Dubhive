export function createViewStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS saved_views (
    id TEXT PRIMARY KEY, scope TEXT NOT NULL, projectId TEXT REFERENCES access_projects,
    ownerId TEXT NOT NULL REFERENCES access_users, name TEXT NOT NULL,
    visibility TEXT NOT NULL CHECK(visibility IN ('private','shared','workspace')),
    revision INTEGER NOT NULL, definition TEXT NOT NULL CHECK(json_type(definition)='object'),
    CHECK((scope='board' AND projectId IS NOT NULL AND visibility!='workspace') OR
      (scope IN ('projects','issues') AND projectId IS NULL AND visibility!='shared'))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS view_audience (
    viewId TEXT NOT NULL REFERENCES saved_views ON DELETE CASCADE,
    project TEXT NOT NULL REFERENCES access_projects, PRIMARY KEY(viewId,project)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS views_owner ON saved_views(ownerId);
  CREATE INDEX IF NOT EXISTS views_shared ON saved_views(projectId) WHERE visibility='shared'`)

  // Project access also gates the author's own views. Definitions are opaque:
  // no saved filter can broaden the set of entities returned on the board.
  // Workspace views share a portable filter over each viewer's own board.
  // A fixed audience must instead be able to open every named project.
  const audience = db.query('SELECT project FROM view_audience WHERE viewId=? ORDER BY project')
  function expose(row) {
    if (row && !row.projectId) {
      const sharedProjects = audience.all(row.id).map(item=>item.project)
      if (sharedProjects.length) return {...row,visibility:'shared',sharedProjects}
    }
    return row
  }
  const visible = `(ownerId=?1 OR visibility IN ('shared','workspace') OR (
    EXISTS(SELECT 1 FROM view_audience a WHERE a.viewId=saved_views.id)
    AND NOT EXISTS(SELECT 1 FROM view_audience a WHERE a.viewId=saved_views.id
      AND NOT EXISTS(SELECT 1 FROM access_effective_roles r WHERE r.userId=?1 AND r.projectId=a.project))
    )) AND (projectId IS NULL OR projectId IN (
    SELECT projectId FROM access_effective_roles WHERE userId=?1))`
  const list = db.query(`SELECT * FROM saved_views WHERE ${visible} ORDER BY rowid`)
  const read = db.query(`SELECT * FROM saved_views WHERE id=?2 AND ${visible}`)

  function unshareDeparted() {
    const stale = db.query(`SELECT DISTINCT v.id FROM saved_views v JOIN view_audience a ON a.viewId=v.id
      WHERE NOT EXISTS (SELECT 1 FROM access_effective_roles r WHERE r.projectId=a.project
        AND r.userId=v.ownerId AND r.role='owner')`).all()
    for (const {id} of stale) {
      db.query('DELETE FROM view_audience WHERE viewId=?').run(id)
      db.query('UPDATE saved_views SET revision=revision+1 WHERE id=?').run(id)
    }
    db.exec(`UPDATE saved_views SET visibility='private',revision=revision+1
      WHERE visibility='workspace' AND NOT EXISTS
        (SELECT 1 FROM access_users u WHERE u.id=saved_views.ownerId AND NOT u.disabled AND NOT u.guest)
      OR visibility='shared' AND NOT EXISTS (
        SELECT 1 FROM access_effective_roles r WHERE r.projectId=saved_views.projectId
          AND r.userId=saved_views.ownerId AND r.role='owner')`)
  }

  function save(ownerId, {id, scope, projectId, name, visibility, revision, definition}, targets) {
    const stored = targets.length ? 'private' : visibility
    if (revision === 1) {
      db.query('INSERT INTO saved_views(id,scope,projectId,ownerId,name,visibility,revision,definition) VALUES(?,?,?,?,?,?,?,?)')
        .run(id, scope, projectId, ownerId, name, stored, revision, definition)
    } else {
      const update = db.query('UPDATE saved_views SET name=?,visibility=?,definition=?,revision=? WHERE id=? AND ownerId=?')
        .run(name, stored, definition, revision, id, ownerId)
      if (!update.changes) return false
      db.query('DELETE FROM view_audience WHERE viewId=?').run(id)
    }
    for (const project of targets) db.query('INSERT INTO view_audience VALUES(?,?)').run(id, project)
    return true
  }

  return {
    save, unshareDeparted,
    validDefinition: text => !!db.query('SELECT json_valid(?) AS valid').get(text).valid,
    visible: userId => list.all(userId).map(expose),
    read: (userId, id) => expose(read.get(userId, id)),
    remove: (ownerId, id) => db.query('DELETE FROM saved_views WHERE id=? AND ownerId=?').run(id, ownerId),
  }
}
