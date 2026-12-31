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
