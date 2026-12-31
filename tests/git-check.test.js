import { afterEach, test } from 'bun:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCheck } from '../apps/cli/check.js';

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function workspace() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'dubhive QA-')));
  roots.push(dir);
  return dir;
}

const bun = (...args) => ({ name: 'bun test', command: process.execPath, args });

test('the local Bun test runner returns real red and green exit codes and output', async () => {
  const dir = workspace();
  const file = join(dir, 'export.test.js');
  for (const expected of [5, 4]) {
    writeFileSync(file, "import { test, expect } from 'bun:test';\n" +
      "test('export result', () => expect(2 + 2).toBe(" + expected + "));\n");
    const report = await runCheck(bun('test'), dir);
    assert.equal(report.name, 'bun test');
    assert(Number.isInteger(report.durationMs) && report.durationMs >= 0);
    assert.match(report.output, /export result/);
    assert.equal(report.exitCode, expected === 4 ? 0 : 1);
  }
});

test('fixed arguments are literal and only common environment variables reach a check', async () => {
  const dir = workspace();
  const literal = "literal $HOME '*.js' | not a pipeline";
  writeFileSync(join(dir, 'args.js'), [
    "console.log(process.argv[2], Boolean(process.env.PATH));",
    "console.error('stderr', process.env.DUBHIVE_CHECK_TEST, process.env.OTHER_CHECK_TEST);",
    "process.exitCode = 17;",
  ].join('\n'));
  const keys = ['DUBHIVE_CHECK_TEST', 'OTHER_CHECK_TEST'];
  const saved = keys.map(key => process.env[key]);
  try {
    for (const key of keys) process.env[key] = 'local-only';
    const result = await runCheck(bun('args.js', literal), dir);
    assert.equal(result.exitCode, 17);
    assert(result.output.includes(literal + ' true'));
    assert(result.output.includes('stderr undefined undefined'));
    assert(!result.output.includes('local-only'));
  } finally {
    keys.forEach((key, i) => {
      if (saved[i] === undefined) delete process.env[key];
      else process.env[key] = saved[i];
    });
  }
});

test('large ANSI output keeps a bounded, valid Unicode tail and removes hidden controls', async () => {
  const dir = workspace();
  const tail = '\x1b[31m末尾\x1b[0m\x00\u202e\u200b\x07可见';
  const script = "console.log('discard-me' + '🧪'.repeat(120000) + " + JSON.stringify(tail) + ");";
  const result = await runCheck(bun('-e', script), dir);
  assert.equal(result.exitCode, 0);
  assert(result.output.length <= 8000 && result.output.isWellFormed());
  assert(!result.output.includes('discard-me'));
  assert(result.output.endsWith('末尾可见'));
  assert.doesNotMatch(result.output, /\x1b/);
});

test('invalid commands, failed launches and early cancellation carry a local notice', async () => {
  const dir = workspace();
  for (const command of ['bun', join(dir, 'missing')]) {
    await assert.rejects(runCheck({ ...bun('test'), command }, dir), { notice: /启动/ });
  }
  const action = bun('-e', "require('node:fs').writeFileSync('started', '')");
  await assert.rejects(runCheck(action, dir, AbortSignal.abort()), { notice: /取消/ });
  assert(!existsSync(join(dir, 'started')));
});

test('a timeout reports failure even if the runner handles termination by exiting zero', async () => {
  const dir = workspace();
  const action = bun('-e', "process.on('SIGTERM', () => process.exit(0)); setTimeout(() => {}, 5000);");
  const result = await runCheck(action, dir, undefined, 350);
  assert.equal(result.exitCode, 124);
  assert.match(result.output, /超时/);
});

test.skipIf(process.platform === 'win32')('aborting a running check also stops a stubborn worker in its process group', async () => {
  const dir = workspace();
  writeFileSync(join(dir, 'worker.js'), [
    "import { writeFileSync } from 'node:fs';",
    "process.on('SIGTERM', () => {});",
    "writeFileSync('ready', '');",
    "setTimeout(() => writeFileSync('orphan', ''), 850);",
    "setTimeout(() => process.exit(0), 2000);",
  ].join('\n'));
  const action = bun('-e', "Bun.spawn([process.execPath, 'worker.js'], { stdout: 'ignore', stderr: 'ignore' }); setTimeout(() => {}, 4000);");
  const controller = new AbortController();
  const pending = runCheck(action, dir, controller.signal);
  const deadline = Date.now() + 2500;
  while (!existsSync(join(dir, 'ready')) && Date.now() < deadline) await Bun.sleep(15);
  controller.abort();
  await assert.rejects(pending, { notice: /取消/ });
  assert(existsSync(join(dir, 'ready')));
  await Bun.sleep(900);
  assert(!existsSync(join(dir, 'orphan')));
});
