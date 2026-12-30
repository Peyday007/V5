import test from 'node:test'
import assert from 'node:assert/strict'
import {forecast} from '../scripts/rollout-eta.mjs'
const now='2026-12-30T06:00:00Z'
const pilot={state:'INTERRUPTED'}
const goals=Array(6).fill(false)
const root={pilot,goals,now}
const phases=[{id:'resume',kind:'work',after:[]},{id:'label',kind:'label',after:['resume']},
  ...goals.map((_,i)=>({id:'G'+(i+1),after:['label'],kind:'work'}))]
const ready={...root,phases,completeScope:true,history:{work:Array(20).fill(30)}}
test('unknown durations stay unknown',()=>{
 const f=forecast(root)
 assert.equal(f.window,null)
 assert.equal(f.withinHours[12],0)
 assert.equal(f.withinHours[48],null)
 assert.equal(f.labelEligibleAt,null)
 assert.equal(forecast({...ready,completeScope:false}).window,null)
 assert.equal(forecast({...ready,history:{work:[1]}}).window,null)
})
test('parallel adoption and serial capacity constraints',()=>{
 const a=forecast(ready)
 assert.equal(a.window.median,'2026-12-31T07:00:00.000Z')
 assert.equal(a.withinHours[24],0)
 assert.equal(a.withinHours[48],1)
 const seq=structuredClone(ready)
 seq.phases.at(-1).after=['G5']
 assert.equal(forecast(seq).window.median,'2026-12-31T07:30:00.000Z')
 seq.phases.at(-1).after=[]
 assert.throws(()=>forecast(seq))
})
test('real terminal claim consumes elapsed wait only once',()=>{
 const claim={at:'2026-12-29T07:00:00Z',word:'DONE'}
 const f=forecast({...ready,pilot:{state:'AWAITING_INDEPENDENT_ADJUDICATION',claim}})
 assert.equal(f.minimumRemainingMinutes,60)
 assert.equal(f.window.median,'2026-12-30T07:30:00.000Z')
 assert.equal(forecast({...root,pilot:{state:'CORRECTION_REQUIRED',claim}}).labelEligibleAt,null)
})
test('active work must outlast elapsed time',()=>{
 const a=structuredClone(ready)
 a.phases[0].startedAt='2026-12-30T05:45:00Z'
 assert.equal(forecast(a).window.median,'2026-12-31T06:45:00.000Z')
 a.phases[0].startedAt='2026-12-30T04:00:00Z'
 assert.equal(forecast(a).window,null)
})
test('failures include gap to next success, deduplicate and ignore other branches',()=>{
 const runs=Array.from({length:8},(_,id)=>({id:id+1,name:'Deploy',head_branch:'production',
 created_at:new Date(Date.parse(now)-(8-id)*3600000).toISOString(),
 updated_at:new Date(Date.parse(now)-(8-id)*3600000+600000).toISOString(),
 conclusion:id?'success':'failure'}))
 const f=forecast({...root,runs:[...runs,runs[0],{...runs[0],id:13,head_branch:'dev'}],phases:[{id:'release',kind:'deploy',after:[]}]})
 assert.equal(f.deploy.n,7)
 assert.equal(f.deploy.backtestN,2)
 assert.equal(f.failures,1)
 assert.equal(f.deploymentStartThroughNextSuccess.p90Minutes,70)
 assert.equal(f.conditionalLabelCases[0].medianCadence,'2026-12-31T08:10:00.000Z')
})
test('only verified shared and six individual outcomes close',()=>{
 assert.throws(()=>forecast({...root,goals:[true]}))
 assert.equal(forecast({...root,goals:goals.map(()=>true)}).window,null)
 assert.equal(forecast({...root,pilot:{state:'RECORDED_ACCEPTANCE'},goals:goals.map(()=>true)}).window,'verified')
})
