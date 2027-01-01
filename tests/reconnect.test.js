import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openJournal } from '../apps/cli/journal.js';
import { daemon, setup } from '../apps/cli/service.js';
import { createServer } from '../apps/server/index.js';
import { connection } from './http.js';

async function until(predicate) {
  const end = Date.now() + 10000;
  while (!predicate()) {
    if (Date.now() >= end) throw new Error('Timed out waiting for Client recovery');
    await Bun.sleep(20);
  }
}

test('a running Client reconnects, delivers the original receipt and starts the next queued job once', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dubhive-reconnect-')));
  const workspace = join(root, 'project');
  const control = new AbortController();
  const journal = openJournal(join(root, 'client'));
  const start = (port = 0, clientPort = 0) => createServer({ home: join(root, 'server'), port, clientPort, clientUrl: null });
  let server = start(), loop;
  try {
    const owner = connection({ get url() { return server.url; } });
    await owner.request('setup', { name: 'Owner', password: 'reconnect-test-only' });
    const project = await owner.request('projects', { name: '交付' });
    const post = (path, data) => owner.project(project, path, data);
    const { code } = await post('pair', {});
    const config = join(root, 'local.json');
    mkdirSync(workspace);
    writeFileSync(config, JSON.stringify({ harness: {
      name: 'Scripted ACP', command: process.execPath, args: [join(import.meta.dir, 'client-peer.js'), 'scripted'],
    } }));
    await setup(journal, { code, workspace, config, server: server.clientUrl, name: 'Worker' });
    const profile = journal.profile();
    const bot = await post('bots', { name: '检查员', instructions: '核对报告', deviceId: profile.deviceId });
    async function enqueue(title) {
      const ticket = await post('tickets', { operationId: title, title, acceptance: '返回报告' });
      return post('tickets/' + ticket.id + '/dispatch', {
        operationId: ticket.id, version: ticket.version, botId: bot.id, botRevision: bot.revision,
      });
    }
    const first = await enqueue('第一项'), second = await enqueue('第二项');
    const prompts = () => readFileSync(join(workspace, 'calls'), 'utf8').trim().split('\n')
      .map(line => JSON.parse(line)).filter(event => event.method === 'session/prompt');
    const touch = (file, value = '') => writeFileSync(join(workspace, file), value);
    touch('mode', 'progress');
    touch('pause');
    const messages = [];
    loop = daemon(journal, profile, control.signal, { log: text => messages.push(text) });
    await until(() => prompts().length === 1);
    const port = Number(new URL(server.url).port), clientPort = Number(new URL(server.clientUrl).port);
    await server.stop();
    server = null;
    await until(() => messages.length > 0); // Active heartbeat detects the interruption.
    touch('resume');
    touch('finish');
    await until(() => journal.pending().length === 1);
    const [receipt] = journal.pending();
    expect(receipt).toMatchObject({ id: first.id, status: 'completed', sessionId: prompts()[0].sessionId });
    server = start(port, clientPort);
    await until(() => {
      const { last } = journal.status();
      return last?.id === second.id && last.acknowledged === 1;
    });
    const { assignments } = await owner.board(project);
    expect(assignments.map(a => a.status)).toEqual(['review', 'review']);
    expect(assignments[0]).toMatchObject({ summary: receipt.summary, sessionMode: 'new', thread: { id: first.id } });
    expect(assignments[1]).toMatchObject({ sessionMode: 'new', thread: { id: second.id } });
    expect(assignments.every(a => !a.sessionId)).toBe(true);
    expect(prompts().map(p => p.sessionId)).toEqual(assignments.map(a => journal.previous(a.thread.id).sessionId));
    expect(journal.pending()).toEqual([]);
    expect(messages).toHaveLength(2);
    expect(messages[0]).toContain('自动重连');
    expect(messages[1]).toContain('重新连接');
    for (const secret of [code, profile.token, receipt.claimId, receipt.sessionId, root]) {
      expect(messages.join('')).not.toContain(secret);
    }
  } finally {
    control.abort();
    await loop;
    journal.close();
    await server?.stop();
    rmSync(root, { recursive: true, force: true });
  }
}, 20000);

test('an unconfirmed report stays durable across denied attempts and blocks polling until acknowledged', async () => {
  const home = mkdtempSync(join(tmpdir(), 'dubhive-replay-'));
  const requests = [], timings = [], messages = [];
  const control = new AbortController();
  const app = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(request) {
      const action = new URL(request.url).pathname.split('/').at(-1);
      requests.push({ action, body: await request.json() });
      if (requests.length <= 2) return Response.json({ error: 'private diagnostic' }, { status: 403 });
      return Response.json(action === 'report' ? { ok: true } : { job: null });
    },
  });
  let journal = openJournal(home);
  try {
    journal.register({ server: app.url.origin, token: 'private-test-token' });
    const key = journal.claim({ id: 'job', generation: 1, projectId: 'project', prompt: 'private prompt' });
    const receipt = { ...key, status: 'completed', sessionId: 'private-session', summary: 'private delivery' };
    journal.bind(key.id, receipt.sessionId);
    journal.finish(receipt);
    journal.close();
    journal = openJournal(home);
    await daemon(journal, journal.profile(), control.signal, {
      log: text => messages.push(text),
      wait(ms) {
        timings.push(ms);
        if (timings.length === 3) control.abort();
        else expect(journal.pending()).toEqual([receipt]);
      },
    });
    expect(timings[0]).toBeGreaterThanOrEqual(45000);
    expect(timings[1]).toBeGreaterThanOrEqual(45000);
    expect(timings[2]).toBe(1500);
    expect(requests.map(row => row.action)).toEqual(['report', 'report', 'report', 'poll']);
    for (const row of requests.slice(0, 3)) expect(row.body).toEqual(receipt);
    expect(journal.pending()).toEqual([]);
    expect(messages).toHaveLength(2);
    expect(messages.join('')).not.toContain('private');
  } finally {
    journal.close();
    await app.stop(true);
    rmSync(home, { recursive: true, force: true });
  }
});

test('jitter is bounded, a good poll resets it and persistent authorization failures slow down without log spam', async () => {
  const statuses = [...Array(8).fill(503), 200, 503, 200, 429, 401, 403, 200];
  const timings = [], messages = [];
  const control = new AbortController();
  let polls = 0;
  const app = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch() {
      const status = statuses[polls++];
      return Response.json(status === 200 ? { job: null } : { error: 'private diagnostic' }, { status });
    },
  });
  const journal = { interrupted: () => [], pending: () => [], heartbeat() {} };
  try {
    await daemon(journal, { server: app.url.origin, token: 'private-test-token' }, control.signal, {
      log: text => messages.push(text),
      wait(ms) {
        timings.push(ms);
        if (timings.length >= statuses.length) control.abort();
      },
    });
    expect(polls).toBe(statuses.length);
    const ranges = [500, 1000, 2000, 4000, 8000, 16000, 30000, 30000, 0, 500, 0, 30000, 60000, 60000, 0];
    for (const [i, max] of ranges.entries()) {
      if (!max) expect(timings[i]).toBe(1500);
      else {
        expect(timings[i]).toBeGreaterThanOrEqual(max === 60000 ? 45000 : max / 2);
        expect(timings[i]).toBeLessThanOrEqual(max);
      }
    }
    expect(messages.filter(text => text.includes('重新连接'))).toHaveLength(3);
    expect(messages.filter(text => text.includes('未授权'))).toHaveLength(1);
    expect(messages).toHaveLength(7);
    expect(messages.join('')).not.toContain('private');
  } finally {
    await app.stop(true);
  }
});
