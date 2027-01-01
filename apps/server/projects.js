import { check, current, field, now } from './data.js'

const statuses = ['planned', 'in_progress', 'paused', 'completed', 'cancelled']
export const priorities = ['urgent', 'high', 'medium', 'low', 'none']
const defaults = { overview: '', status: 'planned', priority: 'none', startDate: null, targetDate: null }

export function date(value) {
  if (value === null) return null
  const valid = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !value.startsWith('0000') &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value
  check(valid, '请输入有效的日期，格式为 YYYY-MM-DD。')
  return value
}

function values({ overview, status, priority, startDate, targetDate }) {
  check(statuses.includes(status), '无效的项目状态。')
  check(priorities.includes(priority), '无效的优先级。')
  check(typeof overview === 'string', '请填写项目概述或留空。')
  const start = date(startDate)
  const target = date(targetDate)
  check(!start || !target || start <= target, '目标日期不能早于开始日期。')
  return [field(overview, '项目概述', 4000, true), status, priority, start, target]
}

export function createProjectProfiles(db) {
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

  // Older databases record owners but no explicit lead. Backfill once, without
  // replacing a deliberate choice to leave the lead vacant.
  db.transaction(() => {
    if (!db.query('PRAGMA table_info(project_profiles)').all().some(c => c.name === 'createdAt')) {
      db.exec("ALTER TABLE project_profiles ADD COLUMN createdAt TEXT NOT NULL DEFAULT ''")
    }
    db.query(`INSERT INTO project_profiles(projectId,overview,status,priority,leadId,createdAt,updatedAt)
      SELECT p.id,?,?,?,(SELECT subjectId FROM access_grants
        WHERE projectId=p.id AND subjectType='user' AND role='owner' ORDER BY rowid LIMIT 1),'',?
      FROM access_projects p WHERE NOT EXISTS (
        SELECT 1 FROM project_profiles WHERE projectId=p.id
      )`).run(defaults.overview, defaults.status, defaults.priority, now())
    // New projects grant ownership at creation. Older imports may have no audit trail.
    db.exec(`UPDATE project_profiles SET createdAt=COALESCE((
      SELECT MIN(at) FROM access_changes WHERE action='project.grant'
        AND targetId=project_profiles.projectId AND at<=project_profiles.updatedAt
    ),updatedAt) WHERE createdAt=''`)
    clearDepartedLeads()
  }).immediate()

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

  function details(projectId, manager) {
    const overview = projectId ? db.query('SELECT overview FROM project_profiles WHERE projectId=?')
      .get(projectId).overview : ''
    const leadCandidates = manager ? db.query(`SELECT id,name FROM access_users
      WHERE id IN (SELECT userId FROM access_effective_roles WHERE projectId=?) ORDER BY rowid`).all(projectId) : []
    return { overview, leadCandidates }
  }

  function create(projectId, creatorId, data) {
    const timestamp = now()
    db.query(`INSERT INTO project_profiles(projectId,overview,status,priority,startDate,targetDate,leadId,createdAt,updatedAt)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(projectId, ...values({ ...defaults, ...data }), creatorId, timestamp, timestamp)
  }

  function replace(projectId, data) {
    const { revision, leadId } = data
    check(Number.isSafeInteger(revision) && revision > 0, '项目版本无效。')
    current(db.query('SELECT revision FROM project_profiles WHERE projectId=?').get(projectId).revision, revision)
    const eligible = leadId === null || (typeof leadId === 'string' &&
      db.query('SELECT 1 FROM access_effective_roles WHERE projectId=? AND userId=?').get(projectId, leadId))
    check(eligible, '负责人必须是可以查看本项目的成员。')
    db.query(`UPDATE project_profiles SET overview=?,status=?,priority=?,startDate=?,targetDate=?,
      leadId=?,revision=revision+1,updatedAt=? WHERE projectId=?`).run(...values(data), leadId, now(), projectId)
    return revision + 1
  }

  function updateField(projectId, data) {
    const { revision, field: key, value } = data
    check(Object.keys(data).length === 3 && ['revision', 'field', 'value'].every(k => Object.hasOwn(data, k)),
      '请提交项目版本、要更新的字段和新值。')
    check(['status', 'priority', 'leadId', 'targetDate'].includes(key), '不支持单独修改该项目字段。')
    // Merge inside the profile write transaction. Cards never need the overview.
    const saved = db.query('SELECT overview,status,priority,startDate,targetDate,leadId FROM project_profiles WHERE projectId=?')
      .get(projectId)
    return replace(projectId, { ...saved, revision, [key]: value })
  }

  function renamed(projectId) {
    db.query('UPDATE project_profiles SET revision=revision+1,updatedAt=? WHERE projectId=?').run(now(), projectId)
  }

  return { list, details, create, replace, updateField, renamed, clearDepartedLeads }
}
