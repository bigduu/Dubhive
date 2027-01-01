import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sourceFiles } from '../apps/cli/files.js';

async function fixture(write = true) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'dubhive-files-')));
  const file = join(cwd, 'notes.txt');
  const original = '\uFEFFa b a\n';
  const read = () => readFileSync(file, 'utf8');
  writeFileSync(file, original);
  writeFileSync(join(cwd, 'other.txt'), 'other');
  const checkout = { cwd, verifyClean() { expect(read()).toBe(original); } };
  const { prompt, apply } = await sourceFiles(checkout, ['notes.txt'], write);
  return { read, apply, prompt, original, [Symbol.dispose]() { rmSync(cwd, { recursive: true, force: true }); } };
}

test('registered sources preserve BOM, literal replacement text and ordered edits', async () => {
  using files = await fixture();
  expect(files.prompt).toContain(files.original);
  expect(files.prompt).not.toContain('other.txt');
  const edits = [{ before: 'b', after: '$&' }, { before: '', after: 'done\n' }].map(e => ({ path: 'notes.txt', ...e }));
  const body = JSON.stringify({ edits, summary: '已修改' });
  expect(await files.apply(body)).toBe('已修改');
  expect(files.read()).toBe('\uFEFFa $& a\ndone\n');
});

test('ambiguous, unregistered or invalid edits reject the entire response before writing', async () => {
  using files = await fixture();
  const first = { path: 'notes.txt', before: 'b', after: 'c' };
  for (const bad of [{ ...first, before: 'a' }, { ...first, before: 'missing' },
    { ...first, path: 'other.txt', before: '' }, { ...first, after: null }]) {
    const body = JSON.stringify({ edits: [first, bad], summary: '交付' });
    expect(await files.apply(body)).toStartWith('DUBHIVE_REWORK\n');
    expect(files.read()).toBe(files.original);
  }
  expect(await files.apply('bad JSON')).toStartWith('DUBHIVE_REWORK\n');
});

test('review uses source context without applying proposed edits', async () => {
  using files = await fixture(false);
  const answer = JSON.stringify({ summary: 'pass', edits: [{ path: 'notes.txt', before: '', after: 'more' }] });
  expect(await files.apply(answer)).toBe(answer);
  expect(files.read()).toBe(files.original);
});

for (const [half, before] of [['high', String.fromCharCode(0xD83D)], ['low', String.fromCharCode(0xDE00)]]) {
  test(`matching only the ${half} surrogate of an emoji rejects the entire batch`, async () => {
    using files = await fixture();
    const edits = [
      { path: 'notes.txt', before: 'b', after: '😀' },
      { path: 'notes.txt', before, after: 'c' },
    ];
    const body = JSON.stringify({ edits, summary: '交付' });
    expect(await files.apply(body)).toStartWith('DUBHIVE_REWORK\n');
    expect(files.read()).toBe(files.original);
  });
}

test('matching a complete emoji supports ordered edits and preserves BOM', async () => {
  using files = await fixture();
  const edits = [
    { path: 'notes.txt', before: 'b', after: '😀' },
    { path: 'notes.txt', before: '😀', after: 'c' },
  ];
  const body = JSON.stringify({ edits, summary: '已修改' });
  expect(await files.apply(body)).toBe('已修改');
  expect(files.read()).toBe('\uFEFFa c a\n');
});

test('registered sources remain readable after appending to exactly 128 KiB including BOM', async () => {
  using files = await fixture();
  const after = 'x'.repeat(128 * 1024 - Buffer.byteLength(files.original, 'utf8'));
  const edits = [{ path: 'notes.txt', before: '', after }];
  expect(await files.apply(JSON.stringify({ edits, summary: '已追加' }))).toBe('已追加');
  const content = files.read();
  expect(content).toBe(files.original + after);
  expect(Buffer.byteLength(content, 'utf8')).toBe(128 * 1024);
});

test('registered sources reject all edits exceeding 128 KiB by one UTF-8 byte', async () => {
  using files = await fixture();
  const replaced = files.original.replace('b', '汉');
  const after = 'x'.repeat(128 * 1024 + 1 - Buffer.byteLength(replaced, 'utf8'));
  const edits = [
    { path: 'notes.txt', before: 'b', after: '汉' },
    { path: 'notes.txt', before: '', after },
  ];
  expect(Buffer.byteLength(replaced + after, 'utf8')).toBe(128 * 1024 + 1);
  expect(await files.apply(JSON.stringify({ edits, summary: '交付' }))).toStartWith('DUBHIVE_REWORK\n');
  expect(files.read()).toBe(files.original);
});

test('unchanged registered files count toward the 128 KiB limit', async () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'dubhive-files-')));
  try {
    const first = join(cwd, 'notes.txt');
    const second = join(cwd, 'other.txt');
    const original = '\uFEFF汉\n';
    const other = 'y';
    writeFileSync(first, original);
    writeFileSync(second, other);
    const checkout = { cwd, verifyClean() {} };
    const { apply } = await sourceFiles(checkout, ['notes.txt', 'other.txt'], true);
    const after = 'x'.repeat(128 * 1024 - Buffer.byteLength(original, 'utf8'));
    const edits = [{ path: 'notes.txt', before: '', after }];
    expect(Buffer.byteLength(original + after, 'utf8')).toBe(128 * 1024);
    expect(Buffer.byteLength(original + after + other, 'utf8')).toBe(128 * 1024 + 1);
    expect(await apply(JSON.stringify({ edits, summary: '交付' }))).toStartWith('DUBHIVE_REWORK\n');
    expect(readFileSync(first, 'utf8')).toBe(original);
    expect(readFileSync(second, 'utf8')).toBe(other);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
