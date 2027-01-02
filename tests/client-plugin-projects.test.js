import { test, expect, afterEach } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WORKSPACE_ID, WORKSPACE_SCOPE } from '../packages/resource-wire.js';
import { openJournal } from '../apps/cli/journal.js';
import { configure, inventory, preflight } from '../apps/cli/local.js';
import { nativeProjects } from '../apps/cli/native-projects.js';
import { daemon, execute } from '../apps/cli/service.js';
import { threadBinding } from '../apps/cli/sessions.js';

const cleanup = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'dubhive-plugins-'));
  const workspace = join(home, 'repo');
  mkdirSync(workspace);
  const journal = openJournal(home);
  cleanup.push(() => rmSync(home, { recursive:true, force:true }), () => journal.close());
  const project = crypto.randomUUID();
  const grant = { project, plugin:'custom', native:'private-project-42', name:'本地工作区' };
  const job = { id:crypto.randomUUID(), projectId:project, generation:1, prompt:'检查', skills:[], mcp:[], harnessId:'custom' };
  return { home, workspace, journal, grant, job };
}

test('native-projects CLI updates the running client without publishing private IDs or permitting cross-project reuse', () => {
  const {home, journal, grant} = fixture();
  const capabilities = { resume:false, model:true, nativeProject:'optional' };
  journal.register({ deviceId:crypto.randomUUID(), harnesses:[
    { id:'custom', status:'ready', capabilities }, { id:'bamboo', status:'missing', capabilities },
    { id:'codex', status:'ready' },
  ] });
  const cli = (...args) => {
    const result = Bun.spawnSync([process.execPath, join(import.meta.dir,'../apps/cli/index.js'), 'native-projects', ...args],
      { env:{ ...process.env, DUBHIVE_CLIENT_HOME:home } });
    expect(result.exitCode).toBe(0);
    const output = result.stdout.toString();
    expect(output).not.toContain(grant.native);
    return output;
  };
  cli('add','--project',grant.project,'--plugin',grant.plugin,'--native',grant.native,'--name',grant.name);
  const [{key}] = journal.nativeProjects();
  expect(cli('list')).toContain(key);
  expect(journal.nativeProjects()).toEqual([{projectId:grant.project,harnessId:grant.plugin,key,name:grant.name}]);
  const add = data => nativeProjects(home,'add',{ ...grant, ...data });
  for (const project of [WORKSPACE_ID,WORKSPACE_SCOPE,'workspace']) {
    expect(() => add({ project, native:'other' })).toThrow(/项目 UUID/);
  }
  for (const plugin of ['bamboo','codex','missing']) expect(() => add({plugin})).toThrow(/插件/);
  expect(() => add({project:crypto.randomUUID()})).toThrow(/同一原生项目/);
  expect(() => add({native:'bad id'})).toThrow(/项目 ID/);
  cli('remove','--key',key);
  expect(journal.nativeProjects()).toEqual([]);
  expect(add({})[0].key).not.toBe(key);
});

test('private project selection is negotiated, rechecked at start and pinned to the durable turn', async () => {
  const {home, workspace, journal, grant, job} = fixture();
  const trace = join(home,'calls'), peer = join(home,'peer.js');
  writeFileSync(peer,`
    import { appendFileSync } from 'node:fs';
    import { createInterface } from 'node:readline';
    const send = data => console.log(JSON.stringify({ jsonrpc:'2.0', ...data }));
    for await (const line of createInterface({input:process.stdin})) {
      const {id, method, params} = JSON.parse(line);
      appendFileSync(process.argv[2],line+'\\n');
      if (method==='initialize') send({id,result:{protocolVersion:1,agentInfo:{name:'custom'},
        agentCapabilities:{_meta:{dubhive:{nativeProject:'required'}}}}});
      if (method==='session/new') send({id,result:{sessionId:'one',_meta:params._meta}});
      if (method==='session/prompt') {
        send({method:'session/update',params:{sessionId:'one',update:{sessionUpdate:'agent_message_chunk',
          content:{type:'text',text:'ok'}}}});
        send({id,result:{stopReason:'end_turn'}});
      }
    }
  `);
  const stop = new AbortController(), calls = [];
  let removeOnStart = false;
  const server = Bun.serve({hostname:'127.0.0.1',port:0,async fetch(request) {
    const path = new URL(request.url).pathname.split('/').at(-1);
    const body = await request.json();
    calls.push({path,body});
    if (path === 'poll') return Response.json({job});
    if (path === 'start' && removeOnStart) nativeProjects(home,'remove',{key:body.nativeProjectKey});
    if (path === 'report' && body.status !== 'running') setTimeout(() => stop.abort(), 10);
    return Response.json({ok:true});
  }});
  cleanup.push(() => server.stop(true));
  const local = await configure({workspace,settings:{harness:{id:'custom',name:'Custom',command:process.execPath,args:[peer,trace]}}});
  const profile = { ...local, deviceId:crypto.randomUUID(), projectId:job.projectId, server:server.url.origin };
  journal.register(profile);
  expect(inventory(profile).harnesses[0].capabilities.nativeProject).toBe('required');
  for (const capabilities of [{resume:true,model:true,nativeProject:'none'}, {resume:false,model:false,nativeProject:'none'}]) {
    const single = { ...profile, harness:{ ...profile.harness, capabilities } };
    expect(inventory(single).harnesses[0].capabilities).toEqual(capabilities);
    expect(preflight(single,job).harness.id).toBe('custom');
    if (!capabilities.model) expect(() => preflight(single,{...job,modelId:'model'})).toThrow(/模型/);
  }
  expect(() => preflight(profile,job,journal)).toThrow(/绑定原生项目/);
  const [{key}] = nativeProjects(home,'add',grant);
  job.nativeProjectKey = key;
  job.thread = {id:job.id,previousId:null,ticketId:'t',botId:'b',botRevision:1,runId:null,step:null};
  for (const foreign of [crypto.randomUUID(),WORKSPACE_SCOPE,WORKSPACE_ID]) {
    expect(() => preflight({...profile,projectId:foreign},{...job,projectId:foreign},journal)).toThrow(/原生项目/);
  }
  expect(() => preflight(profile,{...job,harnessId:'bamboo'},journal)).toThrow();
  expect(() => preflight(profile,{...job,nativeProjectId:'forged'},journal)).toThrow();
  const pending = {...job,id:'pending'};
  journal.claim(pending);
  expect(() => journal.claim({...pending,nativeProjectKey:crypto.randomUUID()})).toThrow(/已变更/);
  await daemon(journal,profile,AbortSignal.any([stop.signal,AbortSignal.timeout(6000)]));
  expect(calls.find(r => r.path==='poll').body.nativeProjects).toEqual(journal.nativeProjects());
  expect(calls.find(r => r.path==='start').body.nativeProjectKey).toBe(key);
  expect(calls.at(-1).body.status).toBe('completed');
  expect(JSON.stringify(calls)).not.toContain(grant.native);
  const sessions = () => readFileSync(trace,'utf8').trim().split('\n').map(JSON.parse).filter(r => r.method==='session/new');
  expect(sessions()[0].params._meta.dubhive.projectId).toBe(grant.native);
  expect(profile.harness.nativeProjectId).toBeUndefined();

  nativeProjects(home,'remove',{key});
  expect(() => preflight(profile,job,journal)).toThrow(/原生项目/);
  const [{key:replacement}] = nativeProjects(home,'add',grant);
  const next = {...job,id:'second',generation:2,nativeProjectKey:replacement,
    thread:{...job.thread,previousId:job.id},nativeSessions:true};
  expect(() => threadBinding(journal,profile,next,preflight(profile,next,journal))).toThrow(/核对原会话/);
  removeOnStart = true;
  await execute(journal,profile,{...next,thread:undefined,nativeSessions:false});
  expect(calls.at(-1).body.status).toBe('not_started');
  expect(sessions()).toHaveLength(1);
}, 12000);
