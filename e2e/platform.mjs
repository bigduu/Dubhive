import { pick } from "./helpers/picker.mjs";
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { chromium } from 'playwright';

const root = resolve(import.meta.dirname, '..');

async function stop(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode) return;
  const closed = once(child, 'close');
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
  try { await closed; } finally { clearTimeout(timer); }
}

test('download and connect the CLI via HTTPS, dispatch into its default workspace and accept delivery', { timeout: 120000 }, async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'dubhive platform-')));
  const cli = join(home, 'dubhive');
  const config = join(home, 'client.json');
  const env = { HOME: home, DUBHIVE_CLIENT_HOME: join(home, 'client'), PATH: '/no/executables' };
  const workspace = join(env.DUBHIVE_CLIENT_HOME, 'workspace');
  let server, daemon, browser;
  t.after(async () => {
    await stop(daemon);
    await stop(server);
    await browser?.close();
    await rm(home, { recursive: true, force: true });
  });

  const command = await realpath(process.execPath);
  const skill = { id: 'style', name: 'Style', version: '4', text: 'Write in short paragraphs.' };
  const mcp = { id: 'docs', name: 'Docs', tools: ['list', 'read'], command, args: ['--version'] };
  await writeFile(config, JSON.stringify({
    harness: { name: 'Test ACP', command, args: [join(root, 'tests/client-peer.js'), 'scripted'] },
    skills: [skill], mcp: [mcp],
  }));
  server = spawn('bun', ['apps/server/index.js'], {
    cwd: root, stdio: ['ignore', 'pipe', 'inherit'],
    env: { HOME: home, PATH: process.env.PATH, DUBHIVE_PORT: '0', DUBHIVE_HOME: join(home, 'server'),
      DUBHIVE_CLIENT_URL: 'https://localhost:0', DUBHIVE_CLIENT_BIND: '127.0.0.1' },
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
  const tab = async name => {
    const target = page.locator('[data-tab="' + name + '"]');
    await target.waitFor({ state: 'attached' });
    if (!await target.isVisible()) await page.locator('#project-more').click();
    await target.click();
  };

  await page.goto(url);
  const password = crypto.randomUUID();
  await page.locator('#login [name=name]').fill('Owner');
  await page.locator('#login [name=password]').fill(password);
  await page.locator('#login [name=confirm]').fill(password);
  await page.locator('#login button[type=submit]').click();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  await page.getByRole('button', { name: '下一个示例' }).click();
  await page.locator('.pi-frame').getByText('把任务交给 Agent').waitFor();
  await page.locator('#first-project').click();
  await input('name').fill('Release');
  await input('overview').fill('Release targets the desktop app.');
  await input('startDate').fill('2026-12-22');
  await input('targetDate').fill('2027-01-06');
  await submit();
  await page.locator('.overview').waitFor();
  await page.locator('#edit-project').click();
  await input('priority').selectOption('high');
  await input('status').selectOption('in_progress');
  await submit();
  await page.locator('.properties .priority.high').waitFor();
  await page.locator('.nav-link[data-view=projects]').click();
  await page.locator('#filter-projects').click();
  await page.locator('.project-filters [name=status]').selectOption('paused');
  await page.getByText('没有匹配的项目').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#topbar .clear-query').click();
  await page.locator('.project-table .project-row').waitFor();
  await page.locator('#display').click();
  await page.locator('button[value=timeline]').click();
  await page.locator('.time-row .time-bar').click();
  await tab('devices');

  await page.locator('#pair-device').click();
  await page.setViewportSize({ width: 360, height: 740 });
  assert.match(await modal.locator('a[href="/api/download/cli"]').innerText(),/下载 DubHive 客户端/)
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    modal.locator('a[href="/api/download/cli"]').click(),
  ]);
  await download.saveAs(cli);
  await chmod(cli, 0o700);
  await submit();
  const connectArgs = async () => (await modal.locator('#connect-command').textContent())
    .replace(/^chmod \+x \.\/dubhive && /, '').split(' ');
  await pick(modal,'执行位置','服务器本机');
  const local = await connectArgs();
  assert.deepEqual(local.slice(0, 4), ['./dubhive', 'connect', '--server', url]);
  assert.ok(local.length === 5 && /^--code=[\w-]+$/.test(local[4]));
  await pick(modal,'执行位置','其他机器 · HTTPS');
  const args = await connectArgs();
  assert.deepEqual(args.slice(0, 3), ['./dubhive', 'connect', '--server']);
  assert.match(args[3], /^https:\/\/localhost:[1-9]\d*$/);
  assert.ok(args.length === 7 && args[4] === local[4] && args[5] === '--pin' && /^[a-f0-9]{64}$/.test(args[6]));
  assert.equal(await modal.locator('#paired-bot').count(), 0);
  assert.ok(await modal.evaluate(el => el.scrollWidth <= el.clientWidth));
  // Verify the exact active command without writing a test code to the system clipboard.
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    writeText: async text => { if (text !== document.querySelector('#connect-command').textContent) throw new Error(); },
  } }));
  await modal.locator('#copy-connect').click();
  await modal.getByText('已复制', { exact: true }).waitFor();
  await page.evaluate(() => { delete navigator.clipboard; });
  // Keep the automated run in the foreground and exercise the optional local ACP settings.
  daemon = spawn(cli, [...args.slice(1), '--foreground', '--name', 'Test runner', '--config', config],
    { env, cwd: home, stdio: ['ignore', 'ignore', 'inherit'] });
  await modal.locator('.connect-name').filter({ hasText: 'Test runner' }).waitFor();
  assert.equal(await modal.locator('.pair-code').count(), 0);
  assert.ok(!await page.locator('body').evaluate((body, arg) => body.textContent.includes(arg), args[4].slice(7)));
  await modal.locator('.connect-state.online').waitFor();
  await page.setViewportSize({ width: 1440, height: 900 });
  await modal.locator('#paired-bot').click();
  assert.ok(await input('deviceId').inputValue());
  assert.doesNotMatch(await modal.locator('.agent-capabilities').innerText(), /^false$/m);
  await input('name').fill('Editor');
  await input('instructions').fill('Check the release notes.');
  await input('skill').check();
  await input('mcp').check();
  await submit();
  const editor = page.locator('.agent-open').filter({ hasText: 'Editor' });
  await editor.waitFor();
  assert.equal(await editor.getByText('Check the release notes.', { exact: true }).count(), 0);
  await editor.click();
  await page.locator('#agent-detail').getByText('Check the release notes.', { exact: true }).waitFor();
  await tab('knowledge');
  for (const [title, content] of [['Archived note', 'Excluded draft'], ['Published', 'Approved background']]) {
    await page.locator('#new-note').click();
    await input('title').fill(title);
    await input('content').fill(content);
    await submit();
    await page.locator(".kb-preview").getByText(title).waitFor();
  }

  await tab('board');
  await page.locator('#new-ticket').click();
  await input('title').fill('Review changes');
  await input('acceptance').fill('Include a verification section.');
  await submit();
  const ticket = page.locator('[data-ticket]').filter({ hasText: 'Review changes' });
  const sheet = page.locator('#ticket-detail');
  await ticket.click();
  await sheet.locator('h1').filter({ hasText: 'Review changes' }).waitFor();
  const ticketLink = page.url();
  assert.ok(new URL(ticketLink).searchParams.get('ticket'));
  await page.reload();
  await sheet.locator('h1').waitFor();
  await sheet.locator('[name=botId]').selectOption({ index: 1 });
  await sheet.locator('[name=overview]').check();
  await sheet.getByRole('checkbox', { name: /Published/ }).check();
  await sheet.locator('#dispatch').click();
  await sheet.locator('[name=note]').waitFor();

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
  for (const item of [skill.text, 'Approved background', 'Release targets the desktop app.', 'Review changes', 'Include a verification section.']) {
    assert.ok(text.includes(item), 'Missing from ACP prompt: ' + item);
  }
  assert.doesNotMatch(text, /Excluded draft/);

  const summary = '第一行\n第二行 ' + sessionId;
  await sheet.getByText(summary, { exact: true }).waitFor();
  await page.locator('#return-ticket').click();
  await ticket.waitFor();
  await page.locator('.nav-link[data-view=inbox]').click();
  await page.locator('.inbox-row').click();
  await sheet.locator('[name=note]').fill('Checked the delivery.');
  await sheet.locator('button[value=accept]').click();
  const decision = sheet.getByText('Checked the delivery.', { exact: true });
  await decision.waitFor();
  await page.reload();
  await sheet.locator('h1').waitFor();
  assert.equal(page.url(), ticketLink);
  await decision.waitFor();
  await sheet.getByText(summary, { exact: true }).waitFor();
  const response = await page.request.get(url + '/api/board');
  assert.ok(response.ok());
  const board = await response.json();
  assert.equal(board.tickets[0].status, 'accepted');
  assert.equal(board.assignments.length, 1);
  const [delivery] = board.assignments;
  assert.equal(delivery.sessionId, undefined);
  assert.equal(delivery.thread.id, delivery.id);
  assert.equal(delivery.thread.previousId, null);
  assert.equal(delivery.sessionMode, 'new');
  assert.equal(typeof delivery.resumable, 'boolean');
  assert.equal(delivery.summary, summary);
  assert.equal(delivery.decision, 'accept');
  assert.equal(delivery.reviewer, 'Owner');
  assert.equal(delivery.overviewRevision, 2);
  assert.equal(board.reviews.length, 0);
  assert.deepEqual(delivery.skills, [{ id: skill.id, version: skill.version }]);
  assert.deepEqual(delivery.mcp, [{ id: mcp.id, tools: mcp.tools }]);
  assert.deepEqual(delivery.knowledge.map(k => [k.title, k.revision]), [['Published', 1]]);
  await page.locator('#return-ticket').click();
  await page.locator('#page[data-view=inbox]').waitFor();
  await page.locator('#projects [data-project]').click();
  await tab('activity');
  await page.locator('.project-activity .activity').filter({ hasText: '验收通过' }).waitFor();
  await page.locator('.nav-link[data-view=projects]').click();
  await page.locator('#add-project').click();
  await input('name').fill('Design');
  await submit();
  await page.locator('.overview h1').filter({ hasText: 'Design' }).waitFor();
  await page.locator('.nav-link[data-view=issues]').click();
  await page.locator('#compose').click();
  assert.ok(await input('description').isVisible());
  assert.equal(await input('projectId').inputValue(), '');
  assert.deepEqual((await input('projectId').locator('option:not([value=""])').allTextContents()).sort(), ['Design', 'Release']);
  await page.keyboard.press('Escape');
  await page.locator('.work-index .index-row').click({ modifiers: ['Shift'] });
  await modal.getByText(summary, { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#theme').click();
  await page.reload();
  await page.locator('.work-index').waitFor();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
  await page.setViewportSize({ width: 874, height: 992 });
  assert.equal(await page.locator('#rail').isVisible(), false);
  assert.equal(await page.locator('#dock').isVisible(), true);
  await page.locator('#hamburger').click();
  await page.getByRole('button', {name:'展开或收起「Release」的工单',exact:true}).click();
  await page.locator('.branches button').click();
  await decision.waitFor();
  await page.locator('#return-ticket').click();
  await page.locator('.work-index').waitFor();
  await page.locator('#hamburger').click();
  await page.locator('#projects').getByRole('button', { name:'Release', exact:true }).click();
  await tab('board');
  const lanes = page.locator("#page .lanes");
  assert.equal(await lanes.locator('.lane').count(), 7);
  assert.equal(await page.locator('#page').evaluate(e => e.scrollWidth <= e.clientWidth), true);
  await page.keyboard.press('Control+k');
  await modal.locator('input[type=search]').fill('D-001');
  await page.keyboard.press('Enter');
  await decision.waitFor();
  await page.locator('#return-ticket').click();
  await page.locator('#filter-issues').click();
  await page.locator('.project-filters [name=status]').selectOption('backlog');
  await page.getByText('没有匹配的工单').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.empty button').click();
  await ticket.waitFor();
  await tab('overview');
  await page.locator('.properties').waitFor();
  await page.locator('#properties-toggle').click();
  assert.equal(await page.locator('main > .properties').count(), 0);
  await page.setViewportSize({ width: 375, height: 812 });
  await tab('overview');
  await page.locator('.overview').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.locator('#properties-toggle').click();
  await modal.locator('#edit-project').click();
  assert.equal(await input('name').inputValue(), 'Release');
  await page.keyboard.press('Escape');
  await page.locator('#hamburger').click();
  await page.locator('.nav-link[data-view=projects]').click();
  await page.locator('#page[data-view=projects] .project-table').waitFor();
  assert.equal(await page.locator('.project-table .project-row').count(), 2);
  assert.equal(await page.locator('#page').evaluate(p => p.scrollWidth <= p.clientWidth), true);
  const bookmarked = url + '/?project=' + board.projectId + '&view=activity';
  await page.context().clearCookies();
  await page.goto(bookmarked);
  await page.locator('#login [name=name]').fill('Owner');
  await page.locator('#login [name=password]').fill(password);
  await page.locator('#login button[type=submit]').click();
  const changes = page.locator('.project-activity .activity').filter({ hasText: 'Review changes' });
  await changes.filter({ hasText: 'Owner' }).filter({ hasText: '创建了工单' }).waitFor();
  await changes.filter({ hasText: 'Editor' }).filter({ hasText: '验收通过' }).waitFor();
  assert.equal(page.url(), bookmarked);
  assert.deepEqual(errors, []);
});
