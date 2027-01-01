import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { openJournal } from './journal.js';
import { check, configFile, resourceId, skillEntries } from './local.js';

export const skillsUsage = [
  'dubhive skills list [--config /absolute/client.json]  查看本机登记或配置内的 Skill',
  'dubhive skills inspect ID [--config /absolute/client.json]  核对登记信息和内容摘要',
  'dubhive skills inspect --file ./SKILL.md  预览将登记的公开信息',
  'dubhive skills import --file ./SKILL.md [--file ...] --out ./client.json',
  '  单文件可选 --id ID --name 名称 --version 版本。只新建本机配置，不执行或上传文件。',
].join('\n');
const firstUse = '首次接入可在配对页的 connect 命令后追加 --skill ./SKILL.md，或使用 --config 和配置文件的绝对路径。';
const digest = text => createHash('sha256').update(text).digest('hex');

function declaredName(text) {
  if (!/^---[ \t]*\r?\n/.test(text)) return;
  const header = /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*\r?$/m.exec(text);
  check(header && text.slice(header[0].length).trim(), '请闭合 SKILL.md 的 YAML 文件头并填写正文。');
  let data;
  try { data = Bun.YAML.parse(header[1]); } catch { check(false, 'SKILL.md 的 YAML 文件头格式无效。'); }
  check(data && typeof data === 'object' && !Array.isArray(data), '请在 SKILL.md 文件头使用 YAML 键值对。');
  return data.name;
}

// Never derive public metadata from the path or an instruction in the body.
export function readSkill(file, overrides = {}) {
  check(file && basename(file) === 'SKILL.md', '请用 --file 或 --skill 指定本机 SKILL.md 文件。');
  let text;
  try {
    const stat = statSync(file);
    if (stat.isFile() && stat.size <= 3 * 65536 + 3) {
      text = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file));
    }
  } catch {}
  check(text?.trim() && text.length <= 65536 && !text.includes('\0'),
    '请提供可读的 UTF-8 SKILL.md 正文，不能为空或含 NUL，最长 65536 个 UTF-16 码元。');
  const declared = declaredName(text);
  const name = overrides.name ?? declared;
  const fingerprint = digest(text).slice(0, 16);
  const id = overrides.id ?? (resourceId(name) ? name : 'skill-' + fingerprint);
  return skillEntries([{ id, name: name ?? id, version: overrides.version ?? 'sha256-' + fingerprint, text }])[0];
}

function options(action, args) {
  const keys = action === 'import' ? ['file', 'out', 'id', 'name', 'version']
    : action === 'inspect' ? ['file', 'config'] : ['config'];
  const schema = Object.fromEntries(keys.map(key => [key, { type: 'string', multiple: true }]));
  let parsed;
  try { parsed = parseArgs({ args, options: schema, allowPositionals: action === 'inspect' }); }
  catch { check(false, skillsUsage); }
  const options = {};
  for (const [key, values] of Object.entries(parsed.values)) {
    check(values.every(value => value.trim()), skillsUsage);
    if (key === 'file' && action === 'import') options.files = values;
    else {
      check(values.length === 1, '参数 --' + key + ' 不可重复。');
      options[key] = values[0];
    }
  }
  if (action === 'inspect') {
    check(options.file ? !options.config && !parsed.positionals.length :
      parsed.positionals.length === 1 && resourceId(parsed.positionals[0]), skillsUsage);
    options.id = parsed.positionals[0];
  }
  return options;
}

function registered(home) {
  if (!existsSync(join(home, 'client.sqlite'))) return null;
  const journal = openJournal(home, true);
  try {
    const profile = journal.profile();
    return profile ? skillEntries(profile.skills) : null;
  }
  finally { journal.close(); }
}

function generate({ files, out, ...overrides }) {
  check(files?.length && files.length <= 64 && out, skillsUsage);
  check(files.length === 1 || !Object.keys(overrides).length, '多文件导入时请使用各文件的名称和自动版本。');
  const skills = skillEntries(files.map(path => readSkill(path, overrides)));
  const json = JSON.stringify({ skills }, null, 2) + '\n';
  check(Buffer.byteLength(json) <= 1048576, '生成的 JSON 超过 1 MiB，请减少文件数量。');
  try { writeFileSync(out, json, { flag: 'wx', mode: 0o600 }); }
  catch (error) {
    check(error.code !== 'EEXIST', '输出文件已存在，请更换 --out 路径。原文件未改动。');
    check(false, '新建配置失败，请检查输出目录和写入权限。');
  }
  console.log('已生成含', skills.length, '项 Skill 的本机配置，包含正文，请妥善保管。尚未登记。');
  console.log('首次接入时在 connect 命令后追加 --config 和生成文件的绝对路径。');
}

export function skills(home, [action, ...args]) {
  if (!action || ['--help', '-h', 'help'].includes(action) && !args.length) return console.log(skillsUsage, '\n' + firstUse);
  check(['list', 'inspect', 'import'].includes(action), skillsUsage);
  const input = options(action, args);
  if (action === 'import') return generate(input);
  const rows = input.file ? [readSkill(input.file)] : input.config ? skillEntries(configFile(input.config).skills) : registered(home);
  const source = input.file ? '本机文件预览' : input.config ? '本机配置预览' : '本机登记快照';
  if (action === 'list') {
    if (!rows) return console.log('此数据目录尚未注册设备。' + firstUse);
    console.log(source, '·', rows.length, '项 Skill');
    if (!rows.length) return console.log('登记新设备时可使用 --skill ./SKILL.md。已登记设备不会自动更新。');
    console.log('ID\t名称\t版本');
    for (const { id, name, version } of rows) console.log([id, name, version].join('\t'));
    return;
  }
  check(rows, '此数据目录尚未注册设备。' + firstUse);
  const skill = rows.find(row => input.file || row.id === input.id);
  check(skill, '找不到此 Skill。请用 dubhive skills list 核对完整 ID。');
  console.log(source, '·', skill.name);
  console.log('ID', skill.id, '\n版本', skill.version);
  console.log('本机正文', Buffer.byteLength(skill.text), '字节，SHA-256', digest(skill.text));
  console.log('注册仅上报 ID、名称和版本。智能体选用后，首次派工时正文会发送给执行端。');
}
