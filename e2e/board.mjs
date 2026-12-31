import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { createHttpServer } from '../src/http.mjs';
import { createDispatcher } from '../src/dispatch.mjs';
import { openStore } from '../src/store.mjs';
import { openDemoHost } from '../src/demo-host.mjs';

test('review two attempts, reject a stale tab and verify history after a mobile reload', { timeout: 90000 }, async t => {
  const store = openStore(':memory:');
  const host = openDemoHost(':memory:', { delayMs: 250 });
  const dispatcher = createDispatcher(store, host, 50);
  const server = createHttpServer(store, dispatcher);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await dispatcher.stop();
    await new Promise(resolve => server.close(resolve));
    host.close();
    store.close();
  });
  const browser = await chromium.launch();
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.setDefaultTimeout(7500);
    page.on('pageerror', error => errors.push(error.message));
    const button = name => page.getByRole('button', { name, exact: true });
    await page.goto('http://127.0.0.1:' + server.address().port);
    // Lose a committed create response. The same tab can retry after reload.
    await page.route('**/api/goals', async route => {
      const receipt = await route.fetch();
      assert.ok(receipt.ok());
      await route.abort();
    }, { times: 1 });
    await page.locator('#first-goal').click();
    await page.getByLabel('目标名称').fill('优化新手体验');
    await button('创建目标').click();
    await page.getByText(/未收到回执/).waitFor();
    await page.reload();
    await page.locator('#new-goal').click();
    await page.getByLabel('目标名称').fill('优化新手体验');
    await button('创建目标').click();
    await button('新建工单').click();
    assert.equal(store.board().goals.length, 1);
    const title = '更新入门说明 <b>预览</b>';
    await page.getByLabel('工单标题').fill(title);
    await page.getByLabel('验收标准').fill('首次运行可完成示例');
    await button('创建工单').click();
    await page.getByText(title, { exact: true }).click();
    await button('派工').click();
    await button('退回返工').click();
    await page.locator('#detail .error').waitFor({ state: 'visible' });
    const stale = await context.newPage();
    stale.setDefaultTimeout(7500);
    await stale.goto(page.url());
    await stale.locator('.review .card').click();
    const draft = stale.locator('[name=note]');
    await draft.fill('第一轮意见');
    await page.locator('[name=note]').fill('请补充示例输出');
    await button('退回返工').click();
    await button('重新派工').click();
    await button('验收通过').waitFor();
    const staleAccept = stale.getByRole('button', { name: '验收通过', exact: true });
    await staleAccept.click();
    await stale.getByText(/本次验收已锁定/).waitFor();
    assert.equal(await staleAccept.isDisabled(), true);
    assert.equal(await draft.inputValue(), '第一轮意见');
    assert.equal(store.board().tickets[0].status, 'review');
    await button('验收通过').click();
    await page.locator('#detail .status.accepted').first().waitFor();
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 375, height: 812 });
    await page.reload();
    await page.locator('.accepted .card').click();
    assert.equal(await page.locator('#detail article').count(), 2);
    assert.match(await page.locator('#detail').innerText(), /请补充示例输出/);
    assert.equal(await page.locator('#detail').evaluate(el => el.scrollWidth <= el.clientWidth), true);
    await button('关闭工单详情').click();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(errors, []);
    await context.close();
  } finally {
    await browser.close();
  }
});
