"""PROPOSAL ONLY: run beside gb2-review-gate.py in protected V5, not in V4.

Authenticate an original native CPU-only run, its immutable public artifacts,
and exact independent reviewer comments. Return a private input for the
credential-free V4 scheduling replay. No source admission, rental, API writes,
receipt reconstruction, or authority from this isolated proposal.
The trusted protected coordinator pins an independently approved producer SHA;
do not take that pin from the replay packet, an arbitrary V4 file, or a comment.
"""
import argparse
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import stat
import subprocess
from datetime import datetime, timezone, timedelta
from urllib.parse import urlencode
import zipfile

REPO='Peyday007/V5'
REPO_ID=1338145561
WORKFLOW_ID=466541452
WORKFLOW='.github/workflows/gb2-research.yml'
ROOT=f'/repos/{REPO}'
SOURCE='gb2-codex-review-request'
FRAME='gb2-native-framing-request'
RECEIPTS='gb2-receipts'
FRAME_EXTERNAL='gb2_native_framing_external_review_v1'
MAX_ZIP=48*1024*1024
MAX_REQUEST=46*1024*1024
MAX_SUMMARY=1024*1024
MAX_FRAME=4*1024*1024
MAX_COMMENTS=5
WINDOW=timedelta(days=7)

def require(ok,msg):
    if not ok:raise ValueError(msg)

def hash64(v):return isinstance(v,str) and bool(re.fullmatch(r'[a-f0-9]{64}',v))
def sha40(v):return isinstance(v,str) and bool(re.fullmatch(r'[a-f0-9]{40}',v))
def positive(v):return type(v) is int and v>0
def stamp(s):return datetime.strptime(s,'%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
def fingerprint(gate,x):return gate.fingerprint(x)

def run_context(run,run_id,attempt,producer):
    require(positive(run_id) and positive(attempt) and sha40(producer),'explicit original approved producer/run/attempt required')
    require(run.get('id')==run_id and run.get('run_attempt')==attempt and run.get('head_sha')==producer
            and run.get('head_branch')=='production' and run.get('event')=='workflow_dispatch'
            and run.get('workflow_id')==WORKFLOW_ID and run.get('path')==WORKFLOW
            and (run.get('repository') or {}).get('id')==REPO_ID
            and (run.get('head_repository') or {}).get('id')==REPO_ID
            and run.get('status')=='completed' and run.get('conclusion') in ('success','failure'),
            'not exact completed canonical protected native producer')
    start,end=stamp(run['run_started_at']),stamp(run['updated_at'])
    require(start<=end,'invalid original run window')
    return {'GITHUB_RUN_ID':str(run_id),'GITHUB_RUN_ATTEMPT':str(attempt),'GITHUB_SHA':producer},start,end

def _list(fetch,token,path,field,*,limit=100):
    result=fetch(path,token);rows=result.get(field)
    require(isinstance(rows,list) and type(result.get('total_count')) is int
            and result['total_count']==len(rows) and len(rows)<=limit,
            'missing or unbounded original GitHub collection')
    return rows

def successful_steps(fetch,token,run_id,attempt,producer):
    rows=_list(fetch,token,f'{ROOT}/actions/runs/{run_id}/attempts/{attempt}/jobs?per_page=100','jobs')
    matches=[j for j in rows if j.get('name')=='GB2 on a self-hosted model']
    require(len(matches)==1,'missing unique original native session job')
    j=matches[0]
    require(j.get('run_id')==run_id and j.get('run_attempt')==attempt and j.get('head_sha')==producer
            and j.get('status')=='completed','foreign original job')
    steps=j.get('steps');require(isinstance(steps,list),'missing original job steps')
    index={s['name']:s.get('conclusion') for s in steps}
    def exact(name,value):
        require(sum(s.get('name')==name for s in steps)==1 and index.get(name)==value,'original job step not '+value+': '+name)
    for name in ('CPU evidence preparation before any GPU is rented','Every receipt, failures included'):exact(name,'success')
    for name in ('Rent the card','GB2 uses it','Give the card back'):exact(name,'skipped')
    # Require actual native branch success, not only a workflow name or test.
    return exact

def artifact_index(fetch,token,run_id,producer,start,end,now):
    rows=_list(fetch,token,f'{ROOT}/actions/runs/{run_id}/artifacts?per_page=100','artifacts')
    index={}
    for r in rows:
        name=r.get('name')
        if name not in (SOURCE,FRAME,RECEIPTS):continue
        require(name not in index and positive(r.get('id')) and r.get('expired') is False
                and positive(r.get('size_in_bytes')) and r['size_in_bytes']<=MAX_ZIP,
                'ambiguous, expired or unbounded original artifact')
        meta=r.get('workflow_run') or {}
        require(meta.get('id')==run_id and meta.get('repository_id')==REPO_ID
                and meta.get('head_repository_id')==REPO_ID and meta.get('head_branch')=='production'
                and meta.get('head_sha')==producer and r.get('digest','').startswith('sha256:')
                and hash64(r['digest'][7:]),'unbound original workflow artifact')
        created=stamp(r['created_at'])
        require(start<=created<=end and created<=now<stamp(r['expires_at']) and now<created+WINDOW,
                'original artifact outside exact attempt or bounded replay window')
        index[name]=r
    return index

def _unique_json(raw):
    def pairs(items):
        d={}
        for k,v in items:
            if k in d:raise ValueError('duplicate JSON field')
            d[k]=v
        return d
    value=json.loads(raw,object_pairs_hook=pairs,parse_constant=lambda _: (_ for _ in ()).throw(ValueError('nonfinite JSON')))
    require(isinstance(value,dict),'expected exact JSON object')
    return value

def original_files(artifact,download,token,limits):
    # Caller downloads exact numeric artifact id from GitHub, never an
    # arbitrary URL from the artifact or the untrusted source review.
    blob=download(artifact['id'],token)
    require(isinstance(blob,bytes) and 0<len(blob)<=MAX_ZIP and
            hashlib.sha256(blob).hexdigest()==artifact['digest'][7:],
            'original artifact archive digest mismatch')
    result={}
    with zipfile.ZipFile(io.BytesIO(blob)) as z:
        infos=z.infolist()
        require(len(infos)<=128 and len({i.filename for i in infos})==len(infos),
                'ambiguous original artifact archive')
        for i in infos:
            if i.filename not in limits:continue
            kind=stat.S_IFMT(i.external_attr>>16)
            require(kind in (0,stat.S_IFREG) and not i.is_dir() and 0<i.file_size<=limits[i.filename],
                    'invalid exact original artifact member')
            with z.open(i) as stream:
                raw=stream.read(limits[i.filename]+1)
            require(len(raw)==i.file_size,'unbounded original JSON member')
            result[i.filename]=_unique_json(raw)
        require(set(result)==set(limits),'missing original artifact file')
    return result

def original_request(request,ctx,ledger,protocol,artifact,start,end,now):
    require(request.get('context')==ctx and request.get('ledger_fingerprint')==ledger
            and request.get('protocol')==protocol and hash64(request.get('bundle_fingerprint')),
            'original request context/ledger mismatch')
    issued=stamp(request['issued_at'])
    require(start<=issued<=stamp(artifact['created_at'])<=end and issued<=now<issued+WINDOW,
            'original request outside replay window')

def frame_comment(gate,record,request):
    if not isinstance(record,dict) or (record.get('user') or {}).get('id')!=gate.APPROVED_CODEX_ID:return None
    if (record.get('issue_url')!=f'https://api.github.com/repos/{gate.REVIEW_REPO}/issues/{gate.REVIEW_ISSUE}'
        or not positive(record.get('id')) or record.get('updated_at')!=record.get('created_at')):return None
    try:
        created=stamp(record['created_at'])
        if created<stamp(request['issued_at']):return None
        body=_unique_json(record['body'])
    except (ValueError,KeyError,TypeError):return None
    if (set(body)!={'protocol','context','public_request_fingerprint','response'}
        or body.get('protocol')!=FRAME_EXTERNAL or body.get('context')!=request['context']
        or body.get('public_request_fingerprint')!=fingerprint(gate,request)
        or not isinstance(body.get('response'),dict)
        or body['response'].get('protocol')!='gb2_native_framing_response_v1'
        or body['response'].get('request_fingerprint')!=request['private_request_fingerprint']):return None
    return body['response'],record['id'],record['created_at']

def authenticate_frame(gate,request,artifact,fetch,token,now):
    require(hash64(request.get('private_request_fingerprint'))
            and request.get('authority')=='PUBLIC_SOURCE_LOCATORS_ONLY_NOT_ADMISSION_OR_RENTAL'
            and request.get('commercial_qualification') is False and request.get('rental_authorized') is False
            and type(request.get('paid_ready')) is int and request['paid_ready']==0,
            'unbound native framing request')
    found=[]
    for page in range(1,MAX_COMMENTS+1):
        path=f'{ROOT}/issues/{gate.REVIEW_ISSUE}/comments?'+urlencode({'since':request['issued_at'],'per_page':100,'page':page})
        rows=fetch(path,token)
        require(isinstance(rows,list) and len(rows)<=100,'unreadable original framing comments')
        found.extend(x for r in rows if (x:=frame_comment(gate,r,request)) is not None)
        if len(rows)<100:break
    else:raise ValueError('unbounded original framing comment search')
    require(len(found)==1,'missing or ambiguous exact independent framing response')
    response,cid,created=found[0]
    require(stamp(created)<=now and stamp(created)<stamp(request['issued_at'])+WINDOW,
            'framing review outside bounded replay window')
    exact=frame_comment(gate,fetch(f'{ROOT}/issues/comments/{cid}',token),request)
    require(exact==found[0],'independent framing comment changed or disappeared')
    ctx=request['context']
    origin={'run_id':ctx['GITHUB_RUN_ID'],'run_attempt':ctx['GITHUB_RUN_ATTEMPT'],'producer_sha':ctx['GITHUB_SHA'],
            'review_comment_id':cid,'reviewer_id':gate.APPROVED_CODEX_ID,'review_issue':gate.REVIEW_ISSUE,'artifact_id':artifact['id']}
    return {'request':request,'response':response,'origin':origin,'reviewed_at':created}

def authenticate_source(gate,request,summary,disposition,fetch,token,end):
    require(summary.get('authority')=='PROTECTED_AUTHENTICATED_NATIVE_CPU_PREPARE_ONLY_NOT_QUALIFICATION_OR_RENTAL'
            and summary.get('gate_mode')=='NATIVE_CPU_PREPARE_ONLY'
            and summary.get('run_context')==request['context']
            and summary.get('bundle_fingerprint')==request['bundle_fingerprint']
            and summary.get('ledger_fingerprint')==request['ledger_fingerprint']
            and summary.get('rental_authorized') is False and type(summary.get('paid_ready')) is int and summary['paid_ready']==0,
            'not original protected native source summary')
    # Reuse exactly the existing original comment matcher and uniqueness
    # search. Receipt and original source bodies remain unavailable here;
    # the original successful protected gate performed literal validation.
    body,identity=gate.wait_review(request,token,wait_seconds=0,fetch=fetch)
    require(identity==summary.get('reviewer_identity') and stamp(identity['created_at'])<=end,
            'original independent source identity differs from protected summary')
    exact=gate.comment_response(fetch(f'{ROOT}/issues/comments/{identity["id"]}',token),request)
    require(exact==(body,identity),'independent source comment changed or disappeared')
    require(disposition.get('protocol')=='gb2_native_reviewed_disposition_summary_v1'
            and disposition.get('authority')=='HASH_ONLY_REPLAY_LINK_NOT_QUALIFICATION'
            and disposition.get('starting_ledger_sha256')==request['ledger_fingerprint']
            and disposition.get('source_request_fingerprint')==fingerprint(gate,request)
            and disposition.get('source_response_fingerprint')==fingerprint(gate,body)
            and disposition.get('source_summary_fingerprint')==fingerprint(gate,summary)
            and hash64(disposition.get('catalog_sha256')) and hash64(disposition.get('compact_private_sha256'))
            and disposition.get('commercial_qualification') is False and disposition.get('rental_authorized') is False
            and type(disposition.get('paid_ready')) is int and disposition['paid_ready']==0,
            'original protected disposition fingerprints mismatch')
    return {'request':request,'response':body,'summary':summary,'disposition':disposition}

def authenticate(gate,run_id,attempt,approved_producer_sha,token,*,fetch,download,now=None):
    now=now or datetime.now(timezone.utc)
    require(now.tzinfo is not None,'timezone-aware original replay clock required')
    require(positive(run_id) and positive(attempt) and sha40(approved_producer_sha),'explicit original approved producer/run/attempt required')
    # One immutable archive read per exact artifact id in this invocation.
    cached={}
    def cached_download(ident,auth):
        if ident not in cached:cached[ident]=download(ident,auth)
        return cached[ident]
    run=fetch(f'{ROOT}/actions/runs/{run_id}',token)
    ctx,start,end=run_context(run,run_id,attempt,approved_producer_sha)
    require(end<=now<end+WINDOW,'original run replay window expired')
    step=successful_steps(fetch,token,run_id,attempt,approved_producer_sha)
    artifacts=artifact_index(fetch,token,run_id,approved_producer_sha,start,end,now)
    require(RECEIPTS in artifacts,'missing original public receipt archive')
    # Read preflight summary alone to determine all expected lanes.
    pre=original_files(artifacts[RECEIPTS],cached_download,token,{'preflight-summary.json':MAX_SUMMARY})['preflight-summary.json']
    ledger=pre.get('ledger_fingerprint');require(pre.get('native_only') is True and hash64(ledger),'not original native-only prepared ledger')
    counts=[pre.get(k) for k in ('native_scoped_association_count','native_constraint_association_count','native_frame_request_count')]
    require(all(type(n) is int and 0<=n<=100000 for n in counts) and counts[2]<=36,'missing exact original native lane counts')
    scoped=bool(counts[0]+counts[1]);frames=counts[2]
    require(scoped or frames,'no original native review lane')
    require((SOURCE in artifacts)==scoped and (FRAME in artifacts)==bool(frames),'missing or unexpected original lane artifact')
    source=frame=None
    if scoped:
        for name in ('Native CPU-only independent source review (no rental authority)','Native CPU-only reassert real independent source receipt','Prepare native selected tasks from exact protected originals (CPU only)'):step(name,'success')
        request=original_files(artifacts[SOURCE],cached_download,token,{'request.json':MAX_REQUEST})['request.json']
        original_request(request,ctx,ledger,gate.REQUEST_PROTOCOL,artifacts[SOURCE],start,end,now)
        summaries=original_files(artifacts[RECEIPTS],cached_download,token,{'independent-preflight-summary.json':MAX_SUMMARY,'native-reviewed-disposition-summary.json':MAX_SUMMARY})
        source=authenticate_source(gate,request,summaries['independent-preflight-summary.json'],summaries['native-reviewed-disposition-summary.json'],fetch,token,end)
    if frames:
        step('Export bounded unscoped native framing request (free hypothesis only)','success')
        request=original_files(artifacts[FRAME],cached_download,token,{'request.json':MAX_FRAME})['request.json']
        original_request(request,ctx,ledger,'gb2_native_framing_public_request_v1',artifacts[FRAME],start,end,now)
        require(isinstance(request.get('tasks'),list) and len(request['tasks'])==frames and hash64(request.get('catalog_fingerprint')),
                'original frame task denominator mismatch')
        frame=authenticate_frame(gate,request,artifacts[FRAME],fetch,token,now)
    if source and frame:
        require(source['request']['bundle_fingerprint']==frame['request']['bundle_fingerprint']
                and source['disposition']['catalog_sha256']==frame['request']['catalog_fingerprint'],
                'original native lanes disagree on bundle/catalog')
    return {'source':source,'frame':frame}

def gh_download(ident,token):
    require(positive(ident) and token,'protected artifact ID/token required')
    # gh handles the authenticated redirect. Never send a token to a URL
    # taken from an untrusted artifact. Child stderr is not exported.
    result=subprocess.run(['gh','api','--method','GET',f'{ROOT}/actions/artifacts/{ident}/zip'],
                          env=dict(os.environ,GH_TOKEN=token),capture_output=True,timeout=90,check=True)
    require(len(result.stdout)<=MAX_ZIP,'unbounded original artifact response')
    return result.stdout

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--run-id',type=int,required=True);parser.add_argument('--attempt',type=int,required=True)
    parser.add_argument('--approved-producer-sha',required=True)
    parser.add_argument('--out',required=True,type=Path);args=parser.parse_args()
    spec=importlib.util.spec_from_file_location('gb2_review_gate',Path(__file__).with_name('gb2-review-gate.py'))
    gate=importlib.util.module_from_spec(spec);spec.loader.exec_module(gate)
    gate.context()  # only the protected production workflow, never V4
    token=os.environ.get('GITHUB_TOKEN')
    require(bool(token),'protected read-only token unavailable')
    value=authenticate(gate,args.run_id,args.attempt,args.approved_producer_sha,token,fetch=gate.github_get,download=gh_download)
    # This public-source/comment packet is still private job input, never
    # upload it or include reviewer quote text in workflow logs.
    fd=os.open(args.out,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
    with os.fdopen(fd,'w') as f:json.dump(value,f,sort_keys=True)
    print('Original native review lanes authenticated; scheduling-only input prepared.')

if __name__=='__main__':
    try:main()
    except (ValueError,KeyError,TypeError,AttributeError,OSError,subprocess.SubprocessError,zipfile.BadZipFile):
        raise SystemExit('Original native review replay refused; no state changes or rental.')
