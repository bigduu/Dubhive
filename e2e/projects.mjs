import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { chromium } from 'playwright';

function startServer(t) {
  const home = mkdtempSync(join(tmpdir(), 'dubhive-e2e-'));
  const env = { ...process.env, DUBHIVE_HOME: home, DUBHIVE_PORT: '0' };
  delete env.DUBHIVE_ACP_CONFIG;
  delete env.DUBHIVE_BAMBOO_URL;
  const server = spawn('./target/debug/dubhive', { env, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(async () => {
    if (server.pid && server.exitCode == null && server.signalCode == null) {
      const stopped = once(server, 'exit');
      server.kill('SIGTERM');
      const timeout = setTimeout(() => server.kill('SIGKILL'), 6000);
      await stopped;
      clearTimeout(timeout);
    }
    rmSync(home, { recursive: true, force: true });
  });
  return new Promise((resolve, reject) => {
    const lines = createInterface({ input: server.stdout });
    lines.on('line', line => {
      const url = line.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (url) resolve(url[0]);
    });
    server.once('error', reject);
    server.once('exit', code => reject(new Error('Dubhive exited with code ' + code)));
    setTimeout(() => reject(new Error('Dubhive startup timed out')), 10000).unref();
  });
}

test('projects with the Rust server and local demo client', { timeout: 90000 }, async t => {
  const url = await startServer(t);
  const browser = await chromium.launch();
  const errors = [];
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(error.message));
    const click = selector => page.locator(selector).click();
    const fill = (selector, value) => page.locator(selector).fill(value);
    const button = name => page.getByRole('button', { name, exact: true });
    const save = async name => {
      await fill('#editor [name=name]', name);
      await click('#editor [type=submit]');
      await page.locator('#editor').waitFor({ state: 'hidden' });
    };
    const selectBot = async () => {
      await page.selectOption('#detail [name=botId]', { index: 1 });
      await page.locator('[name=knowledgeIds]').check();
    };

    await page.goto(url);
    await click('#first-goal');
    await save('文档项目');
    await click('[data-view=connections]');
    await click('[data-connection=demo]');
    await page.locator('.badge.connected').waitFor();
    await click('[data-view=bots]');
    await click('#panel-action');
    await page.selectOption('#editor [name=connectionId]', 'demo');
    await fill('#editor [name=instructions]', '校对文档');
    await save('校对助手');
    await click('[data-view=knowledge]');
    await click('#panel-action');
    await fill('#editor [name=title]', '排版约定');
    await fill('#editor [name=content]', '段落之间留一行空白');
    await click('#editor [type=submit]');
    await click('[data-knowledge]');
    await fill('#editor [name=content]', '段落之间留一行空白，首行不缩进');
    await click('#editor [type=submit]');
    await fill('#knowledge-search', '首行');
    await page.locator('[data-knowledge]').waitFor();
    await click('[data-view=board]');
    await click('#first-goal');
    await fill('#create [name=title]', '修订指南');
    await click('#create [type=submit]');
    await click('#new-ticket');
    await fill('#create [name=title]', '校对入门文档');
    await fill('#create [name=acceptance]', '符合排版约定');
    await click('#create [type=submit]');
    await click('.card');

    await page.setViewportSize({ width: 375, height: 650 });
    await selectBot();
    await click('#schedule-enabled');
    const due = new Date(Date.now() + 3600000);
    const local = new Date(due.getTime() - due.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    await fill('[name=runAt]', local);
    await button('预约模拟派工').click();
    await button('取消调度').waitFor();
    await page.keyboard.press('Escape');
    await click('[data-view=schedules]');
    await click('.ticket-link');
    assert.match(await page.locator('#reference').innerText(), /D-001/);
    await button('取消调度').click();
    await selectBot();
    await button('模拟派工').click();
    await button('验收通过').waitFor();
    assert.match(await page.locator('#detail article').innerText(), /校对助手/);
    assert.match(await page.locator('#detail article').innerText(), /排版约定/);
    await button('验收通过').click();
    await page.locator('#detail .status.accepted').first().waitFor();
    assert.equal(await page.locator('#detail').evaluate(el => el.scrollTop), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.keyboard.press('Escape');

    const first = await page.locator('#project-select').inputValue();
    await click('#new-project');
    await save('独立项目');
    await page.locator('#first-goal').waitFor();
    const second = await page.locator('#project-select').inputValue();
    assert.notEqual(second, first);
    assert.equal(await page.locator('.card').count(), 0);
    await click('[data-view=knowledge]');
    assert.equal(await page.locator('[data-knowledge]').count(), 0);
    assert.equal(await page.locator('#knowledge-search').inputValue(), '');

    // An earlier project's delayed response must not replace the selected board.
    const slow = '**/api/board?project=' + first;
    const held = Promise.withResolvers();
    await page.route(slow, held.resolve, { times: 1 });
    await page.selectOption('#project-select', first);
    const route = await held.promise;
    await page.selectOption('#project-select', second);
    await page.locator('#first-goal').waitFor();
    const response = page.waitForResponse(slow);
    await route.continue();
    await (await response).finished();
    assert.equal(await page.locator('#project-select').inputValue(), second);
    assert.equal(await page.locator('.card').count(), 0);

    await page.selectOption('#project-select', first);
    await page.locator('.accepted .card').waitFor();
    await page.reload();
    await page.locator('.accepted .card').waitFor();
    await click('[data-view=schedules]');
    await page.locator('.badge.cancelled').waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
