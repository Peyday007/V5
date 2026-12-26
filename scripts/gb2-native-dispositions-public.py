"""Allowlist public-safe native exact outcome metadata; no V4 imports."""
import hashlib,json,re,sys
from pathlib import Path

def fp(v):return hashlib.sha256(json.dumps(v,sort_keys=True,ensure_ascii=False).encode()).hexdigest()

def require(x):
    if not x:raise ValueError('native disposition public export refused')

def export(root,private,dest):
    roles={k:json.loads((root/(k+'.json')).read_bytes()) for k in ('ledger','source_request','source_summary','private_receipt','bundle')}
    require(private.is_file() and not private.is_symlink() and private.stat().st_size<=1024*1024)
    raw=private.read_bytes();result=json.loads(raw)
    receipt=roles['private_receipt'];request=roles['source_request'];summary=roles['source_summary'];bundle=roles['bundle']
    response={'protocol':'gb2_codex_external_review_v1','context':receipt['context'],'bundle_fingerprint':receipt['bundle_fingerprint'],
              'request_fingerprint':receipt['request_fingerprint'],'responses':receipt['responses']}
    require(result.get('protocol')=='gb2_native_direct_review_outcomes_v1'
            and result.get('authority')=='HASH_ONLY_SCHEDULING_METADATA_REQUIRES_PROTECTED_REAUTHENTICATION'
            and result.get('commercial_qualification') is False and result.get('rental_authorized') is False
            and type(result.get('paid_ready')) is int and result['paid_ready']==0
            and result.get('starting_ledger_sha256')==fp(roles['ledger'])==bundle['ledger_fingerprint']
            and result.get('catalog_sha256')==bundle['native_catalog_fingerprint']
            and result.get('request_sha256')==fp(request)==receipt['request_fingerprint']
            and result.get('response_sha256')==fp(response)==summary['reviewer_identity']['body_fingerprint']
            and result.get('summary_sha256')==fp(summary)
            and summary.get('gate_mode')=='NATIVE_CPU_PREPARE_ONLY' and bundle.get('native_only') is True)
    questions={q['id']:q for batch in request['batches'] for q in batch}
    decisions={d['id']:d['decision'] for batch in receipt['responses'] for d in batch['decisions']}
    records=result['records'];seen=set();counts={"REVIEWED_INSUFFICIENT":0,"REVIEWED_CONSTRAINT_CONTEXT":0}
    for r in records:
        ident=r['question_id'];q=questions.get(ident)
        disposition=r['disposition'];context=disposition=='REVIEWED_CONSTRAINT_CONTEXT'
        expected_status='READABLE_CONSTRAINT_CONTEXT_PENDING_REVIEW' if context else 'READABLE_SCOPED_PENDING_REVIEW'
        require(q is not None and ident not in seen and disposition in counts
                and ((context and q['decision_target']=='dimension_legality' and decisions.get(ident) in ('INSUFFICIENT','ANSWERS_QUESTION','CONTRADICTS_ASSUMPTION'))
                     or (not context and decisions.get(ident)=='INSUFFICIENT'))
                and r['source_sha256']==q['text_sha256'] and r['request_sha256']==fp(request)
                and r['response_sha256']==fp(response) and r['summary_sha256']==fp(summary)
                and r['ledger_sha256']==bundle['ledger_fingerprint'] and r['catalog_sha256']==bundle['native_catalog_fingerprint']
                and r['reviewed_at']==summary['reviewer_identity']['created_at']
                and any(x['candidate']==q['candidate'] and x['url']==q['url'] and x['body_sha256']==q['text_sha256']
                        and x['status']==expected_status for x in bundle.get('native_direct_transport_outcomes',[])))
        expected_origin={'run_id':request['context']['GITHUB_RUN_ID'],'run_attempt':request['context']['GITHUB_RUN_ATTEMPT'],
                         'producer_sha':request['context']['GITHUB_SHA'],'review_comment_id':summary['reviewer_identity']['id'],
                         'reviewer_id':summary['reviewer_identity']['reviewer_id'],'review_issue':summary['reviewer_identity']['issue']}
        require(r['origin']==expected_origin)
        seen.add(ident);counts[disposition]+=1
    # Only aggregate count plus independently computed fingerprints, never
    # emit producer-controlled raw strings, source bodies, URLs or quotes.
    public={'protocol':'gb2_native_reviewed_disposition_summary_v1','authority':'HASH_ONLY_REPLAY_LINK_NOT_QUALIFICATION',
            'direct_insufficient_count':counts['REVIEWED_INSUFFICIENT'],'constraint_context_reviewed_count':counts['REVIEWED_CONSTRAINT_CONTEXT'],'compact_private_sha256':hashlib.sha256(raw).hexdigest(),
            'starting_ledger_sha256':fp(roles['ledger']),'catalog_sha256':bundle['native_catalog_fingerprint'],
            'source_request_fingerprint':fp(request),'source_response_fingerprint':fp(response),'source_summary_fingerprint':fp(summary),
            'commercial_qualification':False,'rental_authorized':False,'paid_ready':0}
    require(isinstance(public['catalog_sha256'],str) and re.fullmatch('[a-f0-9]{64}',public['catalog_sha256']))
    with dest.open('x') as f:json.dump(public,f,sort_keys=True)


if __name__=='__main__':
    try:export(*(Path(x) for x in sys.argv[1:]))
    except (OSError,ValueError,TypeError,KeyError,AttributeError):raise SystemExit('native disposition public export refused')
