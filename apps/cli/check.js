import { spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';

const limit = 8000;
const grouped = process.platform !== 'win32';
const failure = notice => Object.assign(new Error(notice), { notice });
const cancelled = () => Object.assign(failure('本机检查已取消。'), { code: 'CHECK_CANCELLED' });
const unavailable = () => failure('无法启动本机检查，请核对程序、参数和工作目录。');
const stopFailed = () => failure('无法确认本机检查已停止，请在设备上核对。');

function environment() {
  const env = { NO_COLOR: '1' };
  for (const key of ['HOME', 'PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TMPDIR', 'TMP', 'TEMP',
    'USERPROFILE', 'SystemRoot', 'WINDIR', 'PATHEXT']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}

// Decode each pipe independently. Keep a bounded window for escape sequences
// split across writes, then trim the visible tail without splitting a surrogate.
function logTail() {
  let raw = '', clipped = false;
  function append(chunk) {
    raw += chunk;
    if (raw.length > limit * 8) {
      clipped = true;
      raw = raw.slice(-limit * 4);
    }
  }
  function finish(suffix) {
    const text = stripVTControlCharacters(raw).replace(/\r\n?/g, '\n').replace(/\t/g, '  ')
      .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '').trim() + suffix;
    if (!clipped && text.length <= limit) return text;
    const prefix = '…（仅保留末尾）\n';
    return prefix + text.slice(prefix.length - limit).replace(/^[\uDC00-\uDFFF]/, '');
  }
  return { append, finish };
}

// A test runner can exit before its workers. On POSIX signal the private group
// even after the leader exits, before waiting for inherited pipes to drain.
async function release(child, closed) {
  if (!child.pid) return;
  function kill(signal) {
    try {
      return grouped ? process.kill(-child.pid, signal) : child.kill(signal);
    } catch (error) {
      if (error.code !== 'ESRCH') throw stopFailed();
    }
  }
  if ((grouped || child.exitCode === null) && kill('SIGTERM')) {
    await delay(250);
    if (grouped || child.exitCode === null) kill('SIGKILL');
  }
  if (!await Promise.race([closed, delay(1500, false, { ref: false })])) throw stopFailed();
}

// Only the local, preflighted check supplies the executable and argv.
export async function runCheck(check, cwd, signal, timeoutMs = 600000) {
  if (signal?.aborted) throw cancelled();
  const { name, command, args = [] } = check;
  if (typeof command !== 'string' || !isAbsolute(command) || typeof cwd !== 'string' || !isAbsolute(cwd) ||
      !Array.isArray(args) || !args.every(arg => typeof arg === 'string') ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647) throw unavailable();
  const started = performance.now();
  let child;
  try {
    child = spawn(command, args, {
      cwd, env: environment(), shell: false, windowsHide: true, detached: grouped, stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    throw unavailable();
  }
  const log = logTail();
  const closed = new Promise(resolve => child.once('close', () => resolve(true)));
  const { promise, resolve } = Promise.withResolvers();
  child.once('exit', (code, killedBy) => resolve({ code, killedBy }));
  child.once('error', () => resolve({ error: unavailable() }));
  for (const stream of [child.stdout, child.stderr]) {
    stream.once('error', () => resolve({ error: failure('无法读取本机检查输出。') }));
    stream.setEncoding('utf8').on('data', log.append);
  }
  const abort = () => resolve({ error: cancelled() });
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => resolve({ timeout: true }), timeoutMs);
  const result = await promise;
  clearTimeout(timer);
  signal?.removeEventListener('abort', abort);
  try {
    await release(child, closed);
  } finally {
    child.stdout.destroy();
    child.stderr.destroy();
  }
  if (signal?.aborted) throw cancelled();
  if (result.error) throw result.error;
  const { code, timeout, killedBy } = result;
  const exitCode = timeout ? 124 : !killedBy && Number.isInteger(code) && code >= 0 && code <= 255 ? code : 1;
  const suffix = timeout ? '\n本机检查超时，已终止。' : killedBy ? '\n本机检查被信号终止。' : '';
  return { name, exitCode, durationMs: Math.round(performance.now() - started), output: log.finish(suffix) };
}
