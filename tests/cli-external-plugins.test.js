import { test, expect } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openJournal } from '../apps/cli/journal.js';
import { configure, inventory, metadata, preflight, scan } from '../apps/cli/local.js';
import { setup, execute } from '../apps/cli/service.js';
import { sessionHome } from '../packages/acp/session-home.js';

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dubhive-sdk-')));
  const workspace = join(root, 'workspace'), command = join(root, 'external');
  mkdirSync(workspace);
  writeFileSync(command, '#!' + process.execPath + '\n' + readFileSync(join(import.meta.dir, 'client-peer.js')), { mode:0o700 });
  const manifest = { apiVersion:1, id:'x-editor', version:'1.2.3', name:'Editor' };
  const harness = { manifest, command, args:['resumable'] };
  const job = { id:'first', projectId:'project', generation:1, prompt:'Task', skills:[], mcp:[],
    harnessId:manifest.id, pluginVersion:manifest.version, pluginRevision:2, nativeSessions:true,
    thread:{id:'first',previousId:null,ticketId:'ticket',botId:'bot',botRevision:1,runId:null,step:null} };
  return { root, workspace, harness, job, [Symbol.dispose]() { rmSync(root,{recursive:true,force:true}); } };
}

test('external plugin registers only public fields, starts one version and refuses changed policies on resume', async () => {
  using f = fixture();
  const calls = [];
  const server = Bun.serve({ hostname:'127.0.0.1', port:0, async fetch(req) {
    const action = new URL(req.url).pathname.split('/').at(-1);
    calls.push({ action, body:await req.json() });
    return Response.json(action === 'register'
      ? { token:'token', deviceId:'device', projectId:'project', projectName:'Project' } : { ok:true });
  } });
  const journal = openJournal(join(f.root,'home'));
  try {
    const config = join(f.root,'client.json');
    writeFileSync(config, JSON.stringify({harness:f.harness}));
    await setup(journal,{server:server.url.toString(),workspace:f.workspace,name:'device',config,code:'pair'});
    const profile = journal.profile();
    expect(calls[0].body).toMatchObject({defaultHarnessId:'x-editor',
      harnesses:[{id:'x-editor',pluginVersion:'1.2.3',name:'Editor',status:'ready'}]});
    expect(JSON.stringify(metadata(profile))).not.toContain(f.root);
    expect((await scan(profile)).harnesses.map(h=>h.id)).toEqual(['x-editor']);
    for (const change of [{pluginVersion:'2.0.0'}, {pluginVersion:undefined}, {pluginRevision:0}, {harnessId:undefined}])
      expect(()=>preflight(profile,{...f.job,...change})).toThrow();
    journal.claim(f.job);
    expect(()=>journal.claim({...f.job,pluginRevision:3})).toThrow(/已变更/);
    await execute(journal,profile,f.job);
    expect(calls.find(c=>c.action==='start').body).toMatchObject({pluginVersion:'1.2.3',pluginRevision:2,harnessId:'x-editor'});
    expect(calls.at(-1).body.status).toBe('completed');
    const next = {...f.job,id:'second',generation:2,thread:{...f.job.thread,previousId:'first'}};
    await execute(journal,profile,{...next,pluginRevision:3});
    expect(calls.at(-1).body.status).toBe('not_started');
    await execute(journal,profile,{...next,id:'third',generation:3});
    expect(calls.at(-1).body.status).toBe('completed');
    expect(calls.at(-1).body.sessionId).toBe(journal.previous('first').sessionId);
    const methods = readFileSync(join(f.workspace,'calls'),'utf8').trim().split('\n').map(line=>JSON.parse(line).method);
    expect(methods.filter(m=>m==='session/new' || m==='session/resume')).toEqual(['session/new','session/resume']);
  } finally { journal.close(); server.stop(true); }
},15000);

test('discovery keeps the pinned launcher, never adopts changed files or account settings', async () => {
  using f = fixture();
  const profile = await configure({workspace:f.workspace,settings:{harness:f.harness}});
  const {env,close} = await sessionHome(profile.harness);
  try {
    expect(env.HOME).not.toBe(process.env.HOME);
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.BAMBOO_DATA_DIR.startsWith(env.HOME)).toBe(true);
  } finally { await close(); }
  profile.externalOnly = false;
  profile.searchPath = '';
  const rescan = () => scan(profile,{home:f.root,path:'',systemDirs:[]});
  expect(inventory(await rescan()).harnesses.at(-1).status).toBe('ready');
  appendFileSync(f.harness.command,'\n');
  expect(inventory(await rescan()).harnesses.at(-1)).toEqual({
    id:'x-editor',pluginVersion:'1.2.3',name:'Editor',status:'unavailable',supportsMcp:false,
  });
  expect(()=>preflight(profile,f.job)).toThrow(/变更/);
});

test('plugin configuration requires a unique identity, explicit consent and an executable outside the workspace', async () => {
  using f = fixture();
  const { workspace, harness } = f;
  const local = join(workspace,'local');
  writeFileSync(local,readFileSync(harness.command),{mode:0o700});
  for (const settings of [
    {plugins:[harness,harness]}, {harness,plugins:[harness]},
    {harness:{...harness,command:'external'}}, {harness:{...harness,command:local}},
    {harness:{...harness,isolation:'codex'}}, {harness:{...harness,env:{}}},
    {harness:{...harness,manifest:{...harness.manifest,id:'codex'}}},
    {harness:{...harness,manifest:{...harness.manifest,id:'x-opencode'}}},
    {harness:{...harness,manifest:{...harness.manifest,name:'Bamboo'}}},
  ]) await expect(configure({workspace,settings})).rejects.toThrow();
});
