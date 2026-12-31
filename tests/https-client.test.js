import { afterEach, test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from '../apps/server/index.js';
import { endpoint, transport } from '../apps/cli/endpoint.js';
import { setup, moveDevice } from '../apps/cli/service.js';
import { openJournal } from '../apps/cli/journal.js';
import { connection } from './http.js';

const cleanup = [];
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose(); });

async function fixture(address = 'https://127.0.0.1:0') {
  const root = mkdtempSync(join(tmpdir(), 'dubhive-https-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const start = (clientUrl = address) => {
    const app = createServer({ port: 0, home: join(root, 'server'), clientUrl, clientBind: '127.0.0.1' });
    cleanup.push(() => app.stop());
    return app;
  };
  const server = start();
  const owner = connection(server);
  await owner.request('setup', { name: 'Admin', password: 'temporary-pass' });
  const project = await owner.request('projects', { name: 'Remote' });
  const invite = await owner.project(project, 'pair', {});
  const pin = invite.connectCommand.split(' --pin ')[1];
  const config = join(root, 'config.json'), workspace = join(root, 'work');
  mkdirSync(workspace);
  writeFileSync(config, JSON.stringify({ harness: {
    name: 'Test ACP', command: process.execPath, args: [join(import.meta.dir, 'client-peer.js')],
  } }));
  const journal = openJournal(join(root, 'client'));
  cleanup.push(() => journal.close());
  const options = { code: invite.code, server: invite.clientUrl, pin, workspace, config };
  return { server, owner, project, journal, invite, options, start };
}

test('pairing issues a scoped HTTPS connect command and no access to web, account, or project endpoints', async () => {
  const { server, journal, invite, options, owner, project } = await fixture('https://localhost:0');
  assert.equal(invite.clientUrl, server.clientUrl);
  assert.match(options.pin, /^[a-f0-9]{64}$/);
  assert.equal(invite.connectCommand, './dubhive connect --server ' + server.clientUrl +
    ' --code=' + invite.code + ' --pin ' + options.pin);
  assert.equal(invite.localConnectCommand, './dubhive connect --server ' + server.url + ' --code=' + invite.code);
  const tls = transport(await endpoint(options.server, options.pin));
  for (const path of ['/', '/api/board', '/api/events', '/api/download/cli']) {
    assert.equal((await fetch(options.server + path, tls)).status, 404);
  }
  for (const path of ['setup', 'login', 'projects', 'projects/' + project.id + '/pair']) {
    assert.equal((await fetch(options.server + '/api/' + path, { ...tls, method: 'POST' })).status, 404);
  }
  await assert.rejects(setup(journal, { ...options, pin: 'f'.repeat(64) }), /指纹/);
  assert.equal((await owner.board(project)).devices.length, 0);
  await setup(journal, options);
  const profile = journal.profile();
  assert.equal(profile.server, invite.clientUrl);
  assert.equal(profile.projectId, project.id);
  assert(!JSON.stringify(profile).includes(invite.code));
  await assert.rejects(setup(journal, options), /配对失败/);
  const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + profile.token };
  const response = await fetch(options.server + '/api/client/poll', { ...transport(profile),
    method: 'POST', headers, body: '{}' });
  assert.equal(response.status, 200);
  const board = await owner.board(project);
  assert(board.devices[0].online);
  for (const value of [invite.code, profile.token, options.pin, 'BEGIN PRIVATE KEY']) {
    assert(!JSON.stringify(board).includes(value));
  }
}, 20000);

test('migrate a registered client to HTTPS, retaining identity and receipt history across a restart', async () => {
  const { server, journal, invite, options, start } = await fixture();
  await setup(journal, { ...options, server: server.url, pin: undefined });
  const before = journal.profile();
  const claim = journal.claim({ id: 'received', generation: 1, projectId: before.projectId, prompt: 'ok' });
  journal.finish({ ...claim, status: 'not_started', notice: 'offline' });
  await assert.rejects(moveDevice(journal, { ...options, pin: 'a'.repeat(64) }), /指纹/);
  assert.deepEqual(journal.profile(), before);
  await moveDevice(journal, options);
  const profile = journal.profile();
  assert.equal(profile.deviceId, before.deviceId);
  assert.equal(profile.token, before.token);
  assert.equal(profile.server, invite.clientUrl);
  assert.equal(journal.pending()[0].claimId, claim.claimId);
  await server.stop();
  cleanup.splice(-2, 1);
  const restored = start(options.server);
  const response = await fetch(restored.clientUrl + '/api/client/identity', { ...transport(profile), method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + profile.token }, body: '{}' });
  assert.deepEqual(await response.json(), { ok: true, deviceId: before.deviceId, projectId: before.projectId });
}, 20000);

test('remote addresses require HTTPS and the server never turns arbitrary input into a shell command', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dubhive-invalid-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  for (const address of ['http://worker.local:123', 'https://a.local/path', 'https://a.local;pwd',
    'https://user@host', 'https://0.0.0.0', 'https://-test', 'https://a.local:65536']) {
    assert.throws(() => createServer({ port: 0, home: root, clientUrl: address }), /HTTPS|主机名/);
  }
  await assert.rejects(endpoint('http://worker.local:123'), /HTTPS/);
  await assert.rejects(endpoint('http://127.0.0.1:123', '0'.repeat(64)), /HTTPS/);
});
