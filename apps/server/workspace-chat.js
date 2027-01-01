import { check, current, id } from './data.js'
import { selectHarness } from './harnesses.js'
import { validatePins } from './project-skills.js'
import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'

// A personal lane is neither a project grant nor a project device. This
// stable, opaque binding forces the Client onto its isolated workspace path
// even when the physical runtime was originally paired inside a project.
export function workspaceChat(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS workspace_chat_bindings (
    device TEXT PRIMARY KEY, owner TEXT NOT NULL, binding TEXT NOT NULL UNIQUE
  ) STRICT`)
  const lookup = db.query('SELECT binding FROM workspace_chat_bindings WHERE device=? AND owner=?')
  function resource(actor, key, kind) {
    const row = typeof key === 'string' && db.query('SELECT body FROM workspace_resources WHERE id=? AND owner=? AND kind=?')
      .get(key, actor, kind)
    const body = row && JSON.parse(row.body)
    check(body && !body.revoked && !body.missingBinding, '找不到可用的工作空间资源。', 404)
    return body
  }

  function target(actor, botId, revision, create) {
    const bot = resource(actor, botId, 'bot')
    if (revision !== undefined) current(bot.revision, revision)
    const device = resource(actor, bot.deviceId, 'runtime')
    check(device.sharedProjects, '请先连接支持隔离工作目录的新版 Client。', 409)
    const harness = selectHarness(device, bot)
    const skills = validatePins(bot.projectSkills, pin => {
      const doc = resource(actor, pin.id, 'skill')
      const version = doc.versions.find(v => v.revision === pin.revision)
      check(version, '已绑定的 Skill 版本不可用。', 409)
      return version
    })
    let binding = lookup.get(device.id, actor)?.binding
    if (!binding && create) {
      binding = id()
      db.query('INSERT INTO workspace_chat_bindings VALUES(?,?,?)').run(device.id, actor, binding)
    }
    return { bot, device: { ...device, id:binding }, harness, skills }
  }

  // Only the resource owner can correlate a workspace agent with its project
  // aliases. Even an administrator cannot address someone else's private lane.
  const agents = actor => db.query("SELECT id FROM workspace_resources WHERE owner=? AND kind='bot' ORDER BY rowid").all(actor)
  const aliases = actor => new Map(db.query(`SELECT CASE WHEN g.direct THEN g.resource ELSE g.id END alias,
      r.id resource FROM resource_grants g JOIN workspace_resources r ON r.id=g.resourceId
      WHERE r.owner=? AND g.kind='bot' AND g.revokedAt IS NULL`).all(actor).map(r=>[r.alias,r.resource]))

  function lane(device) {
    const row = db.query(`SELECT c.binding FROM workspace_chat_bindings c JOIN workspace_resources r
      ON c.device=r.id AND c.owner=r.owner WHERE c.device=?`).get(device.id)
    return row && {project:WORKSPACE_SCOPE,device:{id:row.binding,defaultHarnessId:device.defaultHarnessId},
      legacy:false,enabled:!device.revoked}
  }
  return { target, agents, aliases, lane }
}
