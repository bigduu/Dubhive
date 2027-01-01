import { expect, test } from 'bun:test'
import { stageOptions, workflowStage } from '../apps/web/workflow-stages.js'

const pending = {id:'issue',status:'review',workflowStage:'开发',stepNumber:0}
const board = {ciBlocked:{issue:true}}

test('business stages keep manual planning, workflow execution, named work, CI and final acceptance distinct',()=>{
  const stage = change => workflowStage({...pending,...change},board).stage
  expect(stage({status:'backlog',columnId:'custom-a'})).toBe('column:custom-a')
  for (const status of ['queued','running','scheduled']) expect(stage({status})).toBe('step:开发')
  expect(stage({status:'running',workflowStage:'Review'})).toBe('step:Review')
  expect(stage({pendingReview:true})).toBe('gate')
  expect(stage({pendingReview:true,humanStage:'评估'})).toBe('human:评估')
  expect(stage({status:'running',workflowStage:'QA'})).toBe('step:QA')
  expect(stage({handoffStopped:true})).toBe('check')
  expect(stage({})).toBe('ci')
  expect(stage({id:'approved'})).toBe('review')
  expect(stage({status:'accepted'})).toBe('accepted')
  expect(stage({status:'unknown'})).toBe('check')
})

test('default workflow populates empty lanes while frozen versions remain discoverable',()=>{
  const b = {
    boardColumns:[{id:'backlog',name:'待安排',stage:'backlog'}],
    workflows:[{id:'f',steps:[{name:'实现',boardStage:'开发',reviewRequired:true,humanStep:{name:'校对'}},{name:'QA'}]}],
    workflowSettings:{defaultId:'f'},
  }
  const rows = ['开发','旧版开发','开发'].map(workflowStageName=>
    workflowStage({...pending,status:'queued',workflowStage:workflowStageName},b))
  expect([...stageOptions(b,rows,true).keys()]).toEqual(['column:backlog','step:开发','step:旧版开发','human:校对','step:QA','review','accepted'])
  expect([...stageOptions(b,rows,false).values()]).toEqual(['开发','旧版开发'])
})
