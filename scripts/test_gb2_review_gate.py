"""Focused local negative controls for the canonical protected rental gate.
No model, credential or network call; live authenticated independent proof is a separate run.
"""
import importlib.util
from pathlib import Path
import copy
import json
import os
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

    def actual_comment(self,b):
        req=gate.review_request(b,CTX,'2026-12-25T00:00:00Z')
        body={'protocol':gate.REVIEW_PROTOCOL,'context':CTX,'bundle_fingerprint':gate.fingerprint(b),
              'request_fingerprint':gate.fingerprint(req),'responses':[response(items) for items in gate.build_batches(b)]}
        record={'id':42,'user':{'id':gate.APPROVED_CODEX_ID},'body':json.dumps(body),
                'issue_url':f'https://api.github.com/repos/{gate.REVIEW_REPO}/issues/{gate.REVIEW_ISSUE}',
                'created_at':'2026-12-25T00:00:01Z','updated_at':'2026-12-25T00:00:01Z'}
        return req, record

    def test_external_packet_never_exports_actual_page_bodies(self):
        b=bundle();req,_=self.actual_comment(b)
        raw=json.dumps(req)
        self.assertNotIn(b['pages'][0]['text'],raw)
        self.assertIn(b['pages'][0]['text_sha256'],raw)
        self.assertIn(b['pages'][0]['url'],raw)
        gate.validate_request(b,req,CTX)
        req['batches'][0][0]['question']='different question'
        with self.assertRaisesRegex(ValueError,'exact prepared bundle'):gate.validate_request(b,req,CTX)

    def test_public_quote_precheck_matches_contiguous_normalized_body(self):
        b=bundle();req,_=self.actual_comment(b)
        item=req['batches'][0][0]
        self.assertTrue(gate.quote_matches_index(req,item,'Property   managers paid $180 per completed inspection.'))
        for altered in ('Property managers paid $181 per completed inspection.',
                        'inspection. Property managers paid $180',
                        'Property managers paid', 'The customer paid a fabricated price.'):
            self.assertFalse(gate.quote_matches_index(req,item,altered))
        self.assertFalse(gate.quote_matches_index(req,req['batches'][0][1],b['pages'][0]['text']))
        self.assertNotIn(b['pages'][0]['text'],json.dumps(req))
        # Tampering with public commitments cannot affect authority.
        corrupt=copy.deepcopy(req)
        corrupt['quote_window_indexes'][item['text_sha256']]='AA=='
        with self.assertRaisesRegex(ValueError,'exact prepared bundle'):
            gate.validate_request(b,corrupt,CTX)

    def test_quote_mismatch_reports_packet_not_raw_source(self):
        b=bundle();r=receipt(b);row=r['responses'][0]['decisions'][0]
        row['quote']='The customer paid a fabricated price.'
        with self.assertRaisesRegex(ValueError,'packet_id='+row['id']):
            gate.validate_receipt(b,r,CTX)

    def test_actual_independent_identity_and_unchanged_run_receipt(self):
        b=bundle();req,record=self.actual_comment(b)
        body,identity=gate.comment_response(record,req)
        receipt=gate.external_receipt(b,req,body,identity,CTX)
        self.assertEqual(gate.assert_authenticated(b,req,receipt,CTX,'read-token',fetch=lambda *a:record)[1],6)
        for changed in [dict(record,user={'id':41898282}),dict(record,user={'id':1}),
                        dict(record,updated_at='2026-12-25T00:01:00Z'),
                        dict(record,created_at='2026-12-24T23:59:59Z',updated_at='2026-12-24T23:59:59Z'),
                        dict(record,issue_url='https://api.github.com/repos/Peyday007/V5/issues/1')]:
            self.assertIsNone(gate.comment_response(changed,req))
            with self.assertRaisesRegex(ValueError,'unauthenticated'):
                gate.assert_authenticated(b,req,receipt,CTX,'read-token',fetch=lambda *a:changed)
        bad=copy.deepcopy(receipt);bad['reviewer_identity']['id']=123
        with self.assertRaisesRegex(ValueError,'differs'):
            gate.assert_authenticated(b,req,bad,CTX,'read-token',fetch=lambda *a:record)

    def test_no_auth_on_self_reported_identity_or_stale_request(self):
        b=bundle();req,record=self.actual_comment(b)
        for key,value in [('bundle_fingerprint','0'*64),('request_fingerprint','1'*64),('context',dict(CTX,GITHUB_RUN_ATTEMPT='2'))]:
            body=json.loads(record['body']);body[key]=value
            self.assertIsNone(gate.comment_response(dict(record,body=json.dumps(body)),req))
        with self.assertRaisesRegex(ValueError,'no independently authenticated'):
            gate.wait_review(req,'fake',wait_seconds=0,fetch=lambda *a:[])
        with self.assertRaisesRegex(ValueError,'ambiguous'):
            gate.wait_review(req,'fake',wait_seconds=0,fetch=lambda *a:[record,dict(record,id=43)])

    def test_independent_approval_cannot_replace_exact_source_or_calibration(self):
        b=bundle();req,record=self.actual_comment(b)
        body,identity=gate.comment_response(record,req)
        bad=copy.deepcopy(body);bad['responses'][0]['decisions'][0]['quote']='The buyer paid a made up price.'
        with self.assertRaisesRegex(ValueError,'exact bounded'):gate.external_receipt(b,req,bad,identity,CTX)
        bad=copy.deepcopy(body);row=next(r for r in bad['responses'][0]['decisions'] if r['id']=='control-wrong-buyer')
        row.update(decision='ANSWERS_QUESTION',quote=gate.CONTROLS[0][-2])
        with self.assertRaisesRegex(ValueError,'calibration'):gate.external_receipt(b,req,bad,identity,CTX)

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
        stop=text.index('      - name: Check exact reviewed-source routing before rental')
        rent=text.index('      - name: Rent the card')
        routing=text[stop:rent]
        self.assertIn('docker run --rm --network none',routing)
        self.assertIn('/review-request.json:ro',routing)
        self.assertIn('/review-summary.json:ro',routing)
        for forbidden in ('GITHUB_TOKEN','RUNPOD_API_KEY','gb2-private-review','secrets.','--env-file','-e '):
            self.assertNotIn(forbidden,routing)
        self.assertIn('reviewed_source_priority',routing)
        # Paid research must pass a distinct workload gate before provisioning.
        self.assertIn('id: workload',routing)
        self.assertIn('--require-workload-minutes "$MINUTES_INPUT"',routing)
        self.assertIn('test -f "$PWD/v4/experiments/glass_ball/paid_workload.py"',routing)
        self.assertIn("steps.workload.outcome == 'success'",text[rent:])
        self.assertIn('set -euo pipefail',routing)
        self.assertIn('GITHUB_TOKEN',text[start:stop])
        self.assertNotIn('CLAUDE_CODE_OAUTH_TOKEN',text)
        self.assertIn('gb2-codex-review-request',text)
        self.assertIn('issues: read',text)
        self.assertIn('gb2-pod.ts budget',text)
        self.assertIn('focus_args',text)
        self.assertNotIn('docker run',text[start:stop])
        self.assertNotIn('RUNPOD_API_KEY',text[start:stop])
        self.assertNotIn('gb2-private-review',text[text.index('      - name: Every receipt'):])

if __name__=='__main__':unittest.main()

