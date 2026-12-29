"""Focused local negative controls for the canonical protected rental gate.
No model, credential or network call; live authenticated independent proof is a separate run.
"""
import importlib.util
from pathlib import Path
import copy
import json
import os
import unittest
import tempfile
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
        self.assertEqual(gate.assert_authenticated(b,req,receipt,CTX,'read-token',fetch=lambda path,_: [record] if '?' in path else record)[1],6)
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

    def test_competing_receipt_after_initial_review_blocks_both_paths(self):
        b=bundle();req,record=self.actual_comment(b)
        body,identity=gate.comment_response(record,req)
        saved=gate.external_receipt(b,req,body,identity,CTX)
        competing=dict(record,id=43)

        def fetch(path,token):
            return [record,competing] if '?' in path else record

        for verify in (gate.assert_authenticated,gate.assert_native_prepare_authenticated):
            with self.subTest(path=verify.__name__):
                with self.assertRaisesRegex(ValueError,'ambiguous multiple independent receipts'):
                    verify(b,req,saved,CTX,'read-token',fetch=fetch)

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

    def test_native_low_evidence_reassertion_keeps_paid_floor_and_refuses_ambiguity(self):
        b=bundle(1);req,record=self.actual_comment(b)
        body,identity=gate.comment_response(record,req)
        received=gate.external_receipt(b,req,body,identity,CTX)
        def fetch(path,token):
            return [record] if 'comments?' in path else record
        with self.assertRaisesRegex(ValueError,'insufficient'):
            gate.assert_authenticated(b,req,received,CTX,'test-only',fetch=fetch)
        admitted,count=gate.assert_native_prepare_authenticated(b,req,received,CTX,'test-only',fetch=fetch)
        value=gate.native_prepare_summary(b,received,admitted,count)
        self.assertEqual(count,1)
        self.assertEqual(value['gate_status'],'INSUFFICIENT_DECISION_EVIDENCE')
        self.assertEqual(value['gate_mode'],'NATIVE_CPU_PREPARE_ONLY')
        self.assertIs(value['rental_authorized'],False)
        self.assertEqual(value['paid_ready'],0)
        with self.assertRaisesRegex(ValueError,'ambiguous'):
            gate.assert_native_prepare_authenticated(b,req,received,CTX,'test-only',
                fetch=lambda path,token:[record,dict(record,id=43)] if 'comments?' in path else record)
        with self.assertRaisesRegex(ValueError,'differs|ambiguous|unauthenticated'):
            gate.assert_native_prepare_authenticated(b,req,received,CTX,'test-only',
                fetch=lambda path,token:[dict(record,id=43)] if 'comments?' in path else record)
        with self.assertRaisesRegex(ValueError,'ambiguous|unauthenticated'):
            gate.assert_native_prepare_authenticated(b,req,received,CTX,'test-only',
                fetch=lambda path,token:[record] if 'comments?' in path else dict(record,user={'id':1}))

    def test_native_prepare_checks_actual_protected_dispatch_inputs(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'event.json'
            valid={'mode':'prepare','focus_file':'','v4_ref':gate.NATIVE_PREPARE_PIN}
            env=dict(CTX,GITHUB_REF='refs/heads/production',GITHUB_EVENT_NAME='workflow_dispatch',GITHUB_EVENT_PATH=str(p))
            with patch.dict(os.environ,env,clear=True):
                p.write_text(json.dumps({'inputs':valid}))
                gate.require_native_prepare_context()
                p.write_text(json.dumps({'inputs':dict(valid,v4_ref=gate.NATIVE_REPLAY_PIN)}))
                gate.require_native_prepare_context()
                for change in ({'mode':'research'},{'focus_file':'anything'},{'v4_ref':'a'*40}):
                    p.write_text(json.dumps({'inputs':dict(valid,**change)}))
                    with self.assertRaisesRegex(ValueError,'exact reviewed nonfocused'):
                        gate.require_native_prepare_context()
                p.write_text(json.dumps({'inputs':valid}))
                with patch.dict(os.environ,{'GITHUB_EVENT_NAME':'push'}):
                    with self.assertRaisesRegex(ValueError,'explicit protected prepare'):
                        gate.require_native_prepare_context()

    def test_native_transport_floor_does_not_change_paid_mode(self):
        text=(Path(__file__).parents[1]/'.github/workflows/gb2-research.yml').read_text()
        cpu=text.split('      - name: CPU evidence preparation',1)[1].split('      - name: Check remaining authorized rental budget',1)[0]
        self.assertIn('min_transport=6',cpu)
        self.assertIn('if [ "$NATIVE_PREPARE" = true ]; then',cpu)
        self.assertIn('min_transport=1',cpu)
        self.assertIn("inputs.mode == 'prepare' && inputs.focus_file == '' && (inputs.v4_ref == '"+gate.NATIVE_PREPARE_PIN+"' || inputs.v4_ref == '"+gate.NATIVE_REPLAY_PIN+"')",cpu)
        self.assertIn('--min-prepared "$min_transport" --transport-only',cpu)
        rent=text.split('      - name: Rent the card',1)[1].split('      - name: GB2 uses it',1)[0]
        self.assertIn("steps.readiness.outcome == 'success'",rent)
        self.assertNotIn('native_readiness',rent)

    def test_native_replay_uses_exact_merged_state_and_no_generic_fallback(self):
        text=(Path(__file__).parents[1]/'.github/workflows/gb2-research.yml').read_text()
        cpu=text.split('      - name: CPU evidence preparation',1)[1].split('      - name: Check remaining authorized rental budget',1)[0]
        self.assertIn('ledger_args=(--prior /prior)',cpu)
        self.assertIn('ledger_args=(--state /native-inputs/merged.json)',cpu)
        self.assertIn('native_args=(--native-only --effective-ledger-output /native-inputs/ledger.json --connector-envelope /native-inputs/rebound-envelope.json)',cpu)
        self.assertIn('native_replay_input.py',cpu)
        self.assertIn('--expect-merged d441e9426ddf3850eae5e028229be906720550a04ba2e8b99e64db54d5a98371',cpu)
        self.assertIn('NO_NATIVE_SCOPED_BODIES_HOLD',cpu)
        self.assertIn('native_scoped_association_count',cpu)
        self.assertIn('"${ledger_args[@]}"',cpu)

    def test_exact_successor_replays_authenticated_original_before_transport(self):
        text=(Path(__file__).parents[1]/'.github/workflows/gb2-research.yml').read_text()
        auth=text.split('      - name: Authenticate exact original native free run',1)[1].split('      - name: Consume authenticated original native work',1)[0]
        intake=text.split('      - name: Consume authenticated original native work',1)[1].split('      - name: Persist exact hash-only original work receipt',1)[0]
        persist=text.split('      - name: Persist exact hash-only original work receipt',1)[1].split('      - name: CPU evidence preparation',1)[0]
        cpu=text.split('      - name: CPU evidence preparation',1)[1].split('      - name: Export bounded unscoped',1)[0]
        self.assertIn("inputs.mode == 'prepare' && inputs.focus_file == '' && inputs.v4_ref == '"+gate.NATIVE_REPLAY_PIN+"'",auth)
        self.assertIn('GITHUB_TOKEN:',auth)
        self.assertNotIn('docker run',auth)
        self.assertIn('--run-id 51910002967 --attempt 1',auth)
        self.assertIn('--approved-producer-sha 70f576278ebde0ad0138f03678efbbcae5cb1e2f',auth)
        self.assertIn('test "$id" = 17868948686',text)
        self.assertNotIn('GITHUB_TOKEN',cpu)
        self.assertIn('docker run --rm --network none',cpu)
        self.assertIn('--expect-effective-fingerprint 8c30ec3573e16aca5205cf7759ca48d0bce9eaab2bc0800151a9cea8ec410228',intake)
        self.assertIn('--positive-work-out /native-inputs/replayed/positive-work.json',intake)
        self.assertLess(intake.index('native_public_replay_runner.py'),intake.index('native_positive_consumer.py'))
        self.assertLess(text.index('      - name: Persist exact hash-only original work receipt'),text.index('python3 research_preflight.py'))
        self.assertIn('ledger_args=(--state /native-inputs/replayed/state-after-intake.json)',cpu)
        self.assertNotIn('ledger_args=(--state /native-inputs/replayed/ledger.json)',cpu)
        exact="inputs.mode == 'prepare' && inputs.focus_file == '' && inputs.v4_ref == '"+gate.NATIVE_REPLAY_PIN+"'"
        for step in (intake,persist):
            self.assertIn(exact,step)
            self.assertNotIn('GITHUB_TOKEN',step)
            self.assertNotIn('RUNPOD_API_KEY',step)
        self.assertIn('--receipt /native-inputs/replayed/positive-consumption-receipt.json',intake)
        self.assertIn('0b23b8c3d097e8a54aa03eb49abd439b67ca9f401a395b1d615cb6e12a32a819',intake)
        self.assertIn('0b23b8c3d097e8a54aa03eb49abd439b67ca9f401a395b1d615cb6e12a32a819',cpu)
        self.assertIn('path: ${{ runner.temp }}/gb2/out/native-positive-consumption-summary.json',persist)
        self.assertIn('name: gb2-native-positive-consumption-${{ github.run_attempt }}',persist)
        self.assertIn('if-no-files-found: error',persist)
        self.assertIn('retention-days: 90',persist)
        self.assertNotIn('private-intake.json',persist)
        self.assertNotIn('positive-work.json',persist)
        self.assertNotIn('state-after-intake.json',persist)
        self.assertIn('native_args=(--native-only --effective-ledger-output /native-inputs/ledger.json)',cpu)
        self.assertNotIn('gb2-native-origin',text[text.index('      - name: Every receipt'):])

    def test_native_only_review_refuses_broad_or_unscoped_packet(self):
        b=bundle(1)
        name=b['candidates'][0]['name']
        with self.assertRaisesRegex(ValueError,'decisive-only'):
            gate.require_native_only_bundle(b)
        b['native_only']=True
        b['candidates'][0]['native_decisive_task']={'task_id':'test-only','scope_status':'EXACT_RETAINED_FRAME_HYPOTHESIS'}
        b['native_decisive_source_tasks']=[{'candidate':name,'task_id':'test-only'}]
        b['queries']=[dict(b['candidates'][0]['queries'][0],candidates=[name])]
        gate.require_native_only_bundle(b)
        broad=copy.deepcopy(b);broad['candidates'][0]['queries']*=2
        with self.assertRaisesRegex(ValueError,'ordinary query'):
            gate.require_native_only_bundle(broad)
        unscoped=copy.deepcopy(b);unscoped['candidates'][0]['native_decisive_task']['scope_status']='UNSCOPED_SOURCE_TRANSPORT_ONLY'
        with self.assertRaisesRegex(ValueError,'lacks native retained'):
            gate.require_native_only_bundle(unscoped)
        missing=copy.deepcopy(b);missing['question_screen_receipts']=[]
        with self.assertRaisesRegex(ValueError,'no exact scoped native'):
            gate.require_native_only_bundle(missing)

    def test_constraint_only_native_review_and_workflow_routing(self):
        import subprocess,sys,textwrap
        b=bundle(1);name=b['candidates'][0]['name'];b['native_only']=True
        c=b['candidates'][0];c['native_decisive_task']={'task_id':'test-only','scope_status':'RETAINED_CONSTRAINT_CONTEXT_HYPOTHESIS'}
        b['native_decisive_source_tasks']=[{'candidate':name,'task_id':'test-only','status':'RETAINED_DIRECT_TRANSPORT'}]
        for q in (c['queries'][0],b['question_screen_receipts'][0]):q['decision_target']='dimension_legality'
        b['queries']=[dict(c['queries'][0],candidates=[name])]
        gate.require_native_only_bundle(b)
        for bad_status,bad_target in (('SCOPED_QUESTION_TRANSPORT','dimension_legality'),('RETAINED_DIRECT_TRANSPORT','dimension_unit_margin')):
            bad=copy.deepcopy(b);bad['native_decisive_source_tasks'][0]['status']=bad_status
            bad['candidates'][0]['queries'][0]['decision_target']=bad['question_screen_receipts'][0]['decision_target']=bad_target
            bad['queries']=[dict(bad['candidates'][0]['queries'][0],candidates=[name])]
            with self.assertRaisesRegex(ValueError,'lacks native retained'):gate.require_native_only_bundle(bad)
        workflow=(Path(__file__).parents[1]/'.github/workflows/gb2-research.yml').read_text()
        body=lambda tag:textwrap.dedent(workflow.split("<<'"+tag+"'\n",1)[1].split('          '+tag,1)[0])
        b.update(query_count=1,attempted_queries=1,prepared_candidate_count=1,question_screened_candidate_count=1,
                 decision_evidence_readiness='NOT_VERIFIED',authority='fixture',retrieval_errors=[])
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp);bundle_path=p/'bundle.json';summary_path=p/'summary.json';frame=p/'frame.json';out=p/'out.txt'
            bundle_path.write_text(json.dumps(b));frame.write_text(json.dumps({'protocol':'gb2_native_framing_request_v1',
                'authority':'FRAMING_HYPOTHESIS_ONLY_NOT_SOURCE_ADMISSION','commercial_qualification':False,'rental_authorized':False,
                'paid_ready':0,'ledger_fingerprint':b['ledger_fingerprint'],'tasks':[]}))
            subprocess.run([sys.executable,'-c',body('PYSUMMARY'),str(bundle_path),str(summary_path)],check=True)
            summary=json.loads(summary_path.read_text())
            self.assertEqual(summary['native_scoped_association_count'],0)
            self.assertEqual(summary['native_constraint_association_count'],1)
            self.assertEqual(summary['native_acquisition_status'],'CONSTRAINT_REVIEW_INPUTS_PRESENT')
            subprocess.run([sys.executable,'-c',body('PYROUTE'),str(summary_path),str(frame)],check=True,
                           env=dict(os.environ,GITHUB_OUTPUT=str(out)))
            self.assertIn('native_scoped=true',out.read_text())
            self.assertIn('native_frame_count=0',out.read_text())

    def test_native_framing_public_artifact_has_no_source_excerpts(self):
        spec=importlib.util.spec_from_file_location('native_frame_public',Path(__file__).with_name('gb2-native-frame-public.py'))
        mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod)
        quote='controlled confidential fixture raw excerpt should never be public'
        source={'url':'https://example.org/pricing','kind':'web','body_sha256':'b'*64,'excerpt':quote}
        task={'candidate':'fixture_candidate','task_id':'a'*24,'request_fingerprint':'c'*64,
              'question':'Which operator buyer and unit are indicated?','sources':[source]}
        task['id']=gate.fingerprint(task)
        req={'protocol':mod.REQUEST,'authority':'FRAMING_HYPOTHESIS_ONLY_NOT_SOURCE_ADMISSION',
             'ledger_fingerprint':'d'*64,'catalog_fingerprint':'e'*64,'bundle_fingerprint':'f'*64,
             'tasks':[task],'instruction':'fixture','commercial_qualification':False,'rental_authorized':False,'paid_ready':0}
        result=mod.public_packet(req,CTX,'2026-12-26T00:00:00Z')
        self.assertNotIn(quote,json.dumps(result))
        self.assertNotIn('excerpt',result['tasks'][0]['sources'][0])
        self.assertEqual(result['private_request_fingerprint'],gate.fingerprint(req))
        self.assertEqual(result['tasks'][0]['id'],task['id'])
        index=result['tasks'][0]['sources'][0]['quote_window_index']
        self.assertTrue(gate.quote_matches_index({'quote_window_indexes':{'b'*64:index}},
                                                 {'text_sha256':'b'*64},quote))
        self.assertFalse(gate.quote_matches_index({'quote_window_indexes':{'b'*64:index}},
                                                  {'text_sha256':'b'*64},'another invented relevant quote'))
        for url in ('https://user:pass@example.org/pricing','https://example.org/pricing?token=abc',
                    'https://example.org/pricing#private','http://example.org/pricing','https://internal.local/pricing'):
            changed=copy.deepcopy(req);t=changed['tasks'][0];t['sources'][0]['url']=url
            t['id']=gate.fingerprint({k:v for k,v in t.items() if k!='id'})
            with self.assertRaises(ValueError):mod.public_packet(changed,CTX,'2026-12-26T00:00:00Z')
        changed=copy.deepcopy(req);changed['tasks'][0]['sources'][0]['excerpt']='Tampered fixture excerpt'
        with self.assertRaises(ValueError):mod.public_packet(changed,CTX,'2026-12-26T00:00:00Z')
        workflow=(Path(__file__).parents[1]/'.github/workflows/gb2-research.yml').read_text()
        self.assertIn('python3 scripts/gb2-native-frame-public.py "$frame/request.json" "$frame/public/request.json"',workflow)
        self.assertIn('path: ${{ runner.temp }}/gb2-native-framing-request/public/request.json',workflow)
        self.assertNotIn('path: ${{ runner.temp }}/gb2-native-framing-request/request.json',workflow)

    def test_native_unscoped_transport_has_free_framing_hold_not_generic_review(self):
        text=(Path(__file__).parents[1]/'.github/workflows/gb2-research.yml').read_text()
        self.assertIn('UNSCOPED_FRAMING_REQUEST_ONLY',text)
        self.assertIn('python3 native_frame_packet.py',text)
        self.assertIn('gb2-native-framing-request',text)
        self.assertIn("steps.cpu_preflight.outputs.native_scoped != 'false'",text)
        self.assertIn("steps.cpu_preflight.outputs.native_scoped == 'true'",text)
        self.assertIn('python3 native_review_outcomes.py',text)
        self.assertIn('steps.native_readiness.outcome == \'success\'',text)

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


# Controlled native replay authentication tests exercise the actual protected
# implementation with fake fetch/download only. No live review or run authority.
import hashlib
import io
import zipfile
from datetime import datetime, timezone, timedelta

def _load_replay_module(name,filename):
    spec=importlib.util.spec_from_file_location(name,Path(__file__).with_name(filename))
    module=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

auth=_load_replay_module('gb2_native_replay_origin','gb2-native-replay-origin.py')
frame_export=_load_replay_module('gb2_native_frame_public','gb2-native-frame-public.py')

RUN=123456789  # synthetic GitHub run ID only
SHA='a'*40  # controlled only; no approved or deployed producer claim
REPLAY_CTX={'GITHUB_RUN_ID':str(RUN),'GITHUB_RUN_ATTEMPT':'1','GITHUB_SHA':SHA}
START='2026-12-26T05:04:38Z';ISSUED='2026-12-26T05:06:00Z';CREATED='2026-12-26T05:07:00Z';REVIEWED='2026-12-26T05:08:00Z';END='2026-12-26T05:12:01Z'
NOW=datetime(2026,12,26,6,20,tzinfo=timezone.utc)

def archive(files):
    stream=io.BytesIO()
    with zipfile.ZipFile(stream,'w',compression=zipfile.ZIP_DEFLATED) as z:
        for name,value in files.items():z.writestr(name,json.dumps(value))
    return stream.getvalue()

def comment(body,cid):
    return {'id':cid,'user':{'id':gate.APPROVED_CODEX_ID},'body':json.dumps(body),
           'issue_url':f'https://api.github.com/repos/{gate.REVIEW_REPO}/issues/{gate.REVIEW_ISSUE}',
           'created_at':REVIEWED,'updated_at':REVIEWED}

class NativeReplayAuthenticationTests(unittest.TestCase):
    def setUp(self):
        prepared=bundle(1)
        self.request=gate.review_request(prepared,REPLAY_CTX,ISSUED)
        responses=[]
        for batch in gate.build_batches(prepared):
            ds=[]
            for item in gate.with_controls(batch):
                control=next((x[-1] for x in gate.CONTROLS if x[0]==item['id']),None)
                decision=control or 'INSUFFICIENT'
                ds.append({'id':item['id'],'decision':decision,'quote':item['excerpts'][0] if decision!='INSUFFICIENT' else '',
                           'reason':'Controlled exact transport only; no commercial finding.'})
            responses.append({'decisions':ds})
        self.body={'protocol':gate.REVIEW_PROTOCOL,'context':REPLAY_CTX,'bundle_fingerprint':gate.fingerprint(prepared),
                   'request_fingerprint':gate.fingerprint(self.request),'responses':responses}
        self.source_comment=comment(self.body,42)
        response,identity=gate.comment_response(self.source_comment,self.request)
        receipt=gate.external_receipt(prepared,self.request,response,identity,REPLAY_CTX)
        admitted,count=gate.validate_receipt(prepared,receipt,REPLAY_CTX,enforce_minimum=False)
        self.summary=gate.native_prepare_summary(prepared,receipt,admitted,count)
        catalog='a'*64
        self.disposition={'protocol':'gb2_native_reviewed_disposition_summary_v1','authority':'HASH_ONLY_REPLAY_LINK_NOT_QUALIFICATION',
                          'starting_ledger_sha256':prepared['ledger_fingerprint'],'catalog_sha256':catalog,'compact_private_sha256':'c'*64,
                          'source_request_fingerprint':gate.fingerprint(self.request),'source_response_fingerprint':gate.fingerprint(self.body),
                          'source_summary_fingerprint':gate.fingerprint(self.summary),'commercial_qualification':False,'rental_authorized':False,'paid_ready':0}
        q='Controlled synthetic independent operator receives delivery request.'
        item={'candidate':'fixture','task_id':'d'*24,'request_fingerprint':'e'*64,'question':'What unit is being sold?',
              'sources':[{'url':'https://example.org/fixture','kind':'web','body_sha256':hashlib.sha256(q.encode()).hexdigest(),'excerpt':q}]}
        original={'protocol':frame_export.REQUEST,'authority':'FRAMING_HYPOTHESIS_ONLY_NOT_SOURCE_ADMISSION',
                  'ledger_fingerprint':prepared['ledger_fingerprint'],'catalog_fingerprint':catalog,'bundle_fingerprint':gate.fingerprint(prepared),
                  'tasks':[dict(item,id=gate.fingerprint(item))],'instruction':'Controlled fixture only.',
                  'commercial_qualification':False,'rental_authorized':False,'paid_ready':0}
        self.frame=frame_export.public_packet(original,REPLAY_CTX,ISSUED)
        self.frame_body={'protocol':auth.FRAME_EXTERNAL,'context':REPLAY_CTX,'public_request_fingerprint':gate.fingerprint(self.frame),
                         'response':{'protocol':frame_export.RESPONSE,'request_fingerprint':self.frame['private_request_fingerprint'],
                                     'decisions':[{'id':original['tasks'][0]['id'],'decision':'INSUFFICIENT','frame':None,'quotes':[],'reason':'Fixture only.'}]}}
        self.frame_comment=comment(self.frame_body,43)
        self.pre={'native_only':True,'ledger_fingerprint':prepared['ledger_fingerprint'],'native_scoped_association_count':1,
                  'native_constraint_association_count':0,'native_frame_request_count':1}
        self.run={'id':RUN,'run_attempt':1,'head_sha':SHA,'head_branch':'production','event':'workflow_dispatch','workflow_id':auth.WORKFLOW_ID,
                  'path':auth.WORKFLOW,'repository':{'id':auth.REPO_ID},'head_repository':{'id':auth.REPO_ID},'status':'completed',
                  'conclusion':'success','run_started_at':START,'updated_at':END}
        steps=['CPU evidence preparation before any GPU is rented','Every receipt, failures included',
               'Native CPU-only independent source review (no rental authority)','Native CPU-only reassert real independent source receipt',
               'Prepare native selected tasks from exact protected originals (CPU only)','Export bounded unscoped native framing request (free hypothesis only)']
        self.job={'name':'GB2 on a self-hosted model','run_id':RUN,'run_attempt':1,'head_sha':SHA,'status':'completed',
                  'steps':[{'name':s,'conclusion':'success'} for s in steps]+[{'name':s,'conclusion':'skipped'} for s in ('Rent the card','GB2 uses it','Give the card back')]}
        self.calls=[];self.comments=[self.source_comment,self.frame_comment];self.direct={42:self.source_comment,43:self.frame_comment}
        self.refresh()

    def refresh(self):
        self.archives={1:archive({'preflight-summary.json':self.pre,'independent-preflight-summary.json':self.summary,
                                  'native-reviewed-disposition-summary.json':self.disposition}),
                       2:archive({'request.json':self.request}),3:archive({'request.json':self.frame})}
        self.artifacts=[]
        for ident,name in ((1,auth.RECEIPTS),(2,auth.SOURCE),(3,auth.FRAME)):
            raw=self.archives[ident]
            self.artifacts.append({'id':ident,'name':name,'size_in_bytes':len(raw),'expired':False,'created_at':CREATED,
                                   'expires_at':'2027-01-02T05:07:00Z','digest':'sha256:'+hashlib.sha256(raw).hexdigest(),
                                   'workflow_run':{'id':RUN,'repository_id':auth.REPO_ID,'head_repository_id':auth.REPO_ID,'head_branch':'production','head_sha':SHA}})

    def fetch(self,path,token):
        self.assertEqual(token,'fixture-only')
        if path==f'{auth.ROOT}/actions/runs/{RUN}':return self.run
        if '/attempts/1/jobs?' in path:return {'jobs':[self.job],'total_count':1}
        if 'artifacts?' in path:return {'artifacts':self.artifacts,'total_count':len(self.artifacts)}
        if 'comments?' in path:return self.comments
        if '/issues/comments/' in path:return self.direct[int(path.rsplit('/',1)[1])]
        raise AssertionError(path)

    def download(self,ident,token):
        self.assertEqual(token,'fixture-only');self.calls.append(ident)
        return self.archives[ident]

    def run_auth(self):
        return auth.authenticate(gate,RUN,1,SHA,'fixture-only',fetch=self.fetch,download=self.download,now=NOW)

    def test_both_exact_lanes_bound_and_each_archive_only_once(self):
        result=self.run_auth()
        self.assertEqual(result['source']['response'],self.body)
        self.assertIs(result['source']['summary']['rental_authorized'],False)
        self.assertEqual(result['source']['summary']['paid_ready'],0)
        self.assertEqual(result['frame']['response'],self.frame_body['response'])
        self.assertEqual(result['frame']['origin']['artifact_id'],3)
        self.assertEqual(result['frame']['origin']['review_comment_id'],43)
        self.assertEqual(self.calls,[1,2,3])

    def test_malformed_run_or_paid_execution_cannot_replay(self):
        for field,value in [('head_sha','b'*40),('run_attempt',2),('head_branch','other'),('workflow_id',1),('status','in_progress'),('event','push')]:
            with self.subTest(field=field):
                self.setUp();self.run[field]=value
                with self.assertRaises(ValueError):self.run_auth()
        self.setUp();next(s for s in self.job['steps'] if s['name']=='Rent the card')['conclusion']='success'
        with self.assertRaises(ValueError):self.run_auth()

    def test_unbound_archive_digest_duplicate_stale_missing_lane(self):
        for kind in ('digest','duplicate','foreign','attempt','missing','expired','expired-time'):
            with self.subTest(kind=kind):
                self.setUp()
                if kind=='digest':self.archives[3]+=b'corruption'
                if kind=='duplicate':self.artifacts.append(copy.deepcopy(self.artifacts[2]))
                if kind=='foreign':self.artifacts[1]['workflow_run']['head_sha']='b'*40
                if kind=='attempt':self.artifacts[2]['created_at']='2026-12-26T05:00:00Z'
                if kind=='missing':self.artifacts.remove(self.artifacts[2])
                if kind=='expired':self.artifacts[2]['expired']=True
                if kind=='expired-time':self.artifacts[2]['expires_at']='2026-12-26T06:00:00Z'
                with self.assertRaises(ValueError):self.run_auth()

    def test_source_and_frame_comments_must_be_unique_actual_unchanged(self):
        for kind in ('duplicate-source','duplicate-frame','edited-frame','wrong-reviewer','wrong-source-reviewer','different-frame-request','changed-original','changed-source-original','missing-frame','missing-source'):
            with self.subTest(kind=kind):
                self.setUp()
                if kind=='duplicate-source':self.comments.append(dict(self.source_comment,id=44))
                if kind=='duplicate-frame':self.comments.append(dict(self.frame_comment,id=44))
                if kind=='edited-frame':self.frame_comment['updated_at']=END
                if kind=='wrong-reviewer':self.frame_comment['user']['id']=100
                if kind=='wrong-source-reviewer':self.source_comment['user']['id']=100
                if kind=='different-frame-request':
                    body=copy.deepcopy(self.frame_body);body['public_request_fingerprint']='d'*64;self.frame_comment['body']=json.dumps(body)
                if kind=='changed-original':self.direct[43]=dict(self.frame_comment,updated_at=END)
                if kind=='changed-source-original':self.direct[42]=dict(self.source_comment,updated_at=END)
                if kind=='missing-frame':self.comments=[self.source_comment]
                if kind=='missing-source':self.comments=[self.frame_comment]
                with self.assertRaises(ValueError):self.run_auth()

    def test_cross_lane_catalog_and_original_summary_refused(self):
        for key,value in [('catalog_sha256','f'*64),('source_summary_fingerprint','f'*64),('starting_ledger_sha256','f'*64)]:
            with self.subTest(key=key):
                self.setUp();self.disposition[key]=value;self.refresh()
                with self.assertRaises(ValueError):self.run_auth()

    def test_exact_run_and_artifact_expiry_refused(self):
        for when in (NOW + timedelta(days=8), datetime(2026,12,26,5,11,tzinfo=timezone.utc)):
            with self.subTest(when=when), self.assertRaisesRegex(ValueError,'run replay window'):
                auth.authenticate(gate,RUN,1,SHA,'fixture-only',fetch=self.fetch,download=self.download,now=when)

    def test_each_required_native_step_must_succeed(self):
        for name in ('CPU evidence preparation before any GPU is rented','Every receipt, failures included',
                     'Native CPU-only independent source review (no rental authority)',
                     'Native CPU-only reassert real independent source receipt',
                     'Prepare native selected tasks from exact protected originals (CPU only)',
                     'Export bounded unscoped native framing request (free hypothesis only)'):
            with self.subTest(name=name):
                self.setUp()
                next(s for s in self.job['steps'] if s['name']==name)['conclusion']='skipped'
                with self.assertRaisesRegex(ValueError,'original job step not success'):
                    self.run_auth()

    def test_original_legacy_run_without_native_step_refused(self):
        self.job['steps']=[s for s in self.job['steps'] if not s['name'].startswith('Native CPU-only')]
        with self.assertRaises(ValueError):self.run_auth()


if __name__=='__main__':unittest.main()

