import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

const fields = [
  'principal', 'assignmentId', 'generation', 'goal', 'title',
  'description', 'acceptance', 'inputRevision', 'feedback',
]

function fail(status, message) {
  throw Object.assign(new Error(message), { status })
}

function validText(value) {
  return typeof value === 'string' && !value.includes('\0') && value.isWellFormed()
}

function immutableRequest(request) {
  if (!request || typeof request !== 'object' ||
      Object.keys(request).length !== fields.length ||
      !fields.every(field => Object.hasOwn(request, field))) {
    fail(400, '派工字段不完整或含有未知字段')
  }
  if (request.principal !== 'local') fail(403, '模拟主机仅接受本机派工')
  const snapshot = {}
  for (const field of fields) {
    const value = request[field]
    const valid = field === 'generation'
      ? Number.isSafeInteger(value) && value > 0
      : validText(value) && (field === 'description' || field === 'feedback' || value.trim())
    if (!valid) fail(400, `派工字段无效 ${field}`)
    snapshot[field] = value
  }
  // The fixed key order makes replay independent of JSON property order.
  return JSON.stringify(snapshot)
}

export function openDemoHost(path, { delayMs = 4000, now = Date.now } = {}) {
  if (!Number.isSafeInteger(delayMs) || delayMs < 0) throw new RangeError('Invalid delayMs')
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS executions (
      principal TEXT NOT NULL,
      assignment_id TEXT NOT NULL,
      request TEXT NOT NULL,
      execution_id TEXT NOT NULL UNIQUE,
      ready_at INTEGER NOT NULL,
      result TEXT,
      PRIMARY KEY (principal, assignment_id)
    ) STRICT;
  `)
  const find = db.prepare('SELECT * FROM executions WHERE principal = ? AND assignment_id = ?')
  const accept = db.prepare(`
    INSERT INTO executions (principal, assignment_id, request, execution_id, ready_at)
    VALUES (?, ?, ?, ?, ?) RETURNING *
  `)
  const finish = db.prepare('UPDATE executions SET result = ? WHERE execution_id = ?')

  // Inspection may publish the first result. Serialize that transition with
  // submission so every caller receives the same committed execution and revision.
  function resolve({ principal, assignmentId }, payload) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const time = now()
      let row = find.get(principal, assignmentId)
      if (payload && !row) {
        row = accept.get(principal, assignmentId, payload, randomUUID(), time + delayMs)
      }
      if (payload && row.request !== payload) {
        fail(409, '派工内容已改变，请使用新的派工 ID')
      }
      let receipt = null
      if (row) {
        const { generation } = JSON.parse(row.request)
        let result = JSON.parse(row.result)
        if (!result && time >= row.ready_at) {
          result = {
            revision: randomUUID(),
            summary: `第 ${generation} 轮流程演练已结束。模拟主机未实际执行任务。`,
            checks: ['未运行测试，未验证验收条件。'],
            terminated: true,
          }
          finish.run(JSON.stringify(result), row.execution_id)
        }
        receipt = {
          assignmentId, generation, executionId: row.execution_id,
          status: result ? 'completed' : 'running', result,
        }
      }
      db.exec('COMMIT')
      return receipt
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  return {
    close() { db.close(); },
    submit(request) { return resolve(request, immutableRequest(request)); },
    inspect({ principal, assignmentId }) {
      if (principal !== 'local' || !validText(assignmentId)) return null
      return resolve({ principal, assignmentId })
    },
  }
}
