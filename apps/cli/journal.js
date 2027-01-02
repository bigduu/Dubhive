import { Database } from 'bun:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { check } from './local.js';
import { repositorySchema, replaceRepositories, readRepositories } from './repositories.js';
import { nativeProjectSchema, projectGrants, resolveNativeProject } from './native-projects.js';
import { localKey, wireKey } from './shared.js';

// The process lock has its own database. Never hold a transaction on the job
// database across network or ACP I/O. SQLite releases this lock after a crash.
function exclusive(path, message) {
  const lock = new Database(path);
  try {
    lock.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE');
    return lock;
  } catch {
    lock.close();
    check(false, message);
  }
}

// Share the lock across profiles of the same OS user, even when one profile
// points to a symlink. No lock files or credentials are put in the project.
export function lockWorkspace({ identity }) {
  check(/^\d+:\d+$/.test(identity), '本机工作区标识无效。');
  const locks = join(homedir(), '.dubhive', 'workspace-locks');
  mkdirSync(locks, { recursive: true, mode: 0o700 });
  return exclusive(join(locks, identity.replace(':', '-') + '.sqlite'), '该工作区已被本机另一个 Client 占用。');
}

export function openJournal(home, readonly = false) {
  const path = join(home, 'client.sqlite');
  if (readonly) check(existsSync(path), '本机尚未注册，请先运行 dubhive setup。');
  else mkdirSync(home, { recursive: true, mode: 0o700 });
  let lock, db;
  function close() {
    db?.close();
    lock?.close();
  }
  try {
    if (!readonly) lock = exclusive(join(home, 'lock.sqlite'), '本机 Client 已在运行或注册中。');
    db = readonly ? new Database(path, { readonly: true }) : new Database(path);
    // The command waits for heartbeats on a second, read-only connection.
    // Let a concurrent heartbeat finish without weakening the process lock.
    db.exec('PRAGMA busy_timeout=2500');
    if (!readonly) db.exec(
      'PRAGMA synchronous=FULL;' + repositorySchema + ';' + nativeProjectSchema + ';' +
      'CREATE TABLE IF NOT EXISTS assignment_repositories (id TEXT PRIMARY KEY, repositoryKey TEXT NOT NULL);' +
      'CREATE TABLE IF NOT EXISTS device (singleton INTEGER PRIMARY KEY CHECK(singleton=1), profile TEXT NOT NULL, seen TEXT);' +
      'CREATE TABLE IF NOT EXISTS agent_setup (id TEXT PRIMARY KEY, request TEXT NOT NULL, receipt TEXT);' +
      'CREATE TABLE IF NOT EXISTS shared_bindings (bindingId TEXT PRIMARY KEY, projectId TEXT NOT NULL);' +
      'CREATE TABLE IF NOT EXISTS shared_workspaces (threadId TEXT PRIMARY KEY, slot TEXT NOT NULL UNIQUE, identity TEXT NOT NULL);' +
      'CREATE TABLE IF NOT EXISTS assignments (' +
      'id TEXT PRIMARY KEY, generation INTEGER NOT NULL, claimId TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL, ' +
      'sessionId TEXT, receipt TEXT, acknowledged INTEGER NOT NULL DEFAULT 0);' +
      'CREATE TABLE IF NOT EXISTS turns (assignmentId TEXT PRIMARY KEY, threadId TEXT NOT NULL, ' +
      'scope TEXT NOT NULL, instruction TEXT, mode TEXT NOT NULL);' +
      'CREATE INDEX IF NOT EXISTS thread_turns ON turns(threadId);' +
      'CREATE TABLE IF NOT EXISTS native_sessions (threadId TEXT PRIMARY KEY, slot TEXT NOT NULL UNIQUE, ' +
      'identity TEXT NOT NULL, sessionId TEXT NOT NULL, resumable INTEGER NOT NULL);'
    );
    return {
      home, close,
      register(profile, repositories = []) {
        db.transaction(() => {
          db.query('INSERT INTO device (singleton,profile) VALUES (1,?)').run(JSON.stringify(profile));
          replaceRepositories(db, repositories);
        }).immediate();
      },
      repositories: () => readRepositories(db),
      nativeProjects: () => projectGrants(db),
      nativeProject: job => resolveNativeProject(db, job),
      profile() {
        const row = db.query('SELECT profile FROM device').get();
        return row ? JSON.parse(row.profile) : null;
      },
      updateHarnesses(profile, changes) {
        const merged = { ...profile, ...changes };
        db.query('UPDATE device SET profile=? WHERE singleton=1').run(JSON.stringify(merged));
        Object.assign(profile, changes);
      },
      // A duplicate delivery may replay the receipt, never the installation.
      // A crash after claiming leaves an unknown outcome requiring a fresh request.
      claimSetup(id, request) {
        const inserted = db.query('INSERT OR IGNORE INTO agent_setup (id, request) VALUES (?,?)').run(id, request);
        if (inserted.changes) return null;
        const row = db.query('SELECT request,receipt FROM agent_setup WHERE id=?').get(id);
        if (row.request !== request) return { id, status:'failed', code:'conflict' };
        return row.receipt ? JSON.parse(row.receipt) : { id, status:'failed', code:'offline' };
      },
      finishSetup(profile, receipt, changes) {
        db.transaction(() => {
          const update = db.query('UPDATE agent_setup SET receipt=? WHERE id=? AND receipt IS NULL');
          check(update.run(JSON.stringify(receipt), receipt.id).changes === 1, '智能体接入记录冲突。');
          if (changes) db.query('UPDATE device SET profile=? WHERE singleton=1').run(JSON.stringify({ ...profile, ...changes }));
        }).immediate();
        if (changes) Object.assign(profile, changes);
      },
      updateEndpoint({ server, certificate, pin }) {
        const current = this.profile();
        check(current && server && certificate && pin, '缺少设备或证书信息。');
        db.query('UPDATE device SET profile=?, seen=NULL WHERE singleton=1')
          .run(JSON.stringify({ ...current, server, certificate, pin }));
      },
      heartbeat() {
        db.query('UPDATE device SET seen=?').run(new Date().toISOString());
      },
      status() {
        const { seen } = db.query('SELECT seen FROM device').get();
        const last = db.query('SELECT id,sessionId,receipt,acknowledged FROM assignments ORDER BY rowid DESC LIMIT 1').get();
        const receipt = last?.receipt && JSON.parse(last.receipt);
        return { seen, last: wireKey(last), receipt };
      },
      sharedWorkspace(key) {
        return db.query('SELECT slot,identity FROM shared_workspaces WHERE threadId=?').get(key);
      },
      saveSharedWorkspace(key, slot, identity) {
        db.query('INSERT INTO shared_workspaces VALUES (?,?,?)').run(key, slot, identity);
      },
      claim(job) {
        const { bindingId, generation, projectId, prompt, skills, mcp } = job;
        const id = localKey(bindingId, job.id);
        if (bindingId) {
          db.query('INSERT OR IGNORE INTO shared_bindings VALUES (?,?)').run(bindingId, projectId);
          check(db.query('SELECT projectId FROM shared_bindings WHERE bindingId=?').get(bindingId).projectId === projectId,
            '共享授权与原项目不一致，已停止本次执行。');
        }
        const fingerprint = createHash('sha256').update(JSON.stringify([projectId, generation, prompt, skills, mcp, ...(job.git ? [job.git] : []), ...(job.repositoryKey ? [job.repositoryKey] : []), ...(job.harnessId !== undefined ? [job.harnessId] : []),
          ...(job.pluginRevision !== undefined ? [{pluginRevision:job.pluginRevision}] : []),
          ...(job.pluginVersion !== undefined ? [{pluginVersion:job.pluginVersion}] : []),
          ...(job.nativeProjectKey !== undefined ? [{nativeProjectKey:job.nativeProjectKey}] : []),
          ...(job.thread ? [job.thread, job.instruction] : []), ...(job.nativeSessions ? [true] : [])])).digest('hex');
        const row = db.query('SELECT * FROM assignments WHERE id=?').get(id);
        if (row) {
          check(row.generation === generation, '派工轮次与本机记录不匹配，已停止本次执行。');
          if (!row.sessionId && !row.receipt && !job.revoked) {
            check(fingerprint === row.fingerprint, '同一派工内容已变更，拒绝重复投递。');
          }
          return row;
        }
        check(!job.started && !job.revoked, '服务端任务已经开始或撤权，本机没有原领取记录，拒绝重新执行。');
        const claimId = randomUUID();
        db.transaction(() => {
          db.query('INSERT INTO assignments (id,generation,claimId,fingerprint) VALUES (?,?,?,?)')
            .run(id, generation, claimId, fingerprint);
          if (job.repositoryKey) db.query('INSERT INTO assignment_repositories VALUES (?,?)').run(id,job.repositoryKey);
        }).immediate();
        return { id, generation, claimId };
      },
      // Only a locally bound, completed and acknowledged predecessor may be continued.
      // The server names a turn, never a provider session or a path on this machine.
      previous(threadId) {
        return db.query(`SELECT a.id,a.generation,a.sessionId,t.scope,a.acknowledged,
          n.slot,n.identity,n.sessionId nativeId,n.resumable,json_extract(a.receipt, '$.status') status FROM turns t
          JOIN assignments a ON a.id=t.assignmentId LEFT JOIN native_sessions n ON t.threadId=n.threadId
          WHERE t.threadId=? ORDER BY t.rowid DESC LIMIT 1`).get(threadId);
      },
      bind(id, sessionId, turn) {
        db.transaction(() => {
          const update = db.query('UPDATE assignments SET sessionId=? WHERE id=? AND sessionId IS NULL AND receipt IS NULL');
          check(update.run(sessionId, id).changes === 1, '本机会话记录冲突，已停止执行。');
          if (turn?.native && !turn.last) {
            db.query('INSERT INTO native_sessions (threadId,slot,identity,sessionId,resumable) VALUES (?,?,?,?,?)')
              .run(turn.id, turn.native.slot, turn.native.identity, sessionId, Number(turn.resumable));
          }
          if (turn) db.query('INSERT INTO turns (assignmentId,threadId,scope,instruction,mode) VALUES (?,?,?,?,?)')
            .run(id, turn.id, turn.scope, turn.instruction ?? null, turn.mode);
        })();
      },
      finish(receipt) {
        const update = db.query('UPDATE assignments SET receipt=? WHERE id=? AND receipt IS NULL');
        check(update.run(JSON.stringify(receipt), localKey(receipt.bindingId, receipt.id)).changes === 1, '交付记录冲突，需要核对原会话。');
      },
      interrupted() {
        return db.query('SELECT id,generation,claimId,sessionId FROM assignments WHERE sessionId IS NOT NULL AND receipt IS NULL').all().map(wireKey);
      },
      pending() {
        return db.query('SELECT receipt FROM assignments WHERE receipt IS NOT NULL AND acknowledged=0 ORDER BY rowid')
          .all().map(row => JSON.parse(row.receipt));
      },
      confirmedGit(id,bindingId,repositoryKey) {
        if (!!bindingId !== !!repositoryKey) return null;
        const row=db.query(`SELECT a.receipt FROM assignments a LEFT JOIN assignment_repositories r ON r.id=a.id
          WHERE a.id=? AND a.acknowledged=1 AND r.repositoryKey IS ?`).get(localKey(bindingId,id), repositoryKey ?? null);
        const receipt=row?.receipt && JSON.parse(row.receipt);
        return receipt?.status==='completed' ? receipt.git : null;
      },
      acknowledge(id, bindingId) {
        db.query('UPDATE assignments SET acknowledged=1 WHERE id=?').run(localKey(bindingId, id));
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}
