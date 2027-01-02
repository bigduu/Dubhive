// Keep the Client's advertised capabilities separate from the effective
// Workspace policy. A toggle never needs to guess the original capabilities.
export function pluginStorage(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_plugins (
      id TEXT PRIMARY KEY, body TEXT NOT NULL CHECK(json_valid(body))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS plugin_offers (
      device TEXT PRIMARY KEY, body TEXT NOT NULL CHECK(json_valid(body))
    ) STRICT;
  `)
  const offers = db.query('SELECT body FROM plugin_offers WHERE device=?')
  const save = db.query('INSERT OR REPLACE INTO plugin_offers(device,body) VALUES (?,?)')
  const affected = db.query(`SELECT r.body device,o.body offer FROM plugin_offers o
    JOIN workspace_resources r ON o.device=r.id AND r.kind='runtime'
    WHERE EXISTS (SELECT 1 FROM json_each(o.body,'$.harnesses') WHERE json_extract(value,'$.id')=?)`)
  return {
    all:() => db.query('SELECT body FROM agent_plugins ORDER BY rowid').all().map(row => JSON.parse(row.body)),
    put:row => db.query('INSERT OR REPLACE INTO agent_plugins VALUES (?,?)').run(row.id,JSON.stringify(row)),
    record(id,offer) {
      const body = JSON.stringify(offer)
      if (offers.get(id)?.body !== body) save.run(id,body)
    },
    affected:id => affected.all(id).map(r => ({device:JSON.parse(r.device),offer:JSON.parse(r.offer)})),
  }
}
