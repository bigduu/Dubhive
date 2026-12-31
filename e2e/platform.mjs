import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { chromium } from 'playwright';

const root = resolve(import.meta.dirname, '..');

async function stop(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode) return;
  const closed = once(child, 'close');
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
  try { await closed; } finally { clearTimeout(timer); }
}

test('download the CLI, dispatch through the registered device and accept its delivery', { timeout: 120000 }, async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'dubhive platform-')));
  const workspace = join(home, 'project');
  const cli = join(home, 'dubhive');
  const config = join(home, 'client.json');
  const env = { HOME: home, DUBHIVE_CLIENT_HOME: join(home, 'client'), PATH: '/no/executables' };
  let server, daemon, browser;
  t.after(async () => {
    await stop(daemon);
    await stop(server);
    await browser?.close();
    await rm(home, { recursive: true, force: true });
  });

  await mkdir(workspace);
  const command = await realpath(process.execPath);
  const skill = { id: 'style', name: 'Style', version: '4', text: 'Write in short paragraphs.' };
  const mcp = { id: 'docs', name: 'Docs', tools: ['list', 'read'], command, args: ['--version'] };
  await writeFile(config, JSON.stringify({
    harness: { name: 'Test ACP', command, args: [join(root, 'tests/client-peer.js'), 'scripted'] },
    skills: [skill], mcp: [mcp],
  }));
  server = spawn('bun', ['apps/server/index.js'], {
    cwd: root, stdio: ['ignore', 'pipe', 'inherit'],
    env: { HOME: home, PATH: process.env.PATH, DUBHIVE_PORT: '0', DUBHIVE_HOME: join(home, 'server') },
  });
  const output = createInterface({ input: server.stdout });
  const [line] = await once(output, 'line', { signal: AbortSignal.timeout(15000) });
  const [url] = line.match(/http:\/\/127\.0\.0\.1:\d+/);
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const modal = page.locator('#modal');
  const input = name => modal.locator('[name="' + name + '"]');
  const submit = () => modal.locator('button[type="submit"]').click();
  const tab = name => page.locator('[data-tab="' + name + '"]').click();

  await page.goto(url);
  const password = crypto.randomUUID();
  await page.locator('#login [name=name]').fill('Owner');
  await page.locator('#login [name=password]').fill(password);
  await page.locator('#login [name=confirm]').fill(password);
  await page.locator('#login button[type=submit]').click();
  await page.locator('#first-project').click();
  await input('name').fill('Release');
  await submit();
  await tab('devices');

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('a[href="/api/download/cli"]').click(),
  ]);
  await download.saveAs(cli);
  await chmod(cli, 0o700);
  await page.locator('#pair-device').click();
  await submit();
  const code = await modal.locator('.pair-code code').innerText();
  await modal.locator('[aria-label="关闭"]').click();
  await promisify(execFile)(cli, ['setup', '--server', url, '--code=' + code, '--name', 'Test runner',
    '--workspace', workspace, '--config', config], { env, cwd: home, timeout: 20000 });
  daemon = spawn(cli, ['daemon', 'start'], { env, cwd: home, stdio: ['ignore', 'ignore', 'inherit'] });
  await page.getByText('Test runner', { exact: true }).waitFor();

  await tab('bots');
  await page.locator('#new-bot').click();
  await input('name').fill('Editor');
  await input('instructions').fill('Check the release notes.');
  await input('deviceId').selectOption({ index: 1 });
  await input('skill').check();
  await input('mcp').check();
  await submit();
  await page.getByText('Check the release notes.', { exact: true }).waitFor();
  await tab('knowledge');
  for (const [title, content] of [['Archived note', 'Excluded draft'], ['Published', 'Approved background']]) {
    await page.locator('#new-note').click();
    await input('title').fill(title);
    await input('content').fill(content);
    await submit();
    await page.getByText(title).waitFor();
  }

  await tab('board');
  await page.locator('#new-ticket').click();
  await input('title').fill('Review changes');
  await input('acceptance').fill('Include a verification section.');
  await submit();
  const ticket = page.locator('[data-ticket]').filter({ hasText: 'Review changes' });
  await ticket.click();
  await input('botId').selectOption({ index: 1 });
  await modal.getByRole('checkbox', { name: /Published/ }).check();
  await modal.locator('#dispatch').click();
  await input('note').waitFor();

  const calls = (await readFile(join(workspace, 'calls'), 'utf8')).trim().split('\n').map(row => JSON.parse(row));
  const sessions = calls.filter(call => call.method === 'session/new');
  const prompts = calls.filter(call => call.method === 'session/prompt');
  assert.equal(sessions.length, 1);
  assert.deepEqual(sessions[0].params, {
    cwd: workspace, mcpServers: [{ name: mcp.id, command, args: mcp.args, env: [] }],
  });
  assert.equal(prompts.length, 1);
  const { sessionId, prompt } = prompts[0].params;
  assert.equal(sessionId, sessions[0].sessionId);
  const text = prompt[0].text;
  for (const item of [skill.text, 'Approved background', 'Review changes', 'Include a verification section.']) {
    assert.ok(text.includes(item), 'Missing from ACP prompt: ' + item);
  }
  assert.doesNotMatch(text, /Excluded draft/);

  const summary = '第一行\n第二行 ' + sessionId;
  await modal.getByText(summary, { exact: true }).waitFor();
  await input('note').fill('Checked the delivery.');
  await modal.locator('button[value=accept]').click();
  const decision = modal.getByText('Checked the delivery.', { exact: true });
  await decision.waitFor();
  await page.reload();
  await page.locator('#projects [data-project]').click();
  await tab('board');
  await ticket.click();
  await decision.waitFor();
  await modal.getByText(summary, { exact: true }).waitFor();
  const response = await page.request.get(url + '/api/board');
  assert.ok(response.ok());
  const board = await response.json();
  assert.equal(board.tickets[0].status, 'accepted');
  assert.equal(board.assignments.length, 1);
  const [delivery] = board.assignments;
  assert.equal(delivery.sessionId, sessionId);
  assert.equal(delivery.summary, summary);
  assert.equal(delivery.decision, 'accept');
  assert.equal(delivery.reviewer, 'Owner');
  assert.deepEqual(delivery.skills, [{ id: skill.id, version: skill.version }]);
  assert.deepEqual(delivery.mcp, [{ id: mcp.id, tools: mcp.tools }]);
  assert.deepEqual(delivery.knowledge.map(k => [k.title, k.revision]), [['Published', 1]]);
  assert.deepEqual(errors, []);
});
