import { createHmac, timingSafeEqual } from 'node:crypto'

function configure(env) {
  const { GITHUB_REPOSITORY: repo, GITHUB_WORKFLOW_PATH: path, GITHUB_BRANCH_PREFIX: prefix,
    GITHUB_WEBHOOK_SECRET: secret, DUBHIVE_HOOK_URL: endpoint, DUBHIVE_HOOK_TOKEN: token } = env
  const port = Number(env.PORT ?? 43951)
  const url = URL.parse(endpoint)
  if (!url || url.username || url.password || url.hash || url.search ||
      !/^\/api\/(?:hooks|links)\/[a-f0-9-]{36}$/.test(url.pathname) ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost','127.0.0.1'].includes(url.hostname))))
    throw new Error('DUBHIVE_HOOK_URL must be a local or HTTPS DubHive hook')
  if (!/^[\w-]{43}$/.test(token) || !secret || secret.length < 32 || secret === token)
    throw new Error('Provide distinct GITHUB_WEBHOOK_SECRET (32+ characters) and DUBHIVE_HOOK_TOKEN')
  if (!/^[\w-]+\/[\w.-]+$/.test(repo) || ['.','..'].includes(repo.split('/')[1]) ||
      !/^\.github\/workflows\/[^/]+\.ya?ml$/.test(path) || !/^(?:[\w.-]+\/)+$/.test(prefix))
    throw new Error('Check GITHUB_REPOSITORY, GITHUB_WORKFLOW_PATH and GITHUB_BRANCH_PREFIX (ending with /)')
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid PORT')
  return { repo, path, prefix, secret, url, token, port }
}

function authentic(raw, signature, secret) {
  if (!/^sha256=[a-f0-9]{64}$/.test(signature)) return false
  const expected = createHmac('sha256',secret).update(raw).digest()
  return timingSafeEqual(expected,Buffer.from(signature.slice(7),'hex'))
}

const positive = n => Number.isSafeInteger(n) && n > 0

// Only immutable identifiers and an enumerated result cross the boundary.
// In particular never relay delivery headers, branch names, URLs or logs as instructions.
function signal(payload, { repo, path, prefix }) {
  const run = payload?.workflow_run
  const matches = value => typeof value === 'string' && value.toLowerCase() === repo.toLowerCase()
  if (payload?.action !== 'completed' || run?.status !== 'completed' || run.event !== 'push' ||
      !['success','failure'].includes(run.conclusion) || run.path !== path ||
      !matches(payload.repository?.full_name) || !matches(run.head_repository?.full_name) ||
      typeof run.head_branch !== 'string' || !run.head_branch.startsWith(prefix) || run.head_branch === prefix ||
      !positive(run.id) || !positive(run.run_attempt) || typeof run.head_sha !== 'string' || !/^[0-9a-f]{40}$/.test(run.head_sha))
    return null
  return { eventId:'github:' + run.id + ':' + run.run_attempt, sha:run.head_sha,
    status:run.conclusion, runUrl:'https://github.com/' + repo + '/actions/runs/' + run.id }
}

// Keep attempts inside a single webhook request. DubHive deduplicates the run
// and attempt even if a response is lost after the transaction commits.
async function deliver({ url, token }, event) {
  const body = JSON.stringify(event)
  const headers = { authorization:'Bearer ' + token, 'content-type':'application/json' }
  let status
  for (const delay of [0,200,600]) {
    if (delay) await Bun.sleep(delay)
    const response = await fetch(url,{ method:'POST',headers,body,redirect:'manual',
      signal:AbortSignal.timeout(2000) }).catch(() => null)
    status = response?.status ?? 503
    await response?.body?.cancel().catch(() => {})
    if (status < 500 && status !== 408 && status !== 429) break
  }
  return status
}

const reply = status => new Response(null,{ status })

export function startGitHubActions(env = process.env, log = console.info) {
  const config = configure(env)
  return Bun.serve({
    hostname:'127.0.0.1',port:config.port,development:false,maxRequestBodySize:2 * 1024 * 1024,
    async fetch(request) {
      if (request.method !== 'POST' || new URL(request.url).pathname !== '/github') return reply(404)
      if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type'))) return reply(415)
      const raw = Buffer.from(await request.arrayBuffer())
      if (!authentic(raw,request.headers.get('x-hub-signature-256'),config.secret)) return reply(401)
      const kind = request.headers.get('x-github-event')
      if (kind === 'ping') return reply(200)
      const project = config.url.pathname.startsWith('/api/links/')
      if (kind !== 'workflow_run' && !(project && kind === 'pull_request')) return reply(204)
      let payload
      try { payload = JSON.parse(raw.toString('utf8')) } catch { return reply(400) }
      let event = signal(payload,config)
      if(project && kind==='workflow_run' && event) {
        Object.assign(event,{repo:config.repo,workflow:config.path,branch:payload.workflow_run.head_branch})
      } else if(kind==='pull_request') {
        const pr = payload?.pull_request
        const matches = repo=>repo?.full_name?.toLowerCase()===config.repo.toLowerCase()
        if(!matches(payload?.repository) || !matches(pr?.head?.repo) || !positive(pr.number) ||
          typeof pr.head.ref!=='string' || !pr.head.ref.startsWith(config.prefix) ||
          !/^[0-9a-f]{40}$/.test(pr.head.sha) || !['open','closed'].includes(pr.state) ||
          !positive(Date.parse(pr.updated_at))) return reply(204)
        event = {type:'pull_request', repo:config.repo, branch:pr.head.ref, sha:pr.head.sha,
          number:pr.number, updated:Date.parse(pr.updated_at), state:pr.merged?'merged':pr.state,
          eventId:'pr:'+pr.number+':'+Date.parse(pr.updated_at)+':'+pr.head.sha+':'+pr.state}
      }
      if (!event) return reply(204)
      const status = await deliver(config,event)
      log(event.eventId,event.sha,event.status,'DubHive HTTP',status)
      return reply(status >= 200 && status < 300 ? 200 : 502)
    },
    error:() => reply(500),
  })
}

if (import.meta.main) {
  const server = startGitHubActions()
  console.info('GitHub Actions webhook listening on http://127.0.0.1:' + server.port + '/github')
}
