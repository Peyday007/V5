/** Diagnostic only, current actual source; synthetic/controlled observations. */
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { createHash } from 'node:crypto';
const source=readFileSync(process.argv[2],'utf8');
const part=source.slice(source.indexOf('type ContactMoment'),source.indexOf('function possibleContacts'));
const hold=Function(stripTypeScriptTypes(part.replace(/^export /gm,''),{mode:'transform'})+'\nreturn agreementActionHold')();
const base={projectId:'p',opportunityId:'o',id:'a',createdAt:'2026-12-29T11:00:00.000Z',amountCents:120,currency:'USD',evidenceRef:'controlled:written',evidenceKind:'WRITTEN_ACCEPTANCE',observationId:'b'};
const accepted={id:'b',projectId:'p',opportunityId:'o',kind:'BUYER_ACCEPTED',source:'PERSON',evidenceRef:'controlled:written',requestKey:'recorded:b',observedAt:'2026-12-29T10:00:00.000Z',amountCents:120,currency:'USD'};
const tests=[['valid linked terms',{},false],['wrong accepted amount',{amountCents:85},true],['wrong accepted currency',{currency:'EUR'},true],['later occurrence',{observedAt:'2026-12-29T12:00:00.000Z'},true],['bad chronology',{observedAt:'invalid'},true],['valid unspecified accepted terms',{amountCents:null,currency:null},false],['counter mismatch still blocked',{kind:'BUYER_COUNTERED',amountCents:85},true]];
const cases=tests.map(([name,patch,expected])=>{const result=hold(base,[{...accepted,...patch}]);return {name,expectedHold:expected,result,pass:Boolean(result)===expected}});
console.log(JSON.stringify({head:'91a0fd23b28fe52e6213a8daa5135b4fb05b4f90',sourceBlob:createHash('sha1').update('blob '+Buffer.byteLength(source)+'\0'+source).digest('hex'),actualMarketEvidence:false,kind:'CONTROLLED_NATIVE_ACTION_HOLD_DIAGNOSTIC',total:cases.length,passed:cases.filter(c=>c.pass).length,cases},null,2));
