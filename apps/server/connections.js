import { check, current, field, id, secret, now, digest, requireRole } from './data.js'

// Separate credentials for event ingress, creating unassigned tickets and querying the project.
// An integration cannot choose a dispatcher, agent, instruction or authorization scope.
export function createConnections(db, store, access, work, layout, rules, automations, repos) {
  db.exec(`CREATE TABLE IF NOT EXISTS project_connections (
    id TEXT PRIMARY KEY, project TEXT NOT NULL, fingerprint TEXT, body TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS project_connection_list ON project_connections(project);
  CREATE TABLE IF NOT EXISTS github_receipts(
    connection TEXT NOT NULL, event TEXT NOT NULL, fingerprint TEXT NOT NULL, result TEXT NOT NULL,
    PRIMARY KEY(connection,event)
  ) STRICT`)
  const all = db.query('SELECT body FROM project_connections WHERE project=? ORDER BY rowid DESC')
  const get = db.query('SELECT body FROM project_connections WHERE project=? AND id=?')
  const authenticate = db.query('SELECT project,body FROM project_connections WHERE id=? AND fingerprint=?')
  const save = db.query(`INSERT INTO project_connections VALUES(?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET fingerprint=excluded.fingerprint,body=excluded.body`)
  const history = db.query('SELECT * FROM github_receipts WHERE connection=? AND event=?')
  const record = db.query('INSERT INTO github_receipts VALUES(?,?,?,?)')
  const list = p => all.all(p).map(r=>JSON.parse(r.body))
  function snapshot({ projectId:p, permissions }) {
    return { connections:p ? list(p).filter(c=>!c.disabled && (permissions.includes('manage') ||
      c.kind === 'github' && permissions.includes('dispatch'))) : [],
      pulls:p ? store.all(p,'pull') : [] }
  }
  function command({ projectId:p,user,permissions },input) {
    requireRole(permissions,'manage')
    let token
    const result = store.once(p,user.id,'connections',input,()=>{
      let c
      if (input.action === 'create') {
        check(['github','read','intake'].includes(input.kind),'请选择连接类型。')
        const active=list(p).filter(item=>!item.disabled)
        check(active.length<40,'项目连接已达上限。',409)
        c={ id:id(), kind:input.kind, name:field(input.name,'连接名称',80), actor:user.id, actorName:user.name,
          revision:1, createdAt:now() }
        if(c.kind==='github'){
          const repo=field(input.repo,'GitHub 仓库',160)
          const workflow=field(input.workflow,'工作流路径',180)
          const alias=field(input.alias,'本地仓库标识',100)
          const prefix=field(input.prefix,'分支前缀',80)
          check(/^[\w-]+\/[\w.-]+$/.test(repo) && !['.','..'].includes(repo.split('/')[1]),'请填写 owner/repo。')
          check(/^\.github\/workflows\/[\w.-]+\.ya?ml$/.test(workflow),'请填写 .github/workflows 下的工作流文件。')
          check(/^[a-zA-Z0-9][\w.-]*$/.test(alias),'请填写本机登记的仓库标识。')
          check(/^(?:[\w-]+\/)+$/.test(prefix),'请填写以 / 结尾的分支前缀。')
          check(!active.some(item=>item.alias===alias),'此仓库标识已有连接。',409)
          Object.assign(c,{repo,workflow,alias,prefix})
        }
      } else {
        const row=get.get(p,field(input.id,'连接编号'))
        check(row,'找不到该项目连接。',404)
        c=JSON.parse(row.body)
        current(c.revision,input.revision)
        check(!c.disabled && ['revoke','rotate'].includes(input.action),'连接已停用或操作不支持。',409)
        c.revision++
        if(input.action==='revoke'){
          disable(p,c)
        } else Object.assign(c,{actor:user.id,actorName:user.name})
      }
      if(!c.disabled) token=secret()
      save.run(c.id,p,token?digest(token):null,JSON.stringify(c))
      return {id:c.id}
    })
    return token?{...result,token}:result
  }
  function disable(p,c) {
    c.disabled=true
    for(const r of rules.waiting(p).filter(r=>r.connectionId===c.id)){
      r.status='attention'
      r.reason='项目连接已停用，请重新设置 CI。'
      rules.save(p,r)
    }
  }
  function recheck(){
    for(const row of db.query('SELECT project,body FROM project_connections WHERE fingerprint IS NOT NULL').all()){
      const c=JSON.parse(row.body)
      if(access.allowed(c.actor,row.project,'manage')) continue
      disable(row.project,c)
      c.revision++
      save.run(c.id,row.project,null,JSON.stringify(c))
    }
  }
  function bind(p,r,connectionId,publishRevision) {
    const c=list(p).find(item=>item.id===connectionId && item.kind==='github' && !item.disabled)
    const a=store.get(p,'assignment',r.assignmentId)
    check(c && a.git?.repository===c.alias && a.git.mode==='write' && a.git.head===r.sha,
      '交付仓库与项目连接不匹配。',409)
    check(access.allowed(c.actor,p,'manage'),'连接创建者已失去管理权限。',409)
    if(publishRevision!==undefined) repos.enable(p,r,c,a,publishRevision)
    Object.assign(r,{connectionId:c.id, branch:c.prefix+a.git.runId, repository:c.repo})
  }
  function github(p,c,b) {
    current(c.repo,b.repo)
    check(typeof b.eventId==='string' && /^[\w.:-]{1,140}$/.test(b.eventId),'缺少事件编号。')
    const previous=history.get(c.id,b.eventId)
    const hash=digest(JSON.stringify(b))
    if(previous){
      current(previous.fingerprint,hash)
      return {...JSON.parse(previous.result),duplicate:true}
    }
    const pull=b.type==='pull_request'
    if(!pull) current(c.workflow,b.workflow)
    const rule=rules.list(p).find(r=>r.connectionId===c.id && r.branch===b.branch &&
      (r.status==='waiting' || (pull && r.status==='fired')))
    check(rule,'没有匹配此分支的 CI 工单。',409)
    let result
    if(pull){
      current(rule.sha,b.sha)
      check(Number.isSafeInteger(b.number) && b.number>0 && ['open','closed','merged'].includes(b.state),'无效的 PR。')
      const key=c.id+'/'+b.number
      const before=store.all(p,'pull').find(row=>row.id===key)
      if(before) current(before.ticketId,rule.ticketId)
      check(Number.isSafeInteger(b.updated) && b.updated>0,'缺少更新时间。')
      if(!before || (b.updated>=before.updated && before.state!=='merged')){
        store.put(p,'pull',{id:key, ticketId:rule.ticketId,sha:b.sha,number:b.number,state:b.state,
          updated:b.updated,url:'https://github.com/'+c.repo+'/pull/'+b.number})
      }
      result={status:'linked'}
    } else {
      const run=/^github:([1-9]\d{0,19}):[1-9]\d*$/.exec(b.eventId)
      check(run,'无效的 Actions 编号。')
      result=automations.signal(p,rule,{ eventId:b.eventId,sha:b.sha,status:b.status,
        runUrl:'https://github.com/'+c.repo+'/actions/runs/'+run[1] })
    }
    record.run(c.id,b.eventId,hash,JSON.stringify(result))
    return result
  }
  const receive=db.transaction((key,auth,b)=>{
    const token=/^Bearer ([\w-]{43})$/.exec(auth)?.[1]
    const row=token && authenticate.get(key,digest(token))
    check(row,'连接未授权。',401)
    const p=row.project,c=JSON.parse(row.body)
    check(access.allowed(c.actor,p,'manage'),'连接已失效。',403)
    if(c.kind==='github') return {project:p,result:github(p,c,b)}
    if(c.kind==='read'){
      check(b.action==='list' || b.action==='get','此连接只能查询工单。',403)
      const tickets=b.action==='get'?[store.get(p,'ticket',b.ticketId)]:store.all(p,'ticket')
      const summary=tickets.map(({id,number,title,status,priority,dueDate,description,acceptance})=>({
        id,number,title,status,priority,dueDate,...(b.action==='get' && {description,acceptance})}))
      if(b.action==='get'){
        const gate=rules.waiting(p).find(r=>r.ticketId===b.ticketId && r.connectionId && r.phase!=='repairing' && r.deadline>now())
        if(gate){
          const {git}=store.get(p,'assignment',gate.assignmentId)
          if(git.head===gate.sha && git.ref) summary[0].ci={
            repo:gate.repository,alias:git.repository,ref:git.ref,branch:gate.branch,sha:gate.sha}
        }
      }
      return {result:{tickets:summary}}
    }
    check(b.action==='create','仅支持新建未指派的待办。',403)
    const t=work.command({projectId:p,user:{id:c.actor,name:c.name},permissions:['dispatch'],
      ...layout.snapshot(p),manualIntake:true},'tickets',{operationId:c.id+'/'+field(b.eventId,'事件编号',110),
      title:field(b.title,'标题',160),description:field(b.description,'描述',4000,true)})
    return {project:p,result:{id:t.id,number:t.number}}
  })
  return {snapshot,command,bind,receive,recheck}
}
