// Durable host identity and dispatch checkpoints share the board transaction.
// The compare-and-set before each POST elects just one sender across processes.
export function bindHost(db, host) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS board_host (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1), config TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS dispatch_checkpoints (
      assignmentId TEXT PRIMARY KEY REFERENCES assignments, phase TEXT NOT NULL, binding TEXT
    ) STRICT;
    BEGIN IMMEDIATE;
  `);
  try {
    const config = JSON.stringify(host);
    const saved = db.prepare('SELECT config FROM board_host').get();
    const legacy = !saved && db.prepare('SELECT 1 FROM goals LIMIT 1').get();
    if ((saved && saved.config !== config) || (legacy && host.id !== 'demo')) {
      throw new Error('此看板已绑定其他主机或工作区，请恢复原配置或使用新的数据目录');
    }
    if (!saved) db.prepare('INSERT INTO board_host VALUES (1, ?)').run(config);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    db.close();
    throw error;
  }

  return {
    init(id) {
      db.prepare("INSERT INTO dispatch_checkpoints VALUES (?, 'ready', NULL)").run(id);
    },
    read(id) {
      const row = db.prepare(`SELECT phase, binding, request FROM dispatch_checkpoints
        JOIN assignments ON assignments.id = assignmentId WHERE assignmentId = ?`).get(id);
      if (!row) throw new Error('缺少派工回执，无法自动重派');
      return { phase: row.phase, binding: JSON.parse(row.binding), request: JSON.parse(row.request) };
    },
    move(id, expected, phase, binding = null) {
      const change = db.prepare('UPDATE dispatch_checkpoints SET phase = ?, binding = ? WHERE assignmentId = ? AND phase = ?')
        .run(phase, binding && JSON.stringify(binding), id, expected);
      if (!change.changes) throw new Error('派工状态已经改变');
    },
  };
}
