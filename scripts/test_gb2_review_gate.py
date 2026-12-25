"""Focused local negative controls for the canonical protected rental gate.
No model, credential or network call; live subscription proof is a separate run.
"""
import contextlib
import importlib.util
import io
from pathlib import Path
import copy
import json
import os
import tempfile
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('gb2_gate',Path(__file__).with_name('gb2-review-gate.py'))
gate=importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)
CTX={'GITHUB_RUN_ID':'1','GITHUB_RUN_ATTEMPT':'1','GITHUB_SHA':'a'*40}

def bundle(n=6):
    b={'protocol':'gb2_cpu_preflight_v1','ledger_fingerprint':'b'*64,'pages':[],'candidates':[],'candidate_pages':{},'question_screen_receipts':[]}
    for i in range(n):
        name=f'candidate-{i}'
        url=f'https://example.com/{i}'
        q={'kind':'web','phrase':'property manager inspection rates','decision_target':'price','to_learn':'Amount paid by property managers per completed inspection.'}
        body=f'Property managers paid ${180+i} per completed inspection.'
        h=gate.digest(body)
        b['pages'].append({'kind':'guide','url':url,'text':body,'text_sha256':h})
        b['candidates'].append({'name':name,'frame':{'customer':'Property managers','job':'One completed inspection'},'queries':[q]})
        b['candidate_pages'][name]=[url]
        b['question_screen_receipts'].append(dict(q,candidate=name,url=url,text_sha256=h,own_question=True,status='NO_LEXICAL_MATCH'))
    return b

def response(items,accept=True):
    rows=[]
    for item in gate.with_controls(items):
        expected=next((c[-1] for c in gate.CONTROLS if c[0]==item['id']),None)
        decision=expected or ('ANSWERS_QUESTION' if accept else 'INSUFFICIENT')
        rows.append({'id':item['id'],'decision':decision,'quote':item['excerpts'][0] if decision!='INSUFFICIENT' else '',
                     'reason':'This exact passage matches the requested buyer and unit.' if decision!='INSUFFICIENT' else 'This source does not establish the requested fact.'})
    return {'decisions':rows}

def receipt(b,accept=True):
    return {'protocol':gate.PROTOCOL,'context':dict(CTX),'bundle_fingerprint':gate.fingerprint(b),
            'responses':[response(items,accept) for items in gate.build_batches(b)],'reviewer_models':['test-fixture-only']}

class GateTests(unittest.TestCase):
    def test_six_distinct_buyers_accepted_after_controls(self):
        b=bundle();admitted,count=gate.validate_receipt(b,receipt(b),CTX)
        self.assertEqual(count,6);self.assertEqual(len(admitted),6)
        public=gate.summary(b,receipt(b),admitted,count)
        self.assertNotIn('Property managers paid',json.dumps(public))
        self.assertEqual(public['gate_status'],'PASS')

    def test_lexical_misses_are_reviewed_not_hard_rejected(self):
        b=bundle()
        self.assertEqual(len(gate.build_batches(b)[0]),6)

    def test_no_rental_for_only_five_ready(self):
        b=bundle(5)
        with self.assertRaisesRegex(ValueError,'insufficient'):gate.validate_receipt(b,receipt(b),CTX)
        self.assertEqual(gate.validate_receipt(b,receipt(b),CTX,enforce_minimum=False)[1],5)

    def test_model_declares_all_insufficient(self):
        b=bundle()
        with self.assertRaisesRegex(ValueError,'insufficient'):gate.validate_receipt(b,receipt(b,False),CTX)

    def test_fabricated_quote_fails(self):
        b=bundle();r=receipt(b)
        r['responses'][0]['decisions'][0]['quote']='The customer paid a fabricated price.'
        with self.assertRaisesRegex(ValueError,'exact bounded'):gate.validate_receipt(b,r,CTX)

    def test_wrong_buyer_control_admission_fails(self):
        b=bundle();r=receipt(b);rows=r['responses'][0]['decisions']
        row=next(x for x in rows if x['id']=='control-wrong-buyer')
        row.update(decision='ANSWERS_QUESTION',quote=gate.CONTROLS[0][-2])
        with self.assertRaisesRegex(ValueError,'calibration'):gate.validate_receipt(b,r,CTX)

    def test_missing_or_duplicate_response_blocks(self):
        b=bundle();r=receipt(b)
        missing=copy.deepcopy(r);missing['responses'][0]['decisions'].pop()
        with self.assertRaisesRegex(ValueError,'missing decisions'):gate.validate_receipt(b,missing,CTX)
        duplicate=copy.deepcopy(r);duplicate['responses'][0]['decisions'].append(duplicate['responses'][0]['decisions'][0])
        with self.assertRaisesRegex(ValueError,'duplicate'):gate.validate_receipt(b,duplicate,CTX)

    def test_stale_run_or_changed_bundle_blocks(self):
        b=bundle();r=receipt(b)
        with self.assertRaisesRegex(ValueError,'exact protected'):gate.validate_receipt(b,r,dict(CTX,GITHUB_RUN_ID='2'))
        b['candidates'][0]['frame']['customer']='Homeowner'
        with self.assertRaisesRegex(ValueError,'exact protected'):gate.validate_receipt(b,r,CTX)

    def test_hash_mismatch_and_scope_mapping_block(self):
        b=bundle();broken=copy.deepcopy(b);broken['pages'][0]['text']='altered'
        with self.assertRaisesRegex(ValueError,'hash mismatch'):gate.build_batches(broken)
        broken=copy.deepcopy(b);broken['question_screen_receipts'][0]['decision_target']='bogus'
        with self.assertRaisesRegex(ValueError,'candidate plan'):gate.build_batches(broken)
        broken=copy.deepcopy(b);broken['candidate_pages']['candidate-0']=[]
        with self.assertRaisesRegex(ValueError,'bound'):gate.build_batches(broken)

    def test_duplicates_do_not_inflate_candidate_count(self):
        b=bundle(5)
        b['question_screen_receipts'].extend(copy.deepcopy(b['question_screen_receipts']))
        with self.assertRaisesRegex(ValueError,'insufficient'):gate.validate_receipt(b,receipt(b),CTX)

    def test_claude_success_requires_actual_structured_output(self):
        valid={'is_error':False,'subtype':'success','structured_output':{'decisions':[]},'modelUsage':{'fixture':{}}}
        self.assertEqual(gate.parse_claude_result(json.dumps(valid))[1],['fixture'])
        for mutated in [dict(valid,is_error=True),dict(valid,subtype='error'),dict(valid,structured_output=None)]:
            with self.assertRaises(ValueError):gate.parse_claude_result(json.dumps(mutated))

    def test_a_token_stored_with_a_line_break_is_used_whole_and_a_failure_names_its_kind_only(self):
        seen={}
        def run(command,**kw):
            seen.update(kw['env']);return type('R',(),{'returncode':1,'stdout':'{"result":"Failed to authenticate. secret detail"}','stderr':''})()
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);(root/'cli').write_text('');(root/'b.json').write_text(json.dumps(bundle()))
            argv=['gate','review','--bundle',str(root/'b.json'),'--receipt',str(root/'r.json'),'--cli',str(root/'cli')]
            out=io.StringIO()
            with patch.dict(os.environ,dict(CTX,GITHUB_REF='refs/heads/production',CLAUDE_CODE_OAUTH_TOKEN='abc\n def\n')),patch.object(gate.subprocess,'run',run),patch('sys.argv',argv),contextlib.redirect_stdout(out):
                with self.assertRaises(SystemExit):gate.main()
        self.assertEqual(seen['CLAUDE_CODE_OAUTH_TOKEN'],'abcdef')
        self.assertIn('credential refused',out.getvalue());self.assertNotIn('secret detail',out.getvalue())

    def test_protected_context_only(self):
        with patch.dict(os.environ,dict(CTX,GITHUB_REF='refs/heads/production'),clear=True):
            self.assertEqual(gate.context(),CTX)
        with patch.dict(os.environ,dict(CTX,GITHUB_REF='refs/heads/untrusted'),clear=True):
            with self.assertRaisesRegex(ValueError,'canonical protected'):gate.context()

    def test_workflow_has_no_prepare_rental_and_no_v4_secret_mount(self):
        text=(Path(__file__).parents[1]/'.github/workflows/gb2-research.yml').read_text()
        self.assertIn("default: prepare",text)
        self.assertIn("steps.readiness.outcome == 'success'",text)
        self.assertIn("inputs.mode != 'prepare'",text)
        self.assertIn('--transport-only',text)
        start=text.index('      - name: Independently review')
        stop=text.index('      - name: Rent the card')
        self.assertIn('CLAUDE_CODE_OAUTH_TOKEN',text[start:stop])
        self.assertNotIn('docker run',text[start:stop])
        self.assertNotIn('RUNPOD_API_KEY',text[start:stop])
        self.assertNotIn('gb2-private-review',text[text.index('      - name: Every receipt'):])

if __name__=='__main__':unittest.main()
