import { WORKSPACE_SCOPE } from "../../packages/resource-wire.js";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createAccessStore, publicUser } from "./access-store.js";
import { createProjectProfiles } from "./projects.js";
import { createMembership } from "./membership.js";

const roles = new Map([
  ["owner", ["view", "manage", "dispatch", "review"]],
  ["dispatcher", ["view", "dispatch"]],
  ["reviewer", ["view", "review"]],
  ["viewer", ["view"]],
]);
const secure = request => new URL(request.url).protocol === "https:";
const cookieName = request => secure(request) ? "__Host-dubhive_session" : "dubhive_session";
const lifetime = 12 * 60 * 60;
const passwordOptions = { algorithm: "argon2id", memoryCost: 19456, timeCost: 2 };
const routes = new Set(["/api/setup", "/api/login", "/api/logout", "/api/users", "/api/teams", "/api/projects"]);

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function nameOf(value) {
  const name = typeof value === "string" ? value.trim().normalize("NFC") : "";
  if (!name || /[\p{Cc}\p{Cs}]/u.test(name) || [...name].length > 100) {
    fail(400, "名称应为 1 至 100 个字符，请勿使用控制字符");
  }
  return name;
}

function digest(token) {
  return createHash("sha256").update(token).digest("hex");
}

function sessionDigest(request, token) {
  return digest(secure(request) ? "team:" + token : token);
}

function cookieKey(request) {
  const prefix = cookieName(request) + "=";
  const values = (request.headers.get("cookie") || "").split(";")
    .map(item => item.trim()).filter(item => item.startsWith(prefix));
  if (values.length !== 1) return null;
  const token = values[0].slice(prefix.length);
  return /^[a-f0-9]{64}$/.test(token) ? sessionDigest(request, token) : null;
}

function sessionResponse(request, body, token = "") {
  const cookie = cookieName(request) + "=" + token + "; Path=/; HttpOnly; SameSite=Strict; Max-Age=" +
    (token ? lifetime : 0) + (secure(request) ? "; Secure" : "");
  return Response.json(body, { headers: { "Set-Cookie": cookie, "Cache-Control": "no-store" } });
}

/** A database holds one space. Session credentials identify the person only.
 * Resolve their project rights on each request, including delayed dispatch.
 * onPermissionsChanged must reconcile pending authorizations synchronously
 * in this same transaction, before a subsequent grant could restore access. */
export function createAccess(db, onPermissionsChanged = () => {}) {
  const store = createAccessStore(db);
  const projectProfiles = createProjectProfiles(db);
  const membership = createMembership(db, {
    allowed, requireUser, grant, signIn, sessionResponse, record, permissionsChanged, nameOf, validatePassword, passwordOptions,
  });

  function permissionsChanged() {
    projectProfiles.clearDepartedLeads();
    membership.prune();
    onPermissionsChanged();
  }

  function record(user, action, targetId, details = {}) {
    db.query("INSERT INTO access_changes(at,actorId,action,targetId,details) VALUES(?,?,?,?,?)")
      .run(new Date().toISOString(), user.id, action, targetId, JSON.stringify(details));
  }

  function needsSetup() {
    return !db.query("SELECT 1 FROM access_users LIMIT 1").get();
  }

  function current(request) {
    const key = cookieKey(request);
    if (!key) return null;
    const row = db.query(`SELECT u.id,u.name,u.admin,u.guest,u.workspaceOwner FROM access_sessions s
      JOIN access_users u ON u.id=s.userId WHERE s.digest=? AND s.expiresAt>? AND NOT u.disabled`).get(key, Date.now());
    return row && publicUser(row);
  }

  function requireUser(request, admin = false) {
    const user = current(request);
    if (!user) fail(401, "请先登录");
    if (admin && !user.admin) fail(403, "仅空间管理员可管理用户和团队");
    return user;
  }

  function signIn(request, user) {
    const now = Date.now();
    const token = randomBytes(32).toString("hex");
    db.query("DELETE FROM access_sessions WHERE digest=? OR expiresAt<=?").run(cookieKey(request), now);
    db.query("INSERT INTO access_sessions VALUES(?,?,?)").run(sessionDigest(request, token), user.id, now + lifetime * 1000);
    return sessionResponse(request, user, token);
  }

  function validatePassword(password) {
    if (typeof password !== "string" || !password.trim() || /[\0\p{Cs}]/u.test(password) ||
        [...password].length < 8 || [...password].length > 128) {
      fail(400, "口令长度应为 8 至 128 个字符");
    }
  }

  async function account(request, path, data) {
    const setup = path === "/api/setup";
    if (path === "/api/users") requireUser(request, true);
    if (setup && !needsSetup()) fail(409, "空间已初始化，请登录");
    const name = nameOf(data.name);
    const { password } = data;
    validatePassword(password);
    if (path === "/api/login") {
      const row = db.query("SELECT * FROM access_users WHERE name=? AND NOT disabled AND passwordHash<>''").get(name);
      if (!row) await Bun.password.hash(password, passwordOptions);
      if (!row || !await Bun.password.verify(password, row.passwordHash)) fail(401, "用户名或口令错误");
      return db.transaction(() => {
        if (!db.query("SELECT 1 FROM access_users WHERE id=? AND authRevision=? AND NOT disabled")
          .get(row.id, row.authRevision)) fail(401, "登录信息已变更，请重新登录");
        return signIn(request, publicUser(row));
      }).immediate();
    }
    // Hash outside the write transaction. Re-check setup and the caller after
    // the asynchronous work so concurrent requests cannot create two admins.
    const hash = await Bun.password.hash(password, passwordOptions);
    return db.transaction(() => {
      if (setup && !needsSetup()) fail(409, "空间已初始化，请登录");
      const user = { id: randomUUID(), name, admin: setup, ...(setup && {workspaceOwner:true}) };
      const actor = setup ? user : requireUser(request, true);
      if (setup && data.guest) fail(400, "初始化账号必须是空间管理员");
      if (!setup && membership.guestProject(actor, data)) user.guest = true;
      if (db.query("SELECT 1 FROM access_users WHERE name=?").get(name)) fail(409, "用户名已存在");
      db.query("INSERT INTO access_users(id,name,passwordHash,admin,guest,workspaceOwner) VALUES(?,?,?,?,?,?)")
        .run(user.id, name, hash, Number(setup), user.guest ? 1 : 0, Number(setup));
      if (user.guest) grant(actor, data.projectId, { subjectType: "user", subjectId: user.id, role: "viewer" });
      record(actor, "user.created", user.id);
      return setup ? signIn(request, user) : Response.json(user);
    }).immediate();
  }

  function combine(paths) {
    return roles.get("owner").filter(permission => paths.some(path => roles.get(path.role).includes(permission)));
  }

  function projectPermissions(userId) {
    const grouped = Map.groupBy(store.allProjectRoles(userId), row => row.projectId);
    return new Map(Array.from(grouped, ([id, paths]) => [id, combine(paths)]));
  }

  function permissionsFor(userId, projectId) {
    if (typeof userId !== "string" || typeof projectId !== "string") return [];
    if (projectId === WORKSPACE_SCOPE) {
      const member = store.member(userId);
      return member && !member.disabled && !member.guest ? ["view", "dispatch", "review"] : [];
    }
    return combine(store.projectRoles(userId, projectId));
  }

  function allowed(userId, projectId, permission) {
    return permissionsFor(userId, projectId).includes(permission);
  }

  function scopePermissions(user, projectId) {
    if (user.guest && projectId === WORKSPACE_SCOPE) fail(403, "访客只能查看已获授权的项目");
    const permissions = permissionsFor(user.id, projectId);
    if (projectId !== null && !permissions.length) fail(404, "未找到项目");
    if (projectId === WORKSPACE_SCOPE && user.admin) permissions.push("manage");
    return permissions;
  }

  // Called inside the write transaction. Read only the selected project's
  // dispatch inputs, never the directory, invitations or other projects.
  function commandScope(user, projectId) {
    if (!user) fail(401, "请先登录。");
    if (!projectId) fail(404, "未找到项目");
    const permissions = scopePermissions(user, projectId);
    if (user.guest) fail(403, "访客只能查看项目内容。");
    const profile = projectId === WORKSPACE_SCOPE ? null : projectProfiles.forCommand(projectId);
    return { user, projectId, permissions, profile };
  }

  function snapshot(request, selected = null) {
    const user = current(request);
    if (!user) return { setup: needsSetup(), user: null };
    const { projects, profiles } = projectProfiles.list(user.id);
    const projectId = selected ?? projects[0]?.id ?? null;
    const permissions = scopePermissions(user, projectId);
    // Managing workspace queue settings grants no project administration.
    const manager = projectId !== WORKSPACE_SCOPE && permissions.includes("manage");
    return { setup: false, user, projects, projectId, permissions, ...store.directory(user, manager ? projectId : null),
      profiles, ...projectProfiles.details(projectId === WORKSPACE_SCOPE ? null : projectId, manager), ...(user.admin && { invitations: membership.pending(user) }) };
  }

  function team(user, data) {
    const name = nameOf(data.name);
    const { memberIds } = data;
    if (!Array.isArray(memberIds) || memberIds.some(id => typeof id !== "string") ||
        new Set(memberIds).size !== memberIds.length) fail(400, "请提供不重复的成员列表");
    const creating = data.id === undefined;
    const id = creating ? randomUUID() : data.id;
    if (!creating && (typeof id !== "string" || !store.hasTeam(id))) {
      fail(404, "未找到团队");
    }
    if (store.teamNameTaken(name, id)) fail(409, "团队名称已存在");
    for (const memberId of memberIds) {
      const account = store.member(memberId);
      if (!account) fail(404, "未找到成员");
      if (account.guest) fail(403, "访客只能单独授权到项目，不能加入团队");
    }
    store.replaceTeam(id, name, memberIds);
    record(user, creating ? "team.created" : "team.updated", id, { memberIds });
    if (!creating) permissionsChanged();
    return { id, name, memberIds };
  }

  function grant(user, projectId, data) {
    const { subjectType, subjectId, role } = data;
    if (!["user", "team"].includes(subjectType) || typeof subjectId !== "string" ||
        (role !== null && !roles.has(role))) fail(400, "授权对象或角色无效");
    if (subjectType === "team" && role === "owner") fail(400, "项目管理员权限只能直接授予个人");
    if (subjectType === "user") {
      const member = store.member(subjectId);
      if (!member) fail(404, "未找到授权对象");
      if (role && member.disabled) fail(409, "成员已停用，无法新增或更改授权");
      if (role && member.guest && role !== "viewer") fail(403, "访客只能授予只读权限");
    } else if (!store.hasTeam(subjectId)) fail(404, "未找到授权对象");
    const result = { subjectType, subjectId, role };
    store.setGrant(projectId, result);
    if (!store.hasOwner(projectId)) fail(409, "项目至少需要保留一名直接授权的项目管理员");
    record(user, "project.grant", projectId, result);
    permissionsChanged();
    return result;
  }

  async function auth(request, path, data, origin = new URL(request.url).origin) {
    const route = /^\/api\/projects\/([^/]+)\/(grants|rename|profile|profile-field)$/.exec(path);
    if (!route && !routes.has(path)) return membership.handle(request, path, data, origin);
    if (!data || typeof data !== "object" || Array.isArray(data)) fail(400, "请提交 JSON 对象");
    if (path === "/api/logout") {
      db.query("DELETE FROM access_sessions WHERE digest=?").run(cookieKey(request));
      return sessionResponse(request, { ok: true });
    }
    if (["/api/setup", "/api/login", "/api/users"].includes(path)) return account(request, path, data);
    return db.transaction(() => {
      const user = requireUser(request, path === "/api/teams");
      if (path === "/api/teams") return Response.json(team(user, data));
      if (user.guest) fail(403, "访客不能创建或管理项目");
      if (path === "/api/projects") {
        const id = randomUUID();
        const name = nameOf(data.name);
        db.query("INSERT INTO access_projects VALUES(?,?)").run(id, name);
        projectProfiles.create(id, user.id, data);
        grant(user, id, { subjectType: "user", subjectId: user.id, role: "owner" });
        return Response.json({ id, name });
      }
      const [, id, action] = route;
      if (id === WORKSPACE_SCOPE) fail(404, "未找到项目");
      const rights = permissionsFor(user.id, id);
      if (!rights.length) fail(404, "未找到项目");
      if (!rights.includes("manage")) fail(403, "仅项目管理员可以修改项目或授权");
      if (action === "grants") return Response.json(grant(user, id, data));
      if (action === "profile-field") {
        const revision = projectProfiles.updateField(id, data);
        record(user, "project.updated", id, { revision, field: data.field });
        return Response.json({ id, revision });
      }
      const name = nameOf(data.name);
      db.query("UPDATE access_projects SET name=? WHERE id=?").run(name, id);
      if (action === "profile") {
        const revision = projectProfiles.replace(id, data);
        record(user, "project.updated", id, { revision });
        return Response.json({ id, name, revision });
      }
      projectProfiles.renamed(id);
      record(user, "project.renamed", id);
      return Response.json({ id, name });
    }).immediate();
  }

  function manages(userId, projectId) {
    if (projectId !== WORKSPACE_SCOPE) return allowed(userId, projectId, "manage");
    const member = store.member(userId);
    return !!member?.admin && !member.disabled && !member.guest;
  }

  return { auth, snapshot, commandScope, scopePermissions, projectPermissions, allowed, current, manages,
    ticketMembers: store.ticketMembers, dispatchMembers: store.dispatchMembers, dispatchProjects: store.dispatchProjects };
}
