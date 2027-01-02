import { now } from '../data.js'

export function createProjectStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS project_profiles (
    projectId TEXT PRIMARY KEY REFERENCES access_projects,
    overview TEXT NOT NULL, status TEXT NOT NULL, priority TEXT NOT NULL,
    startDate TEXT, targetDate TEXT, leadId TEXT REFERENCES access_users,
    revision INTEGER NOT NULL DEFAULT 1, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
  ) STRICT`)

  function clearDepartedLeads() {
    db.query(`UPDATE project_profiles SET leadId=NULL,revision=revision+1,updatedAt=?
      WHERE leadId IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM access_effective_roles r
        WHERE r.projectId=project_profiles.projectId AND r.userId=project_profiles.leadId
      )`).run(now())
  }

  function list(userId) {
    const rows = db.query(`SELECT p.id,p.name,f.revision,f.status,f.priority,f.leadId,u.name AS leadName,
        f.startDate,f.targetDate,f.createdAt,f.updatedAt
      FROM access_projects p JOIN project_profiles f ON p.id=f.projectId
      LEFT JOIN access_users u ON u.id=f.leadId
      WHERE p.id IN (SELECT projectId FROM access_effective_roles WHERE userId=?) ORDER BY p.rowid`).all(userId)
    return {
      projects: rows.map(({ id, name }) => ({ id, name })),
      profiles: Object.fromEntries(rows.map(({ id, name, ...profile }) => [id, profile])),
    }
  }

  function forCommand(projectId) {
    return db.query(`SELECT p.name,f.revision,f.leadId,f.overview
      FROM access_projects p JOIN project_profiles f ON p.id=f.projectId WHERE p.id=?`).get(projectId)
  }

  function leadCandidates(projectId) {
    return db.query(`SELECT id,name FROM access_users
      WHERE id IN (SELECT userId FROM access_effective_roles WHERE projectId=?) ORDER BY rowid`).all(projectId)
  }

  function details(projectId, manager) {
    const overview = projectId ? db.query('SELECT overview FROM project_profiles WHERE projectId=?')
      .get(projectId).overview : ''
    return { overview, leadCandidates:manager ? leadCandidates(projectId) : [] }
  }

  function create(projectId, creatorId, profile) {
    const timestamp = now()
    db.query(`INSERT INTO project_profiles(projectId,overview,status,priority,startDate,targetDate,leadId,createdAt,updatedAt)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(projectId, ...profile, creatorId, timestamp, timestamp)
  }

  function replace(projectId, leadId, profile) {
    db.query(`UPDATE project_profiles SET overview=?,status=?,priority=?,startDate=?,targetDate=?,
      leadId=?,revision=revision+1,updatedAt=? WHERE projectId=?`).run(...profile, leadId, now(), projectId)
  }

  function renamed(projectId) {
    db.query('UPDATE project_profiles SET revision=revision+1,updatedAt=? WHERE projectId=?').run(now(), projectId)
  }

  return {
    list, leadCandidates, details, forCommand, clearDepartedLeads, create, replace, renamed,
    profile: projectId => db.query('SELECT revision,overview,status,priority,startDate,targetDate,leadId FROM project_profiles WHERE projectId=?')
      .get(projectId),
    hasAccess: (projectId, userId) => !!db.query('SELECT 1 FROM access_effective_roles WHERE projectId=? AND userId=?')
      .get(projectId, userId),
  }
}
