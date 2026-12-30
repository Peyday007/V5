// Read-only: node scripts/rollout-eta.mjs < private-snapshot.json
// pilot = one trial status row. goals = six booleans from independent adoption receipts.
// runs = chronological or unordered production Deploy workflow_runs. Optional remaining
// phases in dependency order: {id,after:[],kind,startedAt?}. Include every wait,
// review and work item. Add edges for shared workers and serial releases. History
// maps kind to completed comparable elapsed minutes including queue and retries.
// Never include the pilot's mandatory delay twice: use the reserved "label" phase.
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
const min=60000, day=1440
const q=(a,p)=>[...a].sort((x,y)=>x-y)[Math.ceil(p*a.length)-1]
const valid=n=>Number.isFinite(n)&&n>0
function stats(a){
  if(!a.length)return null
  const errors=[]
  for(let i=5;i<a.length;i++) errors.push(Math.abs(a[i]-q(a.slice(0,i),.5)))
  return {n:a.length,medianMinutes:Math.round(q(a,.5)),p90Minutes:Math.ceil(q(a,.9)),
    backtestN:errors.length,meanAbsoluteErrorMinutes:errors.length?Math.round(errors.reduce((s,x)=>s+x,0)/errors.length):null}
}
export function forecast({now=new Date().toISOString(),pilot,goals,runs=[],phases=[],history={},completeScope=false}){
  const at=Date.parse(now)
  if(!Number.isFinite(at)||!pilot?.state||!Array.isArray(goals)||goals.length!==6||!goals.every(x=>typeof x==='boolean'))throw Error('Need date, pilot and six verified flags')
  const iso=m=>new Date(at+Math.ceil(m*min)).toISOString()
  const clean=[...new Map(runs.filter(r=>r.name==='Deploy'&&r.head_branch==='production'&&r.id).map(r=>[r.id,r])).values()]
    .sort((a,b)=>Date.parse(a.created_at)-Date.parse(b.created_at))
  const success=[],cycles=[]
  let begin=null,failures=0
  for(const r of clean){
    const start=Date.parse(r.created_at),end=Date.parse(r.updated_at)
    if(!(start<end&&end<=at)||!['success','failure'].includes(r.conclusion)){begin=null;continue}
    begin??=start
    if(r.conclusion==='failure'){failures++;continue}
    success.push((end-start)/min)
    cycles.push((end-begin)/min)
    begin=null
  }
  const passed=pilot.state==='RECORDED_ACCEPTANCE'
  const claimed=Date.parse(pilot.claim?.at)
  const counting=['AWAITING_INDEPENDENT_VERDICT','AWAITING_INDEPENDENT_ADJUDICATION'].includes(pilot.state)&&pilot.claim?.word==='DONE'&&claimed<=at
  const floor=passed?0:counting?Math.max(0,day-(at-claimed)/min):pilot.claim&&['ADJUDICATION_UNRESOLVED','ADJUDICATION_ORDER_UNRESOLVED','ASSIGNMENT_LINK_UNRESOLVED'].includes(pilot.state)?0:day
  const reportedComplete=passed&&goals.every(Boolean)
  const out={asOf:iso(0),pilot:pilot.state,reportedGoals:goals.filter(Boolean).length,
    labelEligibleAt:counting?new Date(claimed+day*min).toISOString():null,
    minimumRemainingMinutes:Math.ceil(floor),deploy:stats(success),failures,
    // Next success can be a different change. This measures cadence, not same-fix recovery.
    deploymentStartThroughNextSuccess:stats(cycles),missing:[],window:null,
    withinHours:Object.fromEntries([8,12,24,48].map(h=>[h,h*60<floor?0:null]))}
  // One remaining serial deployment, if required before a fresh DONE.
  // R excludes deployment and includes all other work up to that claim.
  // These are sensitivity cases, never a whole-rollout confidence interval.
  if(!passed&&!counting&&floor===day&&cycles.length>=5&&phases.some(p=>p.kind==='deploy')){
    out.conditionalLabelCases=[2,8,12,24].map(hours=>({
      otherPreclaimHours:hours,
      medianCadence:iso(hours*60+q(cycles,.5)+day),
      slowerCadence:iso(hours*60+q(cycles,.9)+day)
    }))
  }
  // A trial status row describes records only. Independent live proof belongs
  // to the supervisor. Even unanimous flags cannot certify completion.
  if(reportedComplete){
    out.missing.push('independent operational sign-off')
    return out
  }
  const base=new Map(),samples=new Map()
  for(const p of phases){
    if(!p.id||base.has(p.id)||!Array.isArray(p.after)||p.after.some(k=>!base.has(k)))throw Error('Invalid dependency order')
    if(p.startedAt&&(!(Date.parse(p.startedAt)<=at)||p.after.length))throw Error('Invalid active phase')
    const elapsed=p.startedAt?(at-Date.parse(p.startedAt))/min:0
    const earliest=Math.max(0,...p.after.map(k=>base.get(k)))
    if(p.kind==='label'){
      if(passed||p.id!=='label'||(!counting&&!p.after.length))throw Error('Invalid label gate')
      base.set(p.id,counting?Math.max(earliest,floor):earliest+floor)
      continue
    }
    if(p.id==='label')throw Error('Reserved gate')
    base.set(p.id,earliest)
    const raw=p.kind==='deploy'?cycles:history[p.kind]
    const a=Array.isArray(raw)?raw.filter(n=>valid(n)&&n>elapsed).map(n=>n-elapsed):[]
    if(a.length<5)out.missing.push(p.id)
    samples.set(p.id,a)
  }
  if(!passed&&!base.has('label'))out.missing.push('label')
  goals.forEach((ok,i)=>{if(!ok&&!base.has('G'+(i+1)))out.missing.push('G'+(i+1))})
  if(!passed&&base.has('label')){
    const gated=new Set(['label'])
    for(const p of phases)if(p.after.some(k=>gated.has(k)))gated.add(p.id)
    goals.forEach((ok,i)=>{if(!ok&&base.has('G'+(i+1))&&!gated.has('G'+(i+1)))throw Error('Goal adoption must follow pilot')})
  }
  if(!completeScope)out.missing.push('remaining scope unconfirmed')
  if(out.missing.length)return out
  let seed=913
  const totals=[]
  for(let i=0;i<4000;i++){
    const end=new Map()
    for(const p of phases){
      const start=Math.max(0,...p.after.map(k=>end.get(k)))
      if(p.kind==='label'){end.set(p.id,counting?Math.max(start,floor):start+floor);continue}
      const a=samples.get(p.id)
      seed=seed*16807%2147483647
      end.set(p.id,start+a[Math.floor(seed*a.length/2147483647)])
    }
    totals.push(Math.max(floor,...end.values()))
  }
  out.window={median:iso(q(totals,.5)),p90:iso(q(totals,.9)),basis:'empirical independent phase resampling, conditional on stated dependencies'}
  if([...samples.values()].every(a=>a.length>=20)){
    for(const h of [8,12,24,48])out.withinHours[h]=totals.filter(n=>n<=h*60).length/totals.length
  }
  return out
}

// Planning allowances for this pilot only, not fitted quantiles. No moving
// deadline on refresh. Identical work never gets a new budget just for polling.
export function planning(out, {anchor, restart=[12,24], repair=[6,12], adoption=[6,12]}){
  const hour=3600000, start=Date.parse(anchor), now=Date.parse(out.asOf)
  if(!Number.isFinite(start)||start>now||![restart,repair,adoption].every(a=>
    Array.isArray(a)&&a.length===2&&a.every(valid)&&a[0]<=a[1]))throw Error('Invalid plan')
  const stamp=h=>new Date(start+h*hour).toISOString()
  const age=(now-start)/hour
  const due=restart.map(stamp)
  const baseline=restart.map((v,i)=>stamp(v+repair[i]+24+adoption[i]))
  const base={conditionalFinish:undefined,baseline,restartTargets:due,allowanceHours:{restart,repair,adoption},assumes:'one shared 24h wait, release included in repair, six adoptions in parallel'}
  if(typeof out.window==='string'||out.missing?.includes('independent operational sign-off'))
    return {...base,status:'awaiting operational sign-off'}
  const stalled=out.pilot==='INTERRUPTED'
  const missed=stalled&&age>=restart[1]
  const drift=now>=Date.parse(baseline[1])||missed
  const status=drift?'overdue':(stalled&&age>=restart[0])||now>=Date.parse(baseline[0])?'at risk':'open'
  if(out.window)return {...base,status,estimate:out.window}
  if(['OWNER_CANCELLED','LEGITIMATE_BLOCK_OUTSTANDING'].includes(out.pilot)||drift)
    return {...base,status:drift?'overdue':'blocked',action:'Re-estimate remaining work from changed evidence. Keep the original dates visible.'}
  const ranges=restart.map((v,i)=>{
    const label=out.labelEligibleAt?Math.max(now,Date.parse(out.labelEligibleAt)):null
    const common=out.pilot==='RECORDED_ACCEPTANCE'?now:
      label??(Math.max(now,start+v*hour)+(repair[i]+24)*hour)
    return new Date(common+adoption[i]*hour).toISOString()
  })
  return {...base,status,conditionalFinish:ranges,confidence:'low',basis:'planning allowances only'}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const input=JSON.parse(readFileSync(0,'utf8'))
  const result=forecast(input)
  console.log(JSON.stringify({...result,plan:input.plan?planning(result,input.plan):undefined},null,2))
}
