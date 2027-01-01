import { test, expect } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openJournal } from '../apps/cli/journal.js';
import { metadata, preflight } from '../apps/cli/local.js';

const cli = join(import.meta.dir, '../apps/cli/index.js');
const body = '---\r\nname: release-check\r\ndescription: local-only\r\n---\r\n正文不得外发 🧭\n';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'dubhive skills-'));
  const home = join(root, 'private'), file = join(root, 'SKILL.md'), out = join(root, 'client.json');
  writeFileSync(file, body);
  async function run(args, code = 0) {
    const child = Bun.spawn([process.execPath, cli, ...args], {
      cwd: root, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore',
      env: { HOME: root, PATH: '/no/executables', DUBHIVE_CLIENT_HOME: home },
    });
    const text = await new Response(child.stdout).text() + await new Response(child.stderr).text();
    expect(await child.exited, text).toBe(code);
    for (const hidden of ['local-only', '正文不得外发', 'private-token', 'fixture-code']) expect(text).not.toContain(hidden);
    return text;
  }
  const skills = (args, code) => run(['skills', ...args], code);
  return { root, home, file, out, run, skills, [Symbol.dispose]: () => rmSync(root, { recursive: true, force: true }) };
}

test('skills preview and import only read selected Markdown and never overwrite an existing file', async () => {
  using f = fixture();
  expect(await f.skills(['list'])).toContain('--skill');
  const preview = await f.skills(['inspect', '--file', './SKILL.md']);
  expect(preview).toContain('release-check');
  const args = ['import', '--file', './SKILL.md', '--out', './client.json'];
  expect(await f.skills(args)).toContain('--config');
  expect(existsSync(f.home)).toBe(false);
  expect(statSync(f.out).mode & 0o077).toBe(0);
  const { skills: [skill] } = JSON.parse(readFileSync(f.out, 'utf8'));
  expect(skill).toMatchObject({ id: 'release-check', name: 'release-check', text: body });
  expect(preview).toContain(skill.version);
  expect(await f.skills(['list', '--config', f.out])).toContain(skill.version);
  writeFileSync(f.file, '本机第二版');
  await f.skills(args, 1);
  expect(JSON.parse(readFileSync(f.out, 'utf8')).skills[0]).toEqual(skill);
  symlinkSync(f.file, join(f.root, 'link.json'));
  await f.skills(['import', '--file', f.file, '--out', 'link.json'], 1);
  expect(readFileSync(f.file, 'utf8')).toBe('本机第二版');
  expect(await f.skills(['inspect', '--file', f.file])).not.toContain(skill.version);
  await f.skills(['import', '--file', f.file, '--out', 'two.json', '--name', '中文名称', '--id', 'check', '--version', 'v2']);
  expect(JSON.parse(readFileSync(join(f.root, 'two.json'), 'utf8')).skills).toEqual([
    { id: 'check', name: '中文名称', version: 'v2', text: '本机第二版' },
  ]);
});

test('skills reject invalid files, conflicting IDs and malformed arguments before registration', async () => {
  using f = fixture();
  const args = ['import', '--file', f.file, '--out', f.out];
  for (const extra of [['--id', 'bad id'], ['--version', ''], ['--file', f.file], ['--name', 'a', '--name', 'b']]) {
    await f.skills([...args, ...extra], 1);
  }
  for (const invalid of [['list', 'extra'], ['inspect'], ['inspect', 'id', '--file', f.file], ['import'], ['get']]) {
    await f.skills(invalid, 1);
  }
  for (const bad of ['', ' \t', 'nul\0', Buffer.from([0xff]), 'x'.repeat(65537), '---\nname: x\n---\n', '---\nname: x\n']) {
    writeFileSync(f.file, bad);
    await f.skills(args, 1);
  }
  expect(existsSync(f.out)).toBe(false);
  await f.run(['connect', '--skill', f.file, '--config', f.out], 1);
  await f.run(['connect', '--skill', f.file, '--skill', f.file], 1);
});

test('import handles multiple files and guards the size of the complete encoded config', async () => {
  using f = fixture();
  const args = ['import', '--out', f.out, '--file', f.file];
  const second = join(f.root, 'second');
  mkdirSync(second);
  writeFileSync(join(second, 'SKILL.md'), '---\nname: 翻译\n---\n本机提示');
  await f.skills([...args, '--file', 'second/SKILL.md']);
  const { skills } = JSON.parse(readFileSync(f.out, 'utf8'));
  expect(skills).toHaveLength(2);
  expect(skills[1].name).toBe('翻译');
  expect(await f.skills(['inspect', skills[1].id, '--config', f.out])).toContain(skills[1].version);
  const oversized = ['import', '--out', 'oversize.json'];
  for (let i = 0; i < 6; i++) {
    mkdirSync(join(f.root, 'file-' + i));
    const file = join(f.root, 'file-' + i, 'SKILL.md');
    writeFileSync(file, i + '字'.repeat(65535));
    oversized.push('--file', file);
  }
  expect(await f.skills(oversized, 1)).toContain('1 MiB');
  expect(existsSync(join(f.root, 'oversize.json'))).toBe(false);
});

test('setup --skill registers metadata only and reads the saved snapshot while the writer is running', async () => {
  using f = fixture();
  const workspace = join(f.root, 'workspace'), bamboo = join(f.root, 'bamboo');
  mkdirSync(workspace);
  writeFileSync(bamboo, '#!' + process.execPath + '\n' + readFileSync(join(import.meta.dir, 'client-peer.js'), 'utf8'), { mode: 0o700 });
  const received = [];
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
    received.push(await req.json());
    return Response.json({ deviceId: 'device', projectId: 'project', token: 'private-token', projectName: '测试' });
  } });
  try {
    await f.run(['setup', '--server', server.url.origin, '--code', 'fixture-code', '--workspace', workspace, '--bamboo', bamboo, '--skill', f.file]);
  } finally { await server.stop(true); }
  writeFileSync(f.file, '新版本');
  const journal = openJournal(f.home);
  try {
    const profile = journal.profile(), [skill] = profile.skills;
    expect(received).toEqual([{ code: 'fixture-code', ...metadata(profile) }]);
    expect(received[0].skills).toEqual([{ id: skill.id, name: skill.name, version: skill.version }]);
    expect(JSON.stringify(received)).not.toContain('local-only');
    expect(await f.skills(['list'])).toContain(skill.id);
    expect(await f.skills(['inspect', skill.id])).toContain(skill.version);
    await f.skills(['inspect', 'missing'], 1);
    const job = { prompt: '工单', skills: received[0].skills, mcp: [] };
    expect(preflight(profile, job).prompt).toContain(body);
    expect(preflight(profile, { ...job, skills: [] }).prompt).toBe('工单');
  } finally { journal.close(); }
});
