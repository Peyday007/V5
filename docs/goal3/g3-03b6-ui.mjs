/** Exact UI phrase function slice with controlled server lesson fields; not full React/TSX build. */
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const contents=readFileSync(process.argv[2],'utf8');
const a=contents.indexOf('function contactLessonLabel('),b=contents.indexOf('\n}',a)+2;
let fn;
if(a>=0&&b>a){fn=Function(stripTypeScriptTypes(contents.slice(a,b),{mode:'transform'})+'\nreturn contactLessonLabel;')();assert(contents.includes('{contactLessonLabel(lesson)}'));}else {assert(contents.includes('{lesson.answered} of'));assert(contents.includes('{lesson.contacts} contacted answered'));fn=l=>`${l.answered} of ${l.contacts} contacted answered`;}
const cases=[];
function test(name,lesson,expected){const actual=fn(lesson);cases.push({name,expected,actual,pass:actual===expected});}
test('held only: cannot read zero as no market demand',{answered:0,contacts:0,contactScopeHeld:true},'contact attribution held pending reconciliation; no scoped answer count established');
test('mixed held plus known count',{answered:1,contacts:2,contactScopeHeld:true},'1 of 2 scoped contact actions answered; other contact attribution held pending reconciliation');
test('legacy same scope label unchanged',{answered:1,contacts:2},'1 of 2 contacted answered');
test('ordinary no response label unchanged',{answered:0,contacts:2},'0 of 2 contacted answered');
const failed=cases.filter(c=>!c.pass).length;
console.log(JSON.stringify({kind:'CONTROLLED_NATIVE_UI_CONTACT_SCOPE_LABEL',source:createHash('sha1').update('blob '+Buffer.byteLength(contents)+'\0'+contents).digest('hex'),passed:cases.length-failed,total:cases.length,failed,cases},null,2));
if(failed) process.exitCode=1;
