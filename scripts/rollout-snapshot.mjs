// Pipe already-authorized private trial status and GitHub Deploy metadata in.
// No network, credentials, private IDs, writes, extra scheduler or side effects.
import {readFileSync} from 'node:fs'
import {forecast,planning} from './rollout-eta.mjs'
const input=JSON.parse(readFileSync(0,'utf8'))
const {pilot,goals}=input
if(!input.phases){
  // Conservative skeleton. Keep scope open until actual remaining dependencies are supplied.
  input.completeScope=false
  const phases=[]
  const done=pilot.state==='RECORDED_ACCEPTANCE'
  const waiting=pilot.claim?.word==='DONE'&&['AWAITING_INDEPENDENT_VERDICT','AWAITING_INDEPENDENT_ADJUDICATION'].includes(pilot.state)
  let after=[]
  function add(id,kind){
    phases.push({id,kind,after})
    after=[id]
  }
  if(!done){
    if(!waiting){
      if(pilot.state==='INTERRUPTED')add('restart','restart')
      add('engineering','engineering')
      if(input.assumeOneRelease===true)add('release','deploy')
      add('claim','claim')
    }
    add('label','label')
    add('independent review','review')
  }
  goals.forEach((ok,i)=>{if(!ok)phases.push({id:'G'+(i+1),kind:'adoption',after})})
  input.phases=phases
}
const result=forecast(input)
console.log(JSON.stringify({...result,plan:input.plan?planning(result,input.plan):undefined},null,2))
