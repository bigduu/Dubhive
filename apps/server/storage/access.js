import { WORKSPACE_SCOPE } from "../../../packages/resource-wire.js";

export const visibleTicketScopes = "SELECT DISTINCT projectId FROM access_ticket_roles WHERE userId=?1";

export function publicUser(row) {
  return { id: row.id, name: row.name, admin: Boolean(row.admin), ...(row.workspaceOwner && { workspaceOwner:true }), ...(row.guest && { guest: true }), ...(row.disabled && { disabled: true }) };
}

// One connection owns the role views and prepared queries. Read them on every
// use so a revocation is visible inside the transaction that made it.
export function createAccessStore(db) {
  db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS access_users (
      id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE,
      passwordHash TEXT NOT NULL, admin INTEGER NOT NULL CHECK(admin IN (0,1)),
      guest INTEGER NOT NULL DEFAULT 0 CHECK(guest IN (0,1) AND NOT (guest AND admin)),
      disabled INTEGER NOT NULL DEFAULT 0, authRevision INTEGER NOT NULL DEFAULT 0,
      workspaceOwner INTEGER NOT NULL DEFAULT 0 CHECK(workspaceOwner IN (0,1) AND (NOT workspaceOwner OR (admin AND NOT disabled)))
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS one_workspace_owner ON access_users(workspaceOwner) WHERE workspaceOwner;
    CREATE TABLE IF NOT EXISTS access_sessions (
      digest TEXT PRIMARY KEY, userId TEXT NOT NULL REFERENCES access_users,
      expiresAt INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS access_teams (
      id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE
    ) STRICT;
    CREATE TABLE IF NOT EXISTS access_members (
      teamId TEXT NOT NULL REFERENCES access_teams, userId TEXT NOT NULL REFERENCES access_users,
      PRIMARY KEY(teamId,userId)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS access_user_teams ON access_members(userId,teamId);
    CREATE TABLE IF NOT EXISTS access_projects (
      id TEXT PRIMARY KEY, name TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS access_grants (
      projectId TEXT NOT NULL REFERENCES access_projects,
      subjectType TEXT NOT NULL CHECK(subjectType IN ('team','user')), subjectId TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('owner','dispatcher','reviewer','viewer')),
      CHECK(role <> 'owner' OR subjectType='user'),
      PRIMARY KEY(projectId,subjectType,subjectId)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS access_subjects ON access_grants(subjectType,subjectId,projectId);
    CREATE TABLE IF NOT EXISTS access_changes (
      seq INTEGER PRIMARY KEY, at TEXT NOT NULL, actorId TEXT NOT NULL,
      action TEXT NOT NULL, targetId TEXT NOT NULL, details TEXT NOT NULL
    ) STRICT;
  `);

  db.exec(`CREATE TEMP VIEW IF NOT EXISTS access_effective_roles AS
    SELECT g.projectId, u.id AS userId, g.role FROM access_grants g
      JOIN access_users u ON g.subjectType='user' AND g.subjectId=u.id AND NOT u.disabled
      WHERE NOT u.guest OR g.role='viewer'
    UNION ALL
    SELECT g.projectId, m.userId, g.role FROM access_grants g
      JOIN access_members m ON g.subjectType='team' AND g.subjectId=m.teamId
      JOIN access_users u ON u.id=m.userId AND NOT u.disabled
      WHERE g.role<>'owner' AND NOT u.guest`);
  // A workspace membership is never a project grant. Only ticket operations
  // use this view (including the assignee cleanup on membership changes).
  db.exec(`CREATE TEMP VIEW IF NOT EXISTS access_ticket_roles AS
    SELECT projectId,userId,role FROM access_effective_roles
    UNION ALL SELECT '${WORKSPACE_SCOPE}',id,'dispatcher' FROM access_users WHERE NOT disabled AND NOT guest`);

  db.exec(`CREATE TEMP VIEW IF NOT EXISTS access_ticket_dispatchers AS
    SELECT DISTINCT projectId,userId FROM access_ticket_roles WHERE role IN ('owner','dispatcher')`);

  const ticketMembers = db.query(`SELECT id,name FROM access_users
    WHERE id IN (SELECT userId FROM access_ticket_roles WHERE projectId=?) ORDER BY name,id`);
  const dispatchMembers = db.query(`SELECT id,name FROM access_users
    WHERE id IN (SELECT userId FROM access_ticket_dispatchers WHERE projectId=?) ORDER BY name,id`);
  const dispatchProjects = db.query(`SELECT id,name FROM access_projects
    WHERE id IN (SELECT projectId FROM access_ticket_dispatchers WHERE userId=?) ORDER BY name,id`);
  const allRoles = db.query("SELECT projectId,role FROM access_effective_roles WHERE userId=?");
  const roleRows = db.query("SELECT role FROM access_effective_roles WHERE userId=? AND projectId=?");
  const owner = db.query("SELECT 1 FROM access_effective_roles WHERE projectId=? AND role='owner'");
  const otherTeam = db.query("SELECT 1 FROM access_teams WHERE name=? AND id<>?");

  // A project owner may select a team by name. Only workspace admins and
  // members of that team can inspect its roster.
  function visibleUsers(user, allNames = Number(user.admin)) {
    return db.query(`SELECT id,name,admin,guest,disabled,workspaceOwner FROM access_users WHERE ? OR id=? OR id IN (
      SELECT userId FROM access_members WHERE teamId IN (
        SELECT teamId FROM access_members WHERE userId=?)) ORDER BY rowid`)
      .all(allNames, user.id, user.id).map(publicUser);
  }

  function directory(user, managedProject) {
    const allNames = Number(Boolean(managedProject) || user.admin);
    const grants = managedProject ? db.query(`SELECT subjectType,subjectId,role FROM access_grants
      WHERE projectId=? ORDER BY rowid`).all(managedProject) : [];
    const users = visibleUsers(user, allNames);
    const rows = db.query(`SELECT t.id,t.name,m.userId FROM access_teams t
      LEFT JOIN access_members me ON me.teamId=t.id AND me.userId=?
      LEFT JOIN access_members m ON m.teamId=t.id AND (? OR me.userId IS NOT NULL)
      WHERE ? OR me.userId IS NOT NULL ORDER BY t.rowid,m.rowid`).all(user.id, Number(user.admin), allNames);
    const teams = new Map();
    for (const { id, name, userId } of rows) {
      if (!teams.has(id)) teams.set(id, { id, name, memberIds: [] });
      if (userId) teams.get(id).memberIds.push(userId);
    }
    return { users, teams: [...teams.values()], grants };
  }

  function record(user, action, targetId, details = {}) {
    db.query("INSERT INTO access_changes(at,actorId,action,targetId,details) VALUES(?,?,?,?,?)")
      .run(new Date().toISOString(), user.id, action, targetId, JSON.stringify(details));
  }

  function replaceTeam(id, name, memberIds) {
    db.query("INSERT INTO access_teams VALUES(?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name").run(id, name);
    db.query("DELETE FROM access_members WHERE teamId=?").run(id);
    const add = db.query("INSERT INTO access_members VALUES(?,?)");
    for (const memberId of memberIds) add.run(id, memberId);
  }

  function setGrant(projectId, { subjectType, subjectId, role }) {
    if (role === null) {
      db.query("DELETE FROM access_grants WHERE projectId=? AND subjectType=? AND subjectId=?")
        .run(projectId, subjectType, subjectId);
    } else {
      db.query(`INSERT INTO access_grants VALUES(?,?,?,?)
        ON CONFLICT(projectId,subjectType,subjectId) DO UPDATE SET role=excluded.role`)
        .run(projectId, subjectType, subjectId, role);
    }
  }

  return {
    directory, visibleUsers, replaceTeam, setGrant, record,
    createProject: (id, name) => db.query("INSERT INTO access_projects VALUES(?,?)").run(id, name),
    renameProject: (id, name) => db.query("UPDATE access_projects SET name=? WHERE id=?").run(name, id),
    ticketMembers: project => ticketMembers.all(project),
    dispatchMembers: project => dispatchMembers.all(project),
    dispatchProjects: actor => dispatchProjects.all(actor),
    allProjectRoles: userId => allRoles.all(userId),
    projectRoles: (userId, projectId) => roleRows.all(userId, projectId),
    hasOwner: projectId => !!owner.get(projectId),
    ...createMemberStore(db),
    teamNameTaken: (name, id) => !!otherTeam.get(name, id),
  };
}

function createMemberStore(db) {
  const member = db.query("SELECT id,disabled,guest,admin,workspaceOwner,passwordHash<>'' ready FROM access_users WHERE id=?");
  const team = db.query("SELECT 1 FROM access_teams WHERE id=?");
  return {
    member: id => member.get(id),
    hasTeam: id => !!team.get(id),
    addMember: (teamId, userId) => !!db.query("INSERT OR IGNORE INTO access_members VALUES(?,?)").run(teamId, userId).changes,
    hasDirectGrant: (projectId, userId) => !!db.query("SELECT 1 FROM access_grants WHERE projectId=? AND subjectType='user' AND subjectId=?")
      .get(projectId, userId),
  };
}

export function workflowReviewers(db) {
  const reviewers = db.query(`SELECT DISTINCT u.id,u.name FROM access_users u JOIN access_ticket_roles r
    ON r.userId=u.id WHERE r.projectId=? AND (r.role IN ('owner','reviewer') OR r.projectId='${WORKSPACE_SCOPE}') ORDER BY u.name,u.id`);
  return projectId => reviewers.all(projectId);
}

export function waitMembers(db) {
  const members = db.query(`SELECT DISTINCT u.id,u.name FROM access_users u JOIN access_ticket_roles r
    ON u.id=r.userId WHERE r.projectId=? AND r.role IN ('owner','dispatcher','reviewer') ORDER BY u.name,u.id`);
  return projectId => members.all(projectId);
}
