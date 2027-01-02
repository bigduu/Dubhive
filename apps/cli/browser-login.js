import { spawn } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';
import { loginLink } from '../../packages/agent-plugins/login.js';

// Never forward a terminal or its output. Device flows may return one
// approved browser link. Loopback callbacks stay on the Client machine.
export async function runLogin(id,command,args,cwd,env,browser) {
  const device = browser && ['qoder','zcode','kimi'].includes(id);
  if (device) {
    env.NO_COLOR = '1';
    if (id === 'qoder' || id === 'kimi') env.BROWSER = 'www-browser';
  }
  const signal = browser?.signal;
  signal?.throwIfAborted();
  const proc = spawn(command,args,{cwd,env,shell:false,detached:!!browser,
    stdio:browser ? device ? ['ignore','pipe','pipe'] : 'ignore' : 'inherit'});
  const stop = () => {
    if (proc.pid && proc.exitCode == null) {
      try { process.kill(-proc.pid,'SIGKILL'); } catch { proc.kill('SIGKILL'); }
    }
  };
  signal?.addEventListener('abort',stop,{once:true});
  let sent = false;
  if (device) for (const stream of [proc.stdout,proc.stderr]) {
    let buf = '';
    stream.setEncoding('utf8');
    stream.on('data',chunk => {
      if (sent) return;
      buf = stripVTControlCharacters(buf+chunk).slice(-8192);
      for (const [value] of buf.matchAll(/https:\/\/[^\s\x1b]+(?=\s)/g)) {
        const link = loginLink(id,value);
        if (link) {
          sent = true;
          browser.offer(link);
          break;
        }
      }
    });
  }
  try {
    return await new Promise((resolve,reject)=>{
      proc.once('error',reject);
      proc.once('close',resolve);
    });
  } finally { signal?.removeEventListener('abort',stop); }
}
