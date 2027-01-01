import { expect, test } from 'bun:test';
import { randomUUID as uid } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openJournal } from '../apps/cli/journal.js';
import { daemon, execute, setup } from '../apps/cli/service.js';

function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Test',
    '-c', 'user.email=test@localhost', ...args], { cwd, encoding:'utf8', stdio:'pipe',
    env:{ PATH:process.env.PATH, GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_GLOBAL:'/dev/null', GIT_ALLOW_PROTOCOL:'file' },
  }).trim();
}

// Local HTTP receiver and scripted ACP peer exercise the real Client, SQLite,
// Git checkouts, QA executable and bare publication remotes without credentials.
test('a running single-repository Client can authorize independent Git projects, resume and publish exact deliveries', async () => {
  const root=realpathSync(mkdtempSync(join(tmpdir(),'dubhive-git-pool-')));
  const home=join(root,'client'), config=join(root,'local.json'), trace=join(root,'trace'), reply=join(root,'reply');
  const save = data => writeFileSync(config,JSON.stringify(data));
  const cli=(...args)=>execFileSync(process.execPath,[join(import.meta.dir,'../apps/cli/index.js'),'repositories',...args],
    {env:{...process.env,DUBHIVE_CLIENT_HOME:home},encoding:'utf8',stdio:'pipe'});
  const sync=rows=>{ save({repositories:rows}); return cli('sync','--config',config); };
  const requests=[], original=uid();
  let publication;
  const server=Bun.serve({hostname:'127.0.0.1',port:0,async fetch(req) {
    const action=new URL(req.url).pathname.split('/').at(-1), body=await req.json();
    requests.push({action,...body});
    if (action==='register') return Response.json({projectId:original,projectName:'直接项目',deviceId:uid(),token:uid()});
    return Response.json(action==='poll'?{job:null,publication}:{ok:true});
  }});
  let journal=openJournal(home);
  const cycle=async()=>{
    const stop=new AbortController();
    await daemon(journal,journal.profile(),stop.signal,{wait:async()=>stop.abort(), log:()=>{}});
    return requests.findLast(r=>r.action==='poll');
  };
  function seed(label) {
    const workspace=join(root,label), bare=workspace+'.git', mirror=workspace+'-mirror.git';
    git(root,'init','--bare','--initial-branch=main',bare);
    git(root,'init','--bare',mirror);
    git(root,'clone',bare,workspace);
    git(workspace,'remote','add','publish-local',mirror);
    writeFileSync(join(workspace,'sum.js'),'export const sum = (a,b) => 0;\n');
    writeFileSync(join(workspace,'sum.test.js'),"import {test,expect} from 'bun:test'; import {sum} from './sum.js'; test('sum',()=>expect(sum(2,3)).toBe(5));");
    git(workspace,'add','sum.js','sum.test.js');
    git(workspace,'commit','-m',label);
    git(workspace,'push','origin','HEAD:main');
    writeFileSync(join(workspace,'sum.js'),'private worktree edit');
    return {projectId:uid(),workspace,git:{repository:'addition',remote:'origin',branch:'main',files:['sum.js'],
      check:{name:'Bun QA',command:process.execPath,args:['test']},
      publish:{repo:'org/'+label,remote:'publish-local',prefix:'ci/',transport:'local'}}};
  }
  try {
    const a=seed('alpha'), b=seed('beta');
    const harness={name:'Local',command:process.execPath,
      args:[join(import.meta.dir,'client-peer.js'),'delivery',trace,reply,'resumable']};
    save({harness,git:a.git,repositories:[b]});
    await setup(journal,{workspace:a.workspace,name:'Client',server:server.url.origin,code:'test',config});
    const registered=requests[0];
    expect(registered.git.repository).toBe('addition');
    expect(registered.repositories).toBeUndefined();
    expect(JSON.stringify(registered)).not.toContain('beta');
    const first=await cycle();
    expect(first).toMatchObject({sharedProjects:true,sameProjectBindings:true,canPublish:true});
    expect(first.gitPool).toHaveLength(1);
    expect(first.gitPool[0].projectId).toBe(b.projectId);
    expect(JSON.stringify(first)).not.toContain(root);
    expect(JSON.stringify(first)).not.toMatch(/sum\.js|publish-local|command|remote|args/);
    // The foreground daemon holds the journal lock throughout these changes.
    expect(sync([a,b])).toContain('授权仓库 2');
    expect(cli()).toContain(b.projectId);
    const [left,right]=(await cycle()).gitPool;
    expect(left.key).not.toBe(right.key);
    expect(right.key).toBe(first.gitPool[0].key);
    expect(()=>sync([a,a])).toThrow();
    expect(()=>sync([{...a,key:uid()}])).toThrow();
    expect(()=>sync([{...a,workspace:'./relative'}])).toThrow();
    expect((await cycle()).gitPool).toEqual([left,right]);
    const bindingId=uid(), runId=uid();
    const task=(repo,mode,sourceId=null,input=repo.git.base)=>{
      const id=uid();
      return {id,generation:1,projectId:repo.projectId,bindingId,repositoryKey:repo.key,
        prompt:'检查代码',skills:[],mcp:[],nativeSessions:true,
        thread:{id,previousId:null,runId,step:0,ticketId:uid(),botId:uid(),botRevision:1},
        git:{repository:repo.git.repository,base:repo.git.base,runId,sourceId,input,mode}};
    };
    const run=async(job,text)=>{
      writeFileSync(reply,text);
      await execute(journal,journal.profile(),job);
      return journal.status().receipt;
    };
    const invalid=task(right,'read');
    for (const patch of [{repositoryKey:left.key},{repositoryKey:uid()},{git:{...invalid.git,base:left.git.base}},
      {git:{...invalid.git,repository:'other'}}]) {
      expect((await run({...invalid,...patch,id:uid()},'禁止')).status).toBe('not_started');
    }
    expect(requests.some(r=>r.action==='start')).toBe(false);
    const taskA=task(left,'write');
    await expect(run(taskA,'禁止')).rejects.toThrow('共享授权');
    const development=task(right,'write');
    const result=await run(development,JSON.stringify({summary:'修复',edits:[{path:'sum.js',before:'=> 0',after:'=> a+b'}]}));
    expect(result).toMatchObject({status:'completed',bindingId});
    const {head,ref}=result.git;
    expect(git(b.workspace+'.git','show',ref+':sum.js')).toContain('=> a+b');
    expect(git(a.workspace+'.git','branch','--list','dubhive/*')).toBe('');
    const testJob=task(right,'test',development.id,head);
    const qa=await run(testJob,'已通过');
    expect(qa.git.check).toMatchObject({name:'Bun QA',exitCode:0});
    expect(qa.git.check.output).toContain('1 pass');
    journal.close();
    journal=openJournal(home);
    const follow={...development,id:uid(),generation:2,thread:{...development.thread,previousId:development.id},
      git:{...development.git,input:head,sourceId:development.id}};
    const repair=await run(follow,JSON.stringify({summary:'已确认',edits:[]}));
    expect(repair).toMatchObject({sessionId:result.sessionId,status:'completed'});
    const fresh=await run({...development,bindingId:uid()},JSON.stringify({summary:'重新授权',edits:[]}));
    // The duplicate remote ref cannot be overwritten under a fresh grant.
    expect(fresh.sessionId).toBeString();
    expect(fresh.sessionId).not.toBe(result.sessionId);
    expect(git(b.workspace+'.git','rev-parse',ref)).toBe(head);
    const text=task(right,'read');
    delete text.repositoryKey;
    delete text.git;
    expect((await run(text,'纯文本')).status).toBe('completed');
    const messages=readFileSync(trace,'utf8').trim().split('\n').map(line=>JSON.parse(line));
    const opened=messages.filter(m=>m.method==='session/new');
    expect(opened.every(m=>m.params.cwd!==a.workspace && m.params.cwd!==b.workspace)).toBe(true);
    expect(new Set(opened.map(m=>m.params.cwd)).size).toBe(opened.length);
    expect(messages.find(m=>m.method==='session/resume').params.cwd).toBe(opened[0].params.cwd);
    expect(opened.at(-1).params.cwd.startsWith(join(home,'workspaces')+'/')).toBe(true);
    const offer={ruleId:uid(),runId,ref,assignmentId:development.id,sha:head,branch:'ci/'+runId,
      projectId:b.projectId,bindingId,repositoryKey:right.key,repository:'addition',repo:b.git.publish.repo};
    for(const patch of [{bindingId:uid()},{projectId:a.projectId},{repositoryKey:left.key},{bindingId:undefined}]) {
      publication={...offer,...patch};
      await cycle();
      expect(requests.at(-1)).toMatchObject({action:'publication',status:'failed'});
    }
    expect(git(b.workspace+'-mirror.git','branch','--list')).toBe('');
    publication=offer;
    await cycle();
    expect(requests.at(-1)).toMatchObject({action:'publication',status:'published',bindingId,repositoryKey:right.key});
    expect(git(b.workspace+'-mirror.git','rev-parse',offer.branch)).toBe(head);
    publication=undefined;
    const changed={...b,git:{...b.git,check:{...b.git.check,args:['test','sum.test.js']}}};
    sync([changed]);
    const revised=(await cycle()).gitPool[0];
    expect(revised.key).not.toBe(right.key);
    expect((await run(task(right,'read'),'禁止')).status).toBe('not_started');
    const retry={...follow,id:uid(),generation:3,repositoryKey:revised.key,thread:{...follow.thread,previousId:follow.id}};
    expect((await run(retry,'禁止')).status).toBe('not_started');
    sync([]);
    expect((await cycle()).gitPool).toEqual([]);
    sync([b]);
    expect((await cycle()).gitPool[0].key).not.toBe(right.key);
    for (const {workspace} of [a,b]) expect(readFileSync(join(workspace,'sum.js'),'utf8')).toBe('private worktree edit');
  } finally {
    journal.close();
    await server.stop(true);
    rmSync(root,{recursive:true,force:true});
  }
},90000);
