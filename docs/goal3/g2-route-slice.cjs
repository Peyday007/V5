function parser(source,timingSource,natureSource) {
  const fn=(src,n)=>{const m=new RegExp("^(?:export )?function "+n+"\\(","m").exec(src);if(!m)throw Error(n);return src.slice(m.index,src.indexOf("\n}\n",m.index)+3).replace(/^export /,"")};
  const constants=(src,names)=>names.map(n=>{const m=new RegExp("^(?:export )?const "+n+"\\s*[:=]","m").exec(src);if(!m)throw Error(n);return src.slice(m.index,src.indexOf(";\n",m.index)+1).replace(/^export /,"").replace(": PaymentTimingReading","")}).join("\n");
  const nature=constants(natureSource,["REWARD_PROGRAM","REWARD_FOR","GRANT_MONEY","GRANT_ACT","AWARD_MONEY","CONTRACT_AWARD","AWARD_PRICED","TRANSFER","CLAIM_PAYOUT","TRANSFER_ACT","PRIZE","NO_EXCHANGE","SUPPLIER_PRICE_FRAME","RECEIPT","COMPENSATION","EMPLOYMENT","PURCHASE"])+"\n"+fn(natureSource,"paymentNatureOf").replace("(text: string | null | undefined): PaymentNatureReading","(text)").replace("(re: RegExp): string | null","(re)");
  const timing=constants(timingSource,["COMPETITIVE_AWARD","AWARD_SERVICE","PREPAID_TERMS","PART_BEFORE_DELIVERY","AFTER_DELIVERY_TERMS","SHARE_BEFORE_DELIVERY","PART_ONLY","UNKNOWN_READING","NON_BINDING_ADVANCE"].filter(n=>new RegExp("^(?:export )?const "+n+"\\s*[:=]","m").test(timingSource)))+"\n"+(timingSource.includes("function competitiveAwardCue(")?fn(timingSource,"competitiveAwardCue").replace("(text: string): string | null","(text)"):"")+"\n"+fn(timingSource,"statedPrepaidShare").replace("(text: string): number | null","(text)")+"\n"+fn(timingSource,"timingOfText").replace("(text: string | null | undefined, basis: string, award = true): PaymentTimingReading","(text,basis,award=true)");
  let code=constants(source,["NOT_OPEN","SUPPLIER_TERM_DAYS"])+"\n";
  if(source.includes("function boundBuyerAdvance(")){
    code+=constants(source,["SUPPLIER_ROLE","BUYER_PAYER","BUYER_PASSIVE","SUPPLIER_ISSUER","SUPPLIER_PAYABLE","BUYER_OTHER_PAYMENT","SEPARATE_CLAUSE","SUPPLIER_PARTIAL"])+"\n"+fn(source,"boundBuyerAdvance").replace("(text: string, share: number): boolean","(text,share)")+"\n"+fn(source,"boundSupplierTerms").replace("(text: string): number | null","(text)")+"\n";
  }
  code+=fn(source,"restructureAnswerOf").replace(/\(claim: Pick<ResearchClaim,[^\n]+?mechanism: RestructureMechanism\): RestructureEvidence \| \{ refused: string \}/,"(claim,mechanism)");
  if(source.includes("function restructureDenialOf(")) code+="\n"+constants(source,["SUPPLIER_TERMS_DENIAL","BUYER_ADVANCE_DENIAL","BUYER_DEPOSIT_DENIAL"])+"\n"+fn(source,"restructureDenialOf").replace(/\(claim: Pick<ResearchClaim,[^\n]+?mechanism: RestructureMechanism\): RestructureEvidence \| null/,"(claim,mechanism)").replace("'DEPOSIT' as const","'DEPOSIT'");
  code=code.replace(/([A-Za-z0-9_$\]\)])!(?=[.\[;,\s)\]}<])/g,"$1");
  const api=new Function(nature+"\n"+timing+"\n"+code+"\nconst mechanismWords=x=>x.toLowerCase();return {restructureAnswerOf,restructureDenialOf:typeof restructureDenialOf==='function'?restructureDenialOf:()=>null};")();

  return api;
}

function routeAPI(source, timingSource, natureSource) {
  // Reuse exact parser from replay rather than substitute decisions. Capture its
  // output per actual answer, then exercise the production scope reader on that same input.
  const raw=source.slice(source.indexOf("export async function restructureEvidenceOf"),source.indexOf("\n}\n",source.indexOf("export async function restructureEvidenceOf"))+3)
    .replace("export async function","async function")
    .replace(/projectId: string,\n  goalId: string,\n  deps: \{ claimsAnsweringScope\?: typeof claimsAnsweringScope \} = \{\},\n\): Promise<Map<string, RestructureEvidence\[\]>>/,"projectId,goalId,deps={})")
    .replace("new Map<string, RestructureEvidence[]>()","new Map()");
  const q=source.slice(source.indexOf("export function restructureQuestionOf"),source.indexOf("\n}\n",source.indexOf("export function restructureQuestionOf"))+3)
    .replace("export function","function")
    .replace(/\(goalId: string, idea: \{ title: string; statement: string \}\): \{ opportunityId: string; mechanism: RestructureMechanism \} \| null/,"(goalId,idea)");
  const definitions=source.slice(source.indexOf("const RESTRUCTURE_MECHANISMS:"),source.indexOf("/** Words that say a mechanism")).replace(": readonly RestructureMechanism[]","").replace(": Record<RestructureMechanism, RegExp>","");
  const scope=source.slice(source.indexOf("export function goalGraphScope"),source.indexOf("\n}\n",source.indexOf("export function goalGraphScope"))+3).replace("export function","function").replace("(goalId: string, opportunityId: string): string","(goalId,opportunityId)");
  const api=parser(source,timingSource,natureSource);
  const run=new Function("restructureAnswerOf","restructureDenialOf",definitions+"\n"+scope+"\nconst mechanismWords=m=>m.toLowerCase().replace(/_/g,' ');\n"+q+"\n"+raw+"\nreturn {restructureEvidenceOf,restructureQuestionOf};")(api.restructureAnswerOf,api.restructureDenialOf);
  return run;
}


module.exports={routeAPI};