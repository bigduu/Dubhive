import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WORKSPACE_SCOPE } from "../packages/resource-wire.js";
import { createAccess } from "../apps/server/access.js";

const password = "测试口令 for Dubhive";
const databases = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

function fixture(onPermissionsChanged) {
  const db = new Database(":memory:");
  databases.push(db);
  const api = createAccess(db, onPermissionsChanged);
  const request = cookie => new Request("http://127.0.0.1/api/board", {
    headers: cookie ? { Cookie: cookie } : {},
  });
  const post = async (path, data = {}, cookie) => {
    const response = await api.auth(request(cookie), "/api/" + path, data);
    expect(response.status).toBe(200);
    const header = response.headers.get("set-cookie");
    return { body: await response.json(), header, cookie: header?.split(";")[0] };
  };
  const board = (cookie, project = null) => api.snapshot(request(cookie), project);
  const signIn = async (name, admin) => {
    if (admin) await post("users", { name, password }, admin);
    const { body, cookie } = await post(admin ? "login" : "setup", { name, password });
    return { ...body, cookie };
  };
  return { db, api, request, board, post, signIn };
}

test("first setup is atomic, sessions expire, and login rotates the browser cookie", async () => {
  const { db, api, request, post, board } = fixture();
  expect(board()).toEqual({ setup: true, user: null });
  expect(await api.auth(request(), "/api/devices", {})).toBeUndefined();
  await expect(post("setup", { name: "root", password: "short" })).rejects.toMatchObject({ status: 400 });
  const attempts = await Promise.allSettled(["甲", "乙"].map(name => post("setup", { name, password })));
  expect(attempts.filter(a => a.status === "fulfilled")).toHaveLength(1);
  expect(attempts.find(a => a.status === "rejected").reason.status).toBe(409);
  const { body, header, cookie } = attempts.find(a => a.status === "fulfilled").value;
  expect(header).toMatch(/HttpOnly/i);
  expect(header).toMatch(/SameSite=Strict/i);
  expect(header).toMatch(/Path=\//);
  expect(body.admin).toBe(true);
  expect(board(cookie).user).toEqual(body);
  expect(board()).toEqual({ setup: false, user: null });
  const credentials = { name: body.name, password };
  await expect(post("login", { ...credentials, password: "different" })).rejects.toMatchObject({ status: 401 });
  const second = await post("login", credentials, cookie);
  expect(second.cookie).not.toBe(cookie);
  expect(board(cookie).user).toBeNull();
  expect(createAccess(db).snapshot(request(second.cookie), null).user).toEqual(body);
  expect(JSON.stringify(board(second.cookie))).not.toContain(password);
  expect(JSON.stringify(board(second.cookie))).not.toContain("argon2");
  expect(db.serialize().includes(Buffer.from(second.cookie.split("=")[1]))).toBe(false);
  expect(db.serialize().includes(Buffer.from(password))).toBe(false);
  const logout = await post("logout", {}, second.cookie);
  expect(logout.header).toContain("Max-Age=0");
  expect(board(second.cookie).user).toBeNull();
  const third = await post("login", credentials);
  db.run("UPDATE access_sessions SET expiresAt=0");
  expect(board(third.cookie).user).toBeNull();
  await expect(post("projects", { name: "过期" }, third.cookie)).rejects.toMatchObject({ status: 401 });
});

test("writes load only the authorized project, never a directory or an implicit project", async () => {
  const { api, request, signIn, post, board } = fixture();
  const owner = await signIn("管理");
  const other = await signIn("同事", owner.cookie);
  const { body: project } = await post("projects", { name: "交付", overview: "项目内说明" }, owner.cookie);
  await post("projects", { name: "另一个项目" }, owner.cookie);
  const actor = api.current(request(owner.cookie));
  const scope = api.commandScope(actor, project.id);
  expect(scope).toEqual({ projectId: project.id, user: actor,
    permissions: board(owner.cookie, project.id).permissions,
    profile: { name: "交付", leadId: owner.id, revision: 1, overview: "项目内说明" } });
  expect(api.commandScope(actor, WORKSPACE_SCOPE)).toEqual({ projectId: WORKSPACE_SCOPE, user: actor,
    permissions: board(owner.cookie, WORKSPACE_SCOPE).permissions, profile: null });
  expect(() => api.commandScope(actor, null)).toThrow(expect.objectContaining({ status: 404 }));
  expect(() => api.commandScope(api.current(request(other.cookie)), project.id))
    .toThrow(expect.objectContaining({ status: 404 }));
});

test("a space admin manages accounts and teams without access to private projects", async () => {
  const { post, board, signIn, api } = fixture();
  const admin = await signIn("管理");
  const owner = await signIn("负责人", admin.cookie);
  const peer = await signIn("同事", admin.cookie);
  const team = { name: "开发", memberIds: [peer.id] };
  await expect(post("teams", team, owner.cookie)).rejects.toMatchObject({ status: 403 });
  await expect(post("users", { name: "新人", password }, owner.cookie)).rejects.toMatchObject({ status: 403 });
  const { body: dev } = await post("teams", team, admin.cookie);
  expect(board(owner.cookie).teams).toEqual([]);
  expect(board(owner.cookie).users.map(u => u.id)).toEqual([owner.id]);
  expect(board(peer.cookie).teams).toEqual([dev]);
  const { body: p } = await post("projects", { name: "私有项目" }, owner.cookie);
  const mine = board(owner.cookie, p.id);
  expect(mine.teams).toEqual([{ ...dev, memberIds: [] }]);
  expect(mine.users.map(u => u.id)).toContain(peer.id);
  expect(mine.permissions).toEqual(["view", "manage", "dispatch", "review"]);
  for (const other of [admin, peer]) {
    const home = board(other.cookie);
    expect(home.projects).toEqual([]);
    expect(home.projectId).toBeNull();
    expect(home.permissions).toEqual([]);
    expect(home.grants).toEqual([]);
    expect(api.allowed(other.id, p.id, "view")).toBe(false);
    expect(() => board(other.cookie, p.id)).toThrow(expect.objectContaining({ status: 404 }));
    await expect(post("projects/" + p.id + "/rename", { name: "修改" }, other.cookie))
      .rejects.toMatchObject({ status: 404 });
  }
  const rename = await post("projects/" + p.id + "/rename", { name: "交付记录" }, owner.cookie);
  expect(rename.body).toEqual({ ...p, name: "交付记录" });
  expect(board(owner.cookie).projects).toEqual([rename.body]);
});

test("directory visibility follows only the selected project and current team membership", async () => {
  const { post, board, signIn } = fixture();
  const admin = await signIn("管理员");
  const lead = await signIn("项目负责人", admin.cookie);
  const peer = await signIn("团队成员", admin.cookie);
  const { body: team } = await post("teams", { name: "产品组", memberIds: [peer.id] }, admin.cookie);
  const { body: owned } = await post("projects", { name: "交付" }, lead.cookie);
  const { body: other } = await post("projects", { name: "只读" }, admin.cookie);
  const grant = (subjectType, subjectId) =>
    post("projects/" + other.id + "/grants", { subjectType, subjectId, role: "viewer" }, admin.cookie);
  await grant("user", lead.id);
  await grant("team", team.id);

  const managed = board(lead.cookie, owned.id);
  expect(managed.users.map(u => u.id)).toContain(peer.id);
  expect(managed.teams).toEqual([{ ...team, memberIds: [] }]);
  expect(managed.grants).toEqual([{ subjectType: "user", subjectId: lead.id, role: "owner" }]);
  function restricted(scope) {
    const view = board(lead.cookie, scope);
    expect(view.users.map(u => u.id)).toEqual([lead.id]);
    expect(view.teams).toEqual([]);
    expect(view.grants).toEqual([]);
    expect(view.leadCandidates).toEqual([]);
  }
  restricted(other.id);
  restricted(WORKSPACE_SCOPE);
  const joined = { ...team, memberIds: [peer.id, lead.id] };
  await post("teams", joined, admin.cookie);
  expect(board(lead.cookie, other.id).teams).toEqual([joined]);
  await post("teams", team, admin.cookie);
  restricted(other.id);
  restricted(WORKSPACE_SCOPE);
  expect(board(lead.cookie, owned.id).teams).toEqual([{ ...team, memberIds: [] }]);
});

test("current direct and Team permissions are combined per project and revoked immediately", async () => {
  const { post, board, signIn, api } = fixture();
  const owner = await signIn("管理员");
  const user = await signIn("开发者", owner.cookie);
  const { body: team } = await post("teams", { name: "前端组", memberIds: [user.id] }, owner.cookie);
  const { body: a } = await post("projects", { name: "应用" }, owner.cookie);
  const { body: b } = await post("projects", { name: "内核" }, owner.cookie);
  const grant = (p, type, subjectId, role, actor = owner) =>
    post("projects/" + p.id + "/grants", { subjectType: type, subjectId, role }, actor.cookie);
  await grant(a, "team", team.id, "dispatcher");
  await grant(b, "team", team.id, "viewer");
  await grant(a, "user", user.id, "reviewer");
  const view = board(user.cookie, a.id);
  expect(view.projects).toEqual([a, b]);
  expect(view.grants).toEqual([]);
  expect(view.permissions).toEqual(["view", "dispatch", "review"]);
  expect(board(user.cookie, b.id).permissions).toEqual(["view"]);
  expect(api.allowed(user.id, a.id, "dispatch")).toBe(true);
  expect(api.allowed(user.id, b.id, "dispatch")).toBe(false);
  expect(api.allowed(user.id, a.id, "unknown")).toBe(false);
  await expect(grant(a, "user", user.id, "owner", user)).rejects.toMatchObject({ status: 403 });
  await expect(post("projects/" + b.id + "/rename", { name: "变更" }, user.cookie))
    .rejects.toMatchObject({ status: 403 });
  await grant(a, "user", user.id, "dispatcher");
  await grant(a, "team", team.id, null);
  expect(board(user.cookie, a.id).permissions).toEqual(["view", "dispatch"]);
  await grant(a, "user", user.id, null);
  expect(board(user.cookie).projects).toEqual([b]);
  expect(api.allowed(user.id, a.id, "view")).toBe(false);
  expect(() => board(user.cookie, a.id)).toThrow(expect.objectContaining({ status: 404 }));
  await post("teams", { ...team, memberIds: [] }, owner.cookie);
  expect(board(user.cookie).projects).toEqual([]);
  expect(api.allowed(user.id, b.id, "view")).toBe(false);
});

test("invalid changes roll back and at least one personal owner remains", async () => {
  const { post, board, signIn } = fixture();
  const admin = await signIn("Admin");
  const user = await signIn("其他人", admin.cookie);
  await expect(post("users", { name: "admin", password }, admin.cookie)).rejects.toMatchObject({ status: 409 });
  const { body: project } = await post("projects", { name: "项目" }, admin.cookie);
  const { body: team } = await post("teams", { name: "一组", memberIds: [user.id] }, admin.cookie);
  await expect(post("teams", { ...team, name: "改名", memberIds: [user.id, "missing"] }, admin.cookie))
    .rejects.toMatchObject({ status: 404 });
  expect(board(admin.cookie).teams).toEqual([team]);
  const role = (subjectId, role, subjectType = "user") => post("projects/" + project.id + "/grants",
    { subjectType, subjectId, role }, admin.cookie);
  await expect(role(team.id, "viewer")).rejects.toMatchObject({ status: 404 });
  await expect(role(user.id, "admin")).rejects.toMatchObject({ status: 400 });
  await expect(role(team.id, "owner", "team")).rejects.toMatchObject({ status: 400 });
  expect(board(user.cookie).projects).toEqual([]);
  await expect(role(admin.id, "viewer")).rejects.toMatchObject({ status: 409 });
  await expect(role(admin.id, null)).rejects.toMatchObject({ status: 409 });
  expect(board(admin.cookie).permissions).toContain("manage");
  await role(user.id, "owner");
  await role(admin.id, null);
  expect(board(admin.cookie).projects).toEqual([]);
  expect(board(user.cookie).permissions).toContain("manage");
});

test("grant and membership changes reconcile permissions inside the audit transaction", async () => {
  const changes = [];
  let observe;
  const { api, db, post, signIn } = fixture(() => {
    if (!observe) return;
    expect(db.inTransaction).toBe(true);
    const { action } = db.query("SELECT action FROM access_changes ORDER BY seq DESC LIMIT 1").get();
    changes.push([action, observe()]);
    if (changes.length === 2) throw new Error("模拟对账失败");
  });
  const owner = await signIn("项目负责人");
  const person = await signIn("组员", owner.cookie);
  const { body: project } = await post("projects", { name: "桌面" }, owner.cookie);
  const { body: team } = await post("teams", { name: "设备组", memberIds: [person.id] }, owner.cookie);
  observe = () => api.allowed(person.id, project.id, "dispatch");
  const path = "projects/" + project.id + "/grants";
  const target = { subjectType: "team", subjectId: team.id };
  await post(path, { ...target, role: "dispatcher" }, owner.cookie);
  const leave = () => post("teams", { ...team, memberIds: [] }, owner.cookie);
  await expect(leave()).rejects.toThrow("模拟对账失败");
  expect(observe()).toBe(true);
  expect(db.query("SELECT count(*) AS n FROM access_changes WHERE action='team.updated'").get().n).toBe(0);
  await leave();
  await post("teams", team, owner.cookie);
  await post(path, { ...target, role: null }, owner.cookie);
  expect(changes).toEqual([
    ["project.grant", true], ["team.updated", false], ["team.updated", false],
    ["team.updated", true], ["project.grant", false],
  ]);
});

test("HTTP sessions and project grants survive reopening SQLite, revocation reaches the old browser", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dubhive-access-"));
  const path = join(dir, "access.sqlite");
  let db = new Database(path);
  let access = createAccess(db);
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      try {
        return request.method === "GET"
          ? Response.json(access.snapshot(request, url.searchParams.get("project")))
          : await access.auth(request, url.pathname, await request.json());
      } catch (error) {
        return Response.json({ error: error.message }, { status: error.status ?? 500 });
      }
    },
  });
  const send = async (route, cookie, body) => {
    const response = await fetch(new URL("/api/" + route, server.url), {
      method: body ? "POST" : "GET",
      headers: { cookie: cookie || "", "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json(),
      cookie: response.headers.get("set-cookie")?.split(";")[0] };
  };
  try {
    const owner = await send("setup", null, { name: "项目经理", password });
    const member = { name: "项目验收人", password };
    const { body: user } = await send("users", owner.cookie, member);
    const reviewer = await send("login", null, member);
    const { body: project } = await send("projects", owner.cookie, { name: "发版" });
    const route = "projects/" + project.id + "/grants";
    const subject = { subjectType: "user", subjectId: user.id };
    expect((await send(route, owner.cookie, { ...subject, role: "reviewer" })).status).toBe(200);
    db.close();
    db = new Database(path);
    access = createAccess(db);
    const scoped = "board?project=" + project.id;
    expect((await send(scoped, reviewer.cookie)).body.permissions).toEqual(["view", "review"]);
    expect((await send(route, owner.cookie, { ...subject, role: null })).status).toBe(200);
    expect((await send(scoped, reviewer.cookie)).status).toBe(404);
    expect((await send("board", reviewer.cookie)).body.projects).toEqual([]);
  } finally {
    await server.stop(true);
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
