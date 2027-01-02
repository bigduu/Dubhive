import { WORKSPACE_ID } from '../../../packages/resource-wire.js'

// One slot per opted-in physical Client. Withdrawing consent drops its task.
// Neither the project projection nor a borrowed runtime is a control channel.
export function setupStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS agent_setup (
    device TEXT PRIMARY KEY, task TEXT CHECK(json_valid(task))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS agent_programs (
    device TEXT PRIMARY KEY REFERENCES agent_setup(device) ON DELETE CASCADE, capabilities TEXT NOT NULL
  ) STRICT`)
  const clients = db.query(`SELECT r.owner,r.body,d.seen,s.device IS NOT NULL managed,s.task,a.capabilities
    FROM devices d JOIN workspace_resources r ON r.id=d.device AND r.kind='runtime'
    JOIN access_users u ON u.id=r.owner AND u.admin AND NOT u.disabled AND NOT u.guest
    LEFT JOIN agent_setup s ON s.device=d.device
    LEFT JOIN agent_programs a ON a.device=d.device
    WHERE d.project=? AND NOT json_extract(r.body,'$.revoked')
      AND (r.owner=? OR r.id=?)`)
  const read = db.query('SELECT task FROM agent_setup WHERE device=?')
  function select(owner,device) {
    return clients.all(WORKSPACE_ID,owner,device).map(row => ({
      ...row, programs:row.capabilities && JSON.parse(row.capabilities), device:JSON.parse(row.body), task:row.task && JSON.parse(row.task),
    }))
  }
  return {
    owned:owner => select(owner,null),
    target:device => select(null,device)[0],
    save:(device,task) => db.query('UPDATE agent_setup SET task=? WHERE device=?').run(JSON.stringify(task),device),
    consent(device,enabled,programs) {
      const row = read.get(device)
      if (!row && enabled) db.query('INSERT INTO agent_setup(device) VALUES(?)').run(device)
      if (row && !enabled) db.query('DELETE FROM agent_setup WHERE device=?').run(device)
      if (enabled) {
        const before = db.query('SELECT capabilities FROM agent_programs WHERE device=?').get(device)
        const next = programs && JSON.stringify(programs)
        if (next && next !== before?.capabilities)
          db.query('INSERT OR REPLACE INTO agent_programs VALUES (?,?)').run(device,next)
        if (!next && before) db.query('DELETE FROM agent_programs WHERE device=?').run(device)
      }
      return enabled && row?.task ? JSON.parse(row.task) : null
    },
  }
}
