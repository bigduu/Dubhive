import { execFileSync } from 'node:child_process'

// Only a local operator can publish. Reject changed gates, mismatched evidence,
// URL rewrites and any ref outside the run's dedicated branch namespace.
export function publish(ci,{mirror,repo,branch,sha},run=execFileSync) {
  const proof=/^refs\/heads\/dubhive\/([a-f0-9-]{36})\/[a-f0-9-]{36}$/.exec(ci?.ref)
  if(!proof||ci.repo!==repo||ci.sha!==sha||ci.branch!==branch||
    !/^[\w-]+\/[\w.-]+$/.test(repo)||['.','..'].includes(repo.split('/')[1])||
    !/^[a-f0-9]{40}$/.test(sha)||!/^([\w-]+\/)+[a-f0-9-]{36}$/.test(branch)||
    !branch.endsWith('/'+proof[1])) throw Error('请核对当前 CI 工单、仓库、分支和完整 SHA。')
  const url='https://github.com/'+repo+'.git'
  const git=(...args)=>run('git',['-C',mirror,'-c','core.hooksPath=/dev/null',...args],
    {encoding:'utf8',timeout:60000,stdio:['ignore','pipe','pipe'],
      env:{HOME:process.env.HOME,PATH:process.env.PATH,GIT_TERMINAL_PROMPT:'0',GIT_ALLOW_PROTOCOL:'https'}}).trim()
  if(git('rev-parse','--verify',ci.ref+'^{commit}')!==sha||
    git('remote','get-url','--push','--all','origin')!==url||
    git('ls-remote','--get-url',url)!==url) throw Error('本地交付或 origin 与工单不一致。')
  git('push','--no-follow-tags','--recurse-submodules=no',url,sha+':refs/heads/'+branch)
}
