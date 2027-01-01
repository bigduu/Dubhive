import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openJournal } from '../apps/cli/journal.js';
import { execute, setup } from '../apps/cli/service.js';

test('QA rechecks its binding after the local test and never prompts or reruns after a refusal', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dubhive-qa-')));
  const workspace = join(root, 'repo'), home = join(root, 'client'), config = join(root, 'config.json');
  const trace = join(root, 'trace'), reply = join(root, 'reply'), checks = join(root, 'checks');
  const runs = () => existsSync(checks) ? readFileSync(checks, 'utf8').trim().split('\n') : [];
  const reports = [], starts = [], checked = [];
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(request) {
      const body = await request.json();
      switch (new URL(request.url).pathname) {
        case '/api/client/register':
          return Response.json({ deviceId: 'device', token: 'test', projectId: 'project', projectName: 'QA' });
        case '/api/client/start':
          starts.push(body);
          break;
        case '/api/client/report':
          reports.push(body);
          checked.push(runs().length);
          if (body.status === 'running' && reports.length === 2) {
            return Response.json({ error: '授权已撤销' }, { status: 409 });
          }
          break;
        default: return new Response(null, { status: 404 });
      }
      return Response.json({ ok: true });
    },
  });
  let journal;
  try {
    const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Test',
      '-c', 'user.email=test@localhost', ...args], { cwd: root, encoding: 'utf8', stdio: 'pipe',
      env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: 'file' } }).trim();
    git('init', '--bare', '--initial-branch=main', 'origin.git');
    git('clone', join(root, 'origin.git'), workspace);
    // The check records its actual checkout outside the tracked tree, even if the client restarts.
    writeFileSync(join(workspace, 'qa.test.js'), [
      "import { test, expect } from 'bun:test';",
      "import { appendFileSync } from 'node:fs';",
      "test('sum', () => { expect(2 + 3).toBe(5);",
      "appendFileSync(" + JSON.stringify(checks) + ", process.cwd() + '\\n'); });",
    ].join('\n'));
    git('-C', workspace, 'add', 'qa.test.js');
    git('-C', workspace, 'commit', '-m', 'QA base');
    const base = git('-C', workspace, 'rev-parse', 'HEAD');
    writeFileSync(reply, 'unexpected prompt');
    writeFileSync(config, JSON.stringify({
      harness: { name: 'QA', command: process.execPath, args: [join(import.meta.dir, 'client-peer.js'), 'delivery', trace, reply] },
      git: { repository: 'qa', remote: 'origin', base, check: { name: 'bun test', command: process.execPath, args: ['test'] } },
    }));
    journal = openJournal(home);
    await setup(journal, { server: server.url.origin, name: 'QA', workspace, code: 'test', config });
    const id = crypto.randomUUID(), runId = crypto.randomUUID();
    const job = { id, projectId: 'project', generation: 3, prompt: '核对测试', skills: [], mcp: [], started: false,
      git: { mode: 'test', repository: 'qa', base, input: base, sourceId: null, runId },
      thread: { id, previousId: null, ticketId: 'ticket', botId: 'qa', botRevision: 1, runId, step: 2 } };
    await execute(journal, journal.profile(), job);
    journal.close();
    journal = openJournal(home);
    await execute(journal, journal.profile(), { ...job, started: true });

    const calls = readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const sessions = calls.filter(row => row.method === 'session/new');
    expect(sessions).toHaveLength(1);
    expect(runs()).toEqual([sessions[0].params.cwd]);
    expect(reports.map(row => row.status)).toEqual(['running', 'running', 'unknown']);
    expect(checked).toEqual([0, 1, 1]);
    expect(starts).toHaveLength(1);
    const binding = { id, generation: job.generation, claimId: starts[0].claimId, sessionId: sessions[0].sessionId };
    expect(reports[0]).toMatchObject({ ...binding, sessionMode: 'new' });
    expect(reports[1]).toEqual(reports[0]);
    expect(reports[2]).toMatchObject(binding);
    expect(calls.filter(row => row.method === 'session/prompt')).toEqual([]);
    expect(journal.status().receipt).toEqual(reports[2]);
    expect(journal.pending()).toEqual([]);
  } finally {
    journal?.close();
    await server.stop(true);
    rmSync(root, { recursive: true, force: true });
  }
}, 15000);
