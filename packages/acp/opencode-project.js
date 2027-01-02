import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

// OpenCode derives a native project from the Git history. Neither cwd nor an
// ACP resume acknowledgement proves membership. Ask the same isolated CLI.
export async function openCodeProject(command, env, cwd, sessionId) {
  try {
    const { stdout } = await run(command, ['session','list','--format','json','--pure'], {
      env, cwd, timeout:15000, maxBuffer:1024*1024, killSignal:'SIGKILL',
    });
    const rows = JSON.parse(stdout);
    const matches = rows.filter(row => row.id === sessionId);
    if (matches.length === 1 && matches[0].directory === cwd &&
        /^[0-9a-f]{40}$/.test(matches[0].projectId)) return matches[0].projectId;
  } catch { /* Neither stdout nor the error may reveal session data. */ }
  return null;
}
