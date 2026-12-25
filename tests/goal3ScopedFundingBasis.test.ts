/** Actual private planBasis/basisChanges functions extracted verbatim. The
 * fixture supplies only the external reads; no production DB/model is loaded. */
import { expect, it } from 'vitest';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import ts from 'typescript';
const source=fs.readFileSync('server/services/planning/sessionPlanning.ts','utf8');
const part=source.slice(source.indexOf('interface PlanBasis '),source.indexOf('/** Publish the current revision'));
const js=ts.transpileModule(part,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
it('scope attribution changes invalidate the checked plan even when project ledger and weighted evidence are identical',async()=>{
 let scoped={version:1,rows:[] as unknown[],weekly:null as unknown};
 const goal={id:'g',executionStartedAt:'2026-12-24',intent:'collect',target:{metric:'COLLECTED_CASH',setAt:'2026-12-01',capitalPerWeekCents:30000}};
 const {planBasis,basisChanges}=new Function('createHash','liveGoal','storedTerms','openingRecords','cashPlanningBasis','heldCentsForProject','cashPosition','readTarget','goalFundingBasis','require',js+'\nreturn {planBasis,basisChanges};')(
  createHash,async()=>goal,async()=>({projectId:'p',currency:'USD',proven:false,actualProgressCents:0,targetCents:100000}),
  async()=>new Map(),async()=> 'same ledger',async()=>100,async()=>({heldCommitmentsCents:100,deployableCents:900}),
  async()=>({projectId:'p',currency:'USD'}),async()=>scoped,()=>{throw Error('unexpected dependency');});
 const prior=await planBasis('g',[]);
 expect(await basisChanges('g',prior)).toEqual([]);
 scoped={...scoped,rows:[{id:'old-pursuit',spent:25000}]};
 expect(await basisChanges('g',prior)).toEqual(expect.arrayContaining([expect.stringMatching(/financial|funding|cash/)]));
 const next=await planBasis('g',[]);
 expect(await basisChanges('g',next)).toEqual([]);
 scoped={...scoped,weekly:{amountCents:10000}};
 expect(await basisChanges('g',next)).toEqual(expect.arrayContaining([expect.stringMatching(/financial|funding|cash/)]));
});
