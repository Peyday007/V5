"""Protected public framing transport: never export native private source excerpts."""
import base64
import importlib.util
import json
import re
import sys
from pathlib import Path
from urllib.parse import urlsplit

_spec=importlib.util.spec_from_file_location("gb2_review_gate",Path(__file__).with_name("gb2-review-gate.py"))
gate=importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(gate)

REQUEST="gb2_native_framing_request_v1"
RESPONSE="gb2_native_framing_response_v1"
PUBLIC="gb2_native_framing_public_request_v1"
AUTHORITY="PUBLIC_SOURCE_LOCATORS_ONLY_NOT_ADMISSION_OR_RENTAL"

def require(condition):
    if not condition:
        raise ValueError("invalid native public framing request")

def ishash(x):
    return isinstance(x,str) and bool(re.fullmatch(r"[a-f0-9]{64}",x))

def public_packet(request,context,issued_at):
    require(set(request)=={'protocol','authority','ledger_fingerprint','catalog_fingerprint','bundle_fingerprint','tasks','instruction','commercial_qualification','rental_authorized','paid_ready'}
            and request["protocol"]==REQUEST and request["authority"]=="FRAMING_HYPOTHESIS_ONLY_NOT_SOURCE_ADMISSION"
            and request["commercial_qualification"] is False and request["rental_authorized"] is False
            and type(request["paid_ready"]) is int and request["paid_ready"]==0
            and all(ishash(request[k]) for k in ("ledger_fingerprint","catalog_fingerprint","bundle_fingerprint")))
    require(set(context)=={"GITHUB_RUN_ID","GITHUB_RUN_ATTEMPT","GITHUB_SHA"}
            and all(isinstance(context[k],str) and re.fullmatch(r"[1-9][0-9]*",context[k]) for k in ("GITHUB_RUN_ID","GITHUB_RUN_ATTEMPT"))
            and isinstance(context["GITHUB_SHA"],str) and bool(re.fullmatch(r"[a-f0-9]{40}",context["GITHUB_SHA"])))
    require(isinstance(request["tasks"],list) and len(request["tasks"])<=36)
    tasks=[];seen=set();total=0
    for t in request["tasks"]:
        require(set(t)=={"id","candidate","task_id","request_fingerprint","question","sources"} and ishash(t["id"])
                and t["id"]==gate.fingerprint({k:v for k,v in t.items() if k!="id"}) and t["id"] not in seen
                and isinstance(t["candidate"],str) and bool(re.fullmatch(r"[a-z][a-z0-9_]{2,63}",t["candidate"]))
                and isinstance(t["task_id"],str) and bool(re.fullmatch(r"[a-f0-9]{24}",t["task_id"]))
                and ishash(t["request_fingerprint"]) and isinstance(t["question"],str) and 1<=len(t["question"])<=500
                and isinstance(t["sources"],list) and 1<=len(t["sources"])<=2)
        seen.add(t["id"]);sources=[]
        for s in t["sources"]:
            require(set(s)=={"url","kind","body_sha256","excerpt"} and s["kind"] in ("web","filing")
                    and ishash(s["body_sha256"]) and isinstance(s["excerpt"],str) and 1<=len(s["excerpt"])<=3300
                    and isinstance(s["url"],str) and len(s["url"])<=2048)
            # Same established protected URL safety plus no query or fragment
            # for this pinned public native-mode source transport.
            gate.public_item({"url":s["url"],"excerpts":[s["excerpt"]]})
            u=urlsplit(s["url"])
            require(u.scheme=="https" and not u.query and not u.fragment)
            raw=gate.quote_window_index(s["excerpt"],s["body_sha256"])
            total+=len(raw);require(total<=gate.MAX_QUOTE_INDEX_BYTES)
            sources.append({"url":s["url"],"kind":s["kind"],"body_sha256":s["body_sha256"],
                            "quote_window_index":base64.b64encode(raw).decode("ascii")})
        tasks.append({**{k:t[k] for k in ("id","candidate","task_id","request_fingerprint","question")},"sources":sources})
    return {"protocol":PUBLIC,"authority":AUTHORITY,"context":context,"issued_at":issued_at,
            "private_request_fingerprint":gate.fingerprint(request),"response_protocol":RESPONSE,
            **{k:request[k] for k in ("ledger_fingerprint","catalog_fingerprint","bundle_fingerprint")},
            "tasks":tasks,"instruction":"Read the exact public URLs independently. For each task, propose one testable operator, payer and unit or INSUFFICIENT. Cite brief literal source quotes (4–25 words) with matching body SHA and URL; quote commitments are diagnostics, not proof. Bind response.request_fingerprint to private_request_fingerprint. No commercial claim or rental authority.",
            "commercial_qualification":False,"rental_authorized":False,"paid_ready":0}

def main():
    try:
        require(len(sys.argv)==3)
        p,dest=map(Path,sys.argv[1:])
        require(p.is_file() and not p.is_symlink() and p.stat().st_size<=1024*1024)
        result=public_packet(json.loads(p.read_bytes()),gate.context(),gate.now())
        with dest.open("x") as f:json.dump(result,f,sort_keys=True)
    except (OSError,ValueError,TypeError,KeyError,AttributeError):
        raise SystemExit("native framing public export refused")

if __name__=="__main__":
    main()
