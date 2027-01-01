import { isUtf8 } from 'node:buffer'
import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check, field, id, list, now } from './data.js'

const maxBytes = 1024 * 1024
const maxFiles = 64
const text = new Set(['txt', 'md', 'log', 'csv', 'json', 'patch', 'diff'])
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

// Neither the extension nor the browser's content type selects an executable
// renderer. A preview is always literal UTF-8 text or a raster image.
function previewType(name, bytes) {
  const ext = name.split('.').pop().toLowerCase()
  if (text.has(ext)) {
    check(!bytes.includes(0) && isUtf8(bytes), '请上传 UTF-8 编码的文本。')
    return 'text'
  }
  if (ext === 'png' && bytes.subarray(0, 8).equals(png)) return 'image/png'
  if (['jpg', 'jpeg'].includes(ext) && bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return 'image/jpeg'
  check(false, '请上传文本、Markdown、日志、CSV、JSON、补丁、PNG 或 JPEG 文件。')
}

function decode(input) {
  const name = field(input.name, '文件名', 128).normalize('NFC')
  check(!/[\\/:*?"<>|\p{Cc}\p{Cf}]/u.test(name) && !name.startsWith('.') && name.includes('.') &&
    Buffer.byteLength(name) <= 240, '请使用不含路径和特殊符号的文件名。')
  const encoded = input.base64
  check(typeof encoded === 'string' && encoded.length && encoded.length <= 4 * Math.ceil(maxBytes / 3),
    '文件不能为空，单个文件最多 1 MiB。')
  const bytes = Buffer.from(encoded, 'base64')
  check(bytes.length <= maxBytes && encoded === bytes.toString('base64'), '文件内容无效或过大。')
  return { name, bytes, preview: previewType(name, bytes) }
}

// These files are projections of immutable assignment evidence, including
// receipts recorded before the file UI existed. Never expose the execution
// prompt, native session, device token or future changes to review decisions.
function delivery(a, kind) {
  const step = a.workflow?.steps[a.workflow.index].name
  const label = (step || (a.kind === 'human' ? '人工' : '智能体'))
    .replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]/gu, '_')
  const qa = kind === 'check'
  const test = a.git?.check
  const name = qa ? 'QA 测试报告.log' : label + '交付.md'
  const body = qa
    ? [test.name, '提交 ' + a.git.head, '退出码 ' + test.exitCode, '耗时 ' + test.durationMs + ' ms', '', test.output].join('\n')
    : a.summary
  return {
    body,
    meta: {
      id: kind + '-' + a.id, kind, ticketId: a.ticketId, assignmentId: a.id, generation: a.generation,
      actorName: a.submitterName || a.botName, name, preview: 'text', size: Buffer.byteLength(body),
      createdAt: a.completedAt, head: a.git?.head, exitCode: qa ? test.exitCode : undefined,
    },
  }
}

export function createArtifacts(db, store, access) {
  // Store content separately. Board refreshes, notifications and operation
  // receipts carry metadata only. Both writes share the command transaction.
  db.exec(`CREATE TABLE IF NOT EXISTS artifact_bytes (
    project TEXT NOT NULL, id TEXT NOT NULL, bytes BLOB NOT NULL,
    PRIMARY KEY(project,id)
  ) STRICT`)
  const save = db.query('INSERT INTO artifact_bytes VALUES (?,?,?)')
  const read = db.query('SELECT bytes FROM artifact_bytes WHERE project=? AND id=?')
  const versions = db.query(`SELECT count(*) total,
    count(*) FILTER (WHERE json_extract(body,'$.name')=?) sameName FROM entities
    WHERE project=? AND kind='artifact' AND json_extract(body,'$.ticketId')=?`)

  function upload({ projectId: project, user, permissions }, ticketId, input) {
    check(permissions.includes('dispatch') || permissions.includes('review'), '缺少上传附件的权限。', 403)
    check(Object.keys(input).every(k => ['name', 'base64', 'operationId', 'assignmentId'].includes(k)), '附件字段无效。')
    return store.once(project, user.id, 'tickets/' + ticketId + '/artifacts', input, () => {
      store.get(project, 'ticket', ticketId)
      const a = input.assignmentId == null ? null : store.get(project, 'assignment', input.assignmentId)
      if (a) check(a.ticketId === ticketId && a.completedAt && a.summary, '未找到本工单的交付。', 404)
      return persist(project,user,ticketId,decode(input),a)
    })
  }

  function persist(project,user,ticketId,{name,bytes,preview},a) {
    const counts = versions.get(name, project, ticketId)
    check(counts.total < maxFiles, '每张工单最多上传 64 个文件，含历史版本。', 409)
    const key = id()
    save.run(project, key, bytes)
    return store.put(project, 'artifact', {
      id: key, kind: 'upload', ticketId, assignmentId: a?.id ?? null, generation: a?.generation,
      head: a?.git?.head, actorId: user.id, actorName: user.name, createdAt: now(),
      name, preview, size: bytes.length, revision: counts.sameName + 1,
    })
  }

  // Files stay in the compose dialog until the ticket and all its attachments
  // can be committed together. No unclaimed files or redirectable upload keys.
  function attach({projectId,user},ticketId,input) {
    check(input?.projectId === (projectId === WORKSPACE_SCOPE ? null : projectId),'请在当前范围重新确认附件。',409)
    const files = list(input.files,'附件',4)
    let size = 0
    for (const file of files) {
      check(file && typeof file === 'object','附件无效。')
      const decoded = decode(file)
      size += decoded.bytes.length
      check(size <= maxBytes,'建单时附件合计不能超过 1 MiB。')
      persist(projectId,user,ticketId,decoded)
    }
  }

  function snapshot(project, assignments) {
    if (!project) return []
    const files = store.all(project, 'artifact')
    // Group by ticket + source + name. A user upload cannot supersede a
    // generated QA log, even if its displayed filename is identical.
    const revisions = new Map()
    function add(a, kind) {
      const { meta } = delivery(a, kind)
      const key = JSON.stringify([a.ticketId, kind, meta.name])
      meta.revision = (revisions.get(key) ?? 0) + 1
      revisions.set(key, meta.revision)
      files.push(meta)
    }
    for (const a of assignments) {
      if (!a.completedAt || !a.summary) continue
      add(a, 'delivery')
      if (a.git?.check) add(a, 'check')
    }
    return files
  }

  function download(request, project, ticketId, fileId) {
    const user = access.current(request)
    check(user, '请先登录。', 401)
    check(access.allowed(user.id, project, 'view'), '未找到项目。', 404)
    const match = /^(delivery|check)-(.+)$/.exec(fileId)
    let name, content
    if (match) {
      const a = store.get(project, 'assignment', match[2])
      check(a.ticketId === ticketId && a.completedAt && a.summary &&
        (match[1] !== 'check' || a.git?.check), '未找到交付物。', 404)
      const file = delivery(a, match[1])
      name = file.meta.name
      content = file.body
    } else {
      const file = store.get(project, 'artifact', fileId)
      check(file.ticketId === ticketId, '未找到附件。', 404)
      name = file.name
      content = read.get(project, fileId)?.bytes
      check(content, '未找到附件内容。', 404)
    }
    const filename = encodeURIComponent(name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16))
    return new Response(content, { headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': "attachment; filename*=UTF-8''" + filename,
    } })
  }
  return { snapshot, upload, download, attach }
}
