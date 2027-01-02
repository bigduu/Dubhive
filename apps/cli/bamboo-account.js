import { mkdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { privateDirectory } from '../../packages/acp/session-home.js';
import { advertisedModels } from '../../packages/harness-wire.js';

function fail(code) { throw Object.assign(Error(code),{code}); }

// Bamboo 2027.1.1 rejects piped input and requires --api-key for non-interactive
// mode. Use a private terminal so the key is absent from argv and the environment.
// Bamboo owns its credential format and writes its encrypted local store.
export async function configureBamboo(accountRoot,{provider='openai',baseUrl,model,apiKey},signal,command) {
  signal.throwIfAborted();
  if (!isAbsolute(command) || !['openai','anthropic','gemini'].includes(provider) ||
      !advertisedModels([model]).length) fail('unsupported');
  const args = [command,'init','--provider',provider,'--model',model];
  if (baseUrl) {
    if (typeof baseUrl !== 'string' || !URL.canParse(baseUrl) || /[?#\\\s]/.test(baseUrl)) fail('unsupported');
    const url = new URL(baseUrl);
    const local = ['127.0.0.1','[::1]','localhost'].includes(url.hostname);
    if (url.username || url.password || !(url.protocol==='https:' || (local && url.protocol==='http:')))
      fail('unsupported');
    args.push('--base-url',url.href);
    if (!apiKey && local) apiKey = 'local-no-auth';
  }
  // Reject terminal control characters and lines exceeding the PTY input limit.
  if (typeof apiKey !== 'string' || !/^[!-~]{1,1023}$/.test(apiKey)) fail('login_required');

  const identity = await privateDirectory(accountRoot);
  const dir = join(accountRoot,'.bamboo');
  await mkdir(dir,{mode:0o700}).catch(()=>fail('conflict'));
  const config = await privateDirectory(dir);
  signal.throwIfAborted();
  let prompt = '', sent = false;
  const proc = Bun.spawn({
    cmd:args, cwd:accountRoot, signal, timeout:15000,
    env:{HOME:accountRoot,BAMBOO_DATA_DIR:dir,PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8'},
    terminal:{data(term,chunk) {
      // Ignore the terminal echo and all output after the one expected prompt.
      if (sent || signal.aborted) return;
      prompt = (prompt+Buffer.from(chunk).toString()).slice(-128);
      if (prompt.includes('Enter the '+provider+' API key:')) {
        sent = true;
        term.write(apiKey+'\n');
      }
    }},
  });
  try {
    if (await proc.exited !== 0 || !sent) fail('login_required');
    signal.throwIfAborted();
    if (await privateDirectory(accountRoot) !== identity || await privateDirectory(dir) !== config) fail('conflict');
  } finally { proc.terminal.close(); }
}
