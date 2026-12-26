"""Protected, independent public export of native CPU preparation only.

No V4 imports, no credentials, no network. Recompute the complete expected
public object from pinned original inputs and the private result. Never echo
raw producer output or errors; do not interpret the result as qualification.
"""
import hashlib
import json
import re
import sys
from pathlib import Path

ROLES={'ledger':64,'source_request':64,'source_summary':16,'bundle':40,'private_receipt':16}
FLAGS=('reviewer_authenticated','requires_task_review','commercial_qualification','rental_authorized')
COUNTS=('native_scoped','outside_native','selected_source_questions','other_source_questions','free_drafts','proposed','paid_ready')
AUTHORITY='PROTECTED_AUTHENTICATED_NATIVE_CPU_PREPARE_ONLY_NOT_QUALIFICATION_OR_RENTAL'


def require(value):
    if not value:
        raise ValueError('invalid native public export')


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def fp(obj):
    return sha(json.dumps(obj,sort_keys=True,ensure_ascii=False).encode())


def read(path, limit):
    require(path.is_file() and not path.is_symlink() and path.stat().st_size<=limit)
    raw=path.read_bytes()
    require(len(raw)<=limit)
    return json.loads(raw),sha(raw)


def fixed_hash(value):
    require(isinstance(value,str) and re.fullmatch('[0-9a-f]{64}',value))
    return value


def expected(input_dir,output_dir):
    original={}; hashes={}
    for key,mb in ROLES.items():
        original[key],hashes[key]=read(input_dir/(key+'.json'),mb*1024*1024)
    manifest={'protocol':'gb2_cpu_preflight_free_preparation_inputs_v1','artifacts':hashes}
    pin=sha((json.dumps(manifest,sort_keys=True,ensure_ascii=False,allow_nan=False,separators=(',',':'))+'\n').encode())
    result,private_sha=read(output_dir/'native-preparation-private.json',64*1024*1024)
    summary=original['source_summary'];request=original['source_request'];receipt=original['private_receipt']
    bundle=original['bundle'];ledger=original['ledger']
    require(summary['authority']==AUTHORITY and summary['gate_mode']=='NATIVE_CPU_PREPARE_ONLY'
            and summary['rental_authorized'] is False and type(summary['paid_ready']) is int and summary['paid_ready']==0)
    require(result['protocol']=='gb2_cpu_preflight_free_preparation_v1'
            and result['authority']=='CPU_FREE_PREPARATION_STRUCTURE_ONLY_NOT_AUTHENTICATED'
            and result['mode']=='PINNED_NATIVE_PROTECTED_INPUTS_FREE_ONLY'
            and result['hold']=='PROTECTED_COORDINATOR_MUST_ASSERT_REAL_INDEPENDENT_REVIEW'
            and result['missing_original_inputs']==[] and result['manifest_sha256']==pin
            and result['artifact_sha256']==hashes and all(result[k] is False for k in FLAGS)
            and type(result['paid_ready']) is int and result['paid_ready']==0)
    p=result['preparation']; ledger_fp=fp(ledger); bundle_fp=fp(bundle)
    response={'protocol':'gb2_codex_external_review_v1','context':receipt['context'],
              'bundle_fingerprint':receipt['bundle_fingerprint'],
              'request_fingerprint':receipt['request_fingerprint'],'responses':receipt['responses']}
    response_fp=fp(response);request_fp=fp(request)
    require(ledger_fp==bundle['ledger_fingerprint']==summary['ledger_fingerprint']==request['ledger_fingerprint']==p['ledger_fingerprint']
            and bundle_fp==summary['bundle_fingerprint']==request['bundle_fingerprint']==receipt['bundle_fingerprint']==p['bundle_fingerprint']
            and request_fp==receipt['request_fingerprint']==p['source_request_fingerprint']
            and response_fp==receipt['reviewer_identity']['body_fingerprint']==summary['reviewer_identity']['body_fingerprint']
                ==result['source_response_fingerprint']==p['source_response_fingerprint']
            and fp(summary)==p['source_summary_fingerprint'] and p['ledger_sha256']==hashes['ledger']
            and p['protocol']=='gb2_native_exclusive_free_preparation_v1'
            and 'focus_fingerprint' not in p and 'proposals' not in p
            and all(p[k] is False for k in FLAGS))
    ids=[q['id'] for batch in request['batches'] for q in batch
         if not q['id'].startswith('control') and q.get('candidate')!='__CONTROL__']
    selected=p['native_selected_source_question_ids'];other=p['other_source_question_ids']
    require(len(ids)==len(set(ids))==len(selected)+len(other)
            and set(ids)==set(selected+other))
    records=p['records'];outside=p['outside_native'];drafts=p['native_free_drafts']
    require(not set(records)&set(outside) and set(records)|set(outside)==set(ledger['investigations']['candidates'])
            and set(drafts)<=set(records))
    counts=dict(native_scoped=len(records),outside_native=len(outside),
                selected_source_questions=len(selected),other_source_questions=len(other),
                free_drafts=len(drafts),proposed=0,paid_ready=0)
    require(set(counts)==set(p['counts']) and all(type(p['counts'][k]) is int and p['counts'][k]==v for k,v in counts.items()))
    qcount=len(summary['accepted'])
    require(all(type(result[k]) is int and result[k]==qcount for k in ('quote_commitments_checked','actual_body_quotes_checked')))
    native_fp=fp({k:v for k,v in p.items() if k!='native_preparation_fingerprint'})
    require(native_fp==p['native_preparation_fingerprint'])
    return {'protocol':'gb2_native_private_cpu_receipt_v1','authority':'PUBLIC_SAFE_NATIVE_COUNTS_AND_HASHES_ONLY',
            'mode':'prepare','hold':'PROTECTED_REVIEW_ASSERTION_REMAINS_REQUIRED',
            'manifest_sha256':fixed_hash(pin),'artifact_sha256':{k:fixed_hash(v) for k,v in hashes.items()},
            'effective_starting_ledger_fingerprint':fixed_hash(ledger_fp),'bundle_fingerprint':fixed_hash(bundle_fp),
            'source_request_fingerprint':fixed_hash(request_fp),'source_response_fingerprint':fixed_hash(response_fp),
            'source_summary_fingerprint':fixed_hash(fp(summary)),'native_preparation_fingerprint':fixed_hash(native_fp),
            'private_result_sha256':fixed_hash(private_sha),'counts':counts,
            'quote_commitments_checked':qcount,'actual_body_quotes_checked':qcount,
            **{k:False for k in FLAGS},'paid_ready':0}


def export(input_dir,output_dir,destination):
    target=expected(input_dir,output_dir)
    got,_=read(output_dir/'runner-stdout.json',16384)
    # JSON comparison via canonical encoding also rejects booleans vs integers.
    require(json.dumps(got,sort_keys=True)==json.dumps(target,sort_keys=True))
    with destination.open('x') as out:
        json.dump(target,out,sort_keys=True);out.write('\n')


if __name__=='__main__':
    try:
        require(len(sys.argv)==4)
        export(*(Path(arg) for arg in sys.argv[1:]))
    except (OSError,ValueError,TypeError,KeyError,AttributeError,OverflowError,RecursionError):
        print('Native CPU public export refused.',file=sys.stderr)
        sys.exit(1)
