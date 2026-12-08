#!/usr/bin/env python3
"""Single opt-in local pilot entry for the frozen D3 + V2 Agent-assisted workflow.
No collection, import, release, network model or implicit visual judgement.
Resume the same run rather than creating a new one for each stage.
"""
from pathlib import Path
from types import SimpleNamespace as NS
from PIL import Image
import argparse,hashlib,json,math,sys,time
from contextlib import ExitStack
import detail_candidate as dc
import copy_workflow as cw
import copy_repeat_review as rr
import copy_layout_v2 as v
import segment_lab as sl
import detail_pilot_support as support

VERSION="detail-pilot-0.1"
LAB=dc.LAB;BASE=cw.BASE
RESERVED={support.LOCK.casefold(),support.SEG_LOCK.casefold(),"pilot","pilot-events","candidate-locks","pilot-reliability-tests","_pilot-ocr-cache-v1","_detail-ocr-cache-v1"}
BATCH_LOCK_PREFIX="_pilot-batch-lock-"
def reserved_run(run):return run.casefold() in RESERVED or run.casefold().startswith(BATCH_LOCK_PREFIX)
def batch_lock_id(runs):return BATCH_LOCK_PREFIX+hashlib.sha256(json.dumps(sorted(x.casefold() for x in runs),separators=(",",":")).encode()).hexdigest()
def rel(p):return str(Path(p).resolve().relative_to(dc.ROOT))
def windows(row,p):
    dest=p/"provider-windows";dest.mkdir(exist_ok=True)
    src=Path(row["source"])
    with Image.open(src) as x:im=x.convert("RGB")
    h=im.height;step=2450;length=3000
    starts=list(range(0,max(1,h-length+1),step));last=max(0,h-length)
    if starts[-1]!=last:starts.append(last)
    result=[]
    for i,y in enumerate(starts,1):
        end=min(h,y+length);f=dest/f"window-{i:02}.jpg"
        if not f.exists():sl.annotated(im,y,end,f,scale=.8)
        result.append({"y0":y,"y1":end,"path":rel(f),"sha256":dc.sha(f)})
    if dc.sha(src)!=row["source_sha256"]:raise ValueError("Source changed")
    return result
def request(run,row):
    loc=LAB/run;p=loc/row["product_id"]
    a=dc.read(p/"A-baseline.json")
    if a["source_sha256"]!=row["source_sha256"] or a.get("features_sha256")!=dc.sha(p/"features.npz") or a.get("overview_sha256")!=dc.sha(p/"overview.jpg"):raise ValueError("Preparation identity changed")
    template={"schema":1,"provider":"","samples":[{"product_id":row["product_id"],"source_sha256":row["source_sha256"],"anchors":[]}]}
    dc.ensure_json(loc/"segmentation-proposal-template.json",template)
    r={"version":VERSION,"run":run,"product_id":row["product_id"],"source_sha256":row["source_sha256"],"width":row["width"],"height":row["height"],"overview":rel(p/"overview.jpg"),"windows":windows(row,p),"expected_proposal":rel(loc/"D2-agent-proposals.json"),"provider_status":"required"}
    dc.ensure_json(loc/"segmentation-request.json",r)
    return r
def row_for(run):
    j=dc.read(LAB/run/"cohort.json")
    if len(j["development"])!=1:raise ValueError("Use a dedicated single-source pilot run")
    r=j["development"][0]
    if dc.sha(Path(r["source"]))!=r["source_sha256"]:raise ValueError("Source changed")
    return r
def bound(run,row):
    r=dc.read(LAB/run/"segmentation-request.json")
    if r["version"]!=VERSION or r["source_sha256"]!=row["source_sha256"] or r["product_id"]!=row["product_id"] or (r["width"],r["height"])!=(row["width"],row["height"]):raise ValueError("Stale segmentation request")
    folder=LAB/run/row["product_id"]
    a=dc.read(folder/"A-baseline.json")
    if a["source_sha256"]!=row["source_sha256"] or a["features_sha256"]!=dc.sha(folder/"features.npz") or a["overview_sha256"]!=dc.sha(folder/"overview.jpg") or r["overview"]!=rel(folder/"overview.jpg"):
        raise ValueError("Segmentation preparation changed")
    for f in r["windows"]:
        p=(dc.ROOT/f["path"]).resolve()
        if not p.is_relative_to((LAB/run).resolve()) or dc.sha(p)!=f["sha256"]:raise ValueError("Visual window changed")
    return r
def check_proposal(p,row):
    d=dc.read(p)
    if d.get("schema")!=1 or not isinstance(d.get("provider"),str) or not d["provider"].strip() or len(d.get("samples",[]))!=1:raise ValueError("Actual semantic provider and single sample required")
    s=d["samples"][0]
    if s["product_id"]!=row["product_id"] or s["source_sha256"]!=row["source_sha256"]:raise ValueError("Foreign segmentation proposal")
    previous=0
    for a in s["anchors"]:
        y,lo,hi=(a[k] for k in ("y","lo","hi"))
        if not all(type(n) is int for n in (y,lo,hi)) or not 0<lo<=y<=hi<row["height"] or y<=previous or not str(a.get("reason","")).strip():raise ValueError("Invalid anchor")
        previous=y
def current(run,row):
    loc=LAB/run;pid=row["product_id"];p=loc/pid;old=BASE/run/pid;out=BASE/"pilot"/run
    if not (loc/"D2-agent-proposals.json").exists():
        return {"status":"segmentation_provider_required","request":rel(loc/"segmentation-request.json"),"proposal":rel(loc/"D2-agent-proposals.json")}
    if not (p/"D3-comparison.json").exists():return {"status":"segmentation_proposal_ready"}
    if not (old/"manifest.json").exists():return {"status":"ocr_required"}
    if not (out/"request.json").exists():return {"status":"copy_preparation_required"}
    if not (out/"semantic-proposals.json").exists():return {"status":"copy_provider_required","request":rel(out/"request.json"),"proposal":rel(out/"semantic-proposals.json")}
    if not (out/"report"/"manifest.json").exists():return {"status":"copy_proposal_ready"}
    if not (out/"completion.json").exists():return {"status":"repeat_review_required"}
    return {"status":"candidate_complete","report":rel(out/"report"/"index.html"),"repeat_review":rel(out/"repeat-review"/"index.html")}
def verify_complete(run,row):
    out=BASE/"pilot"/run
    m=dc.read(out/"completion.json")
    if m["source_sha256"]!=row["source_sha256"] or m["product_id"]!=row["product_id"] or m["status"]!="candidate_complete":
        raise ValueError("Completion identity changed")
    cw.output_verify(out/"report")
    cw.bind(out)
    for f in m["files"]:
        path=(dc.ROOT/f["path"]).resolve()
        if not path.is_relative_to(out.resolve()) or dc.sha(path)!=f["sha256"]:
            raise ValueError("Completion artifact changed")
    p=LAB/run/row["product_id"]
    dc.verify_screens(row,p)
    comparison=dc.read(p/"D3-comparison.json")
    if comparison["run_key"]["proposal_sha256"]!=dc.sha(LAB/run/"D2-agent-proposals.json"):
        raise ValueError("Completed segmentation proposal changed")
    return current(run,row)

def start(run,args):
    loc=LAB/run
    if not (loc/"cohort.json").exists() and ((BASE/run).exists() or (BASE/"pilot"/run).exists() or (dc.ROOT/"runtime"/"segment-lab"/run).exists()):
        raise ValueError("Run ID conflicts with previous evidence; use a new run ID")
    row,proof=support.resolve_input(args)
    if (loc/"cohort.json").exists():
        prior=row_for(run)
        if prior!=row:raise ValueError("Run already bound to a different input")
        if (loc/"segmentation-request.json").exists():
            bound(run,row)
            return verify_complete(run,row) if current(run,row)["status"]=="candidate_complete" else current(run,row)
        if (loc/"D2-agent-proposals.json").exists():raise ValueError("Proposal exists without segmentation request")
        p=loc/row["product_id"]
        support.preserve_partial(run,"prepare-windows",p,["provider-windows"])
        support.preserve_partial(run,"prepare-template",loc,["segmentation-proposal-template.json"])
        if not (p/"A-baseline.json").exists():
            support.preserve_partial(run,"prepare",p,["features.npz","overview.jpg"])
    support.prepare_input(run,row,proof)
    row=row_for(run);request(run,row)
    return current(run,row)

def advance(run,row):
    loc=LAB/run;pid=row["product_id"];p=loc/pid;old=BASE/run/pid;out=BASE/"pilot"/run
    bound(run,row)
    prop=loc/"D2-agent-proposals.json"
    if not prop.exists():return current(run,row)
    check_proposal(prop,row)
    if current(run,row)["status"]=="candidate_complete":
        return verify_complete(run,row)|{"already_complete":True,"ocr_inferred_this_run":0}
    args=NS(run=run,only=pid)
    if not (p/"D3-comparison.json").exists():
        if (old/"manifest.json").exists():raise ValueError("OCR exists without segmentation receipt")
        support.preserve_partial(run,"segmentation",p,["D3-safe","D1-candidates.json","D1-D2-D3-review.jpg"])
    seg_result=support.segmentation(run,row)
    ocr_result=None
    if not (old/"manifest.json").exists():
        ocr_result=support.deliver(run,row)
    else:
        recovered=support.recover_ocr_indexes(run,row)
        if recovered:ocr_result={"status":"already_complete","index_recovered":recovered,"new_inferences":0}
    if not (out/"request.json").exists():
        if (out/"semantic-proposals.json").exists():raise ValueError("Proposal exists without request receipt")
        support.preserve_partial(run,"copy-prepare",out,["evidence","proposal-template.json","PROVIDER-GUIDE.md"])
        cw.run(NS(phase="prepare",old=str(old),out=str(out)))
    # Recover interruption after request publication and before raw variant publication.
    d=v.read(old/"03-结构化文案.json")
    dc.ensure_json(out/"raw-variant-candidates.json",rr.candidates(d["screens"]))
    r=cw.run(NS(phase="compile",old=None,out=str(out)))
    if r["status"]=="semantic_provider_required":return current(run,row)|{"variant_candidates":rel(out/"raw-variant-candidates.json"),"ocr":ocr_result,"segmentation":seg_result}
    repeated=rr.deliver(out/"report",out/"repeat-review")
    receipt={"version":VERSION,"status":"candidate_complete","product_id":pid,"source_sha256":row["source_sha256"],"semantic_provider":"host-assisted","human_verified":False,"files":[{"path":rel(f),"sha256":dc.sha(f)} for f in [out/"request.json",out/"semantic-proposals.json",out/"report"/"manifest.json",out/"repeat-review"/"repetition-review.json",out/"repeat-review"/"index.html"]]}
    dc.ensure_json(out/"completion.json",receipt)
    return current(run,row)|{"metrics":r["metrics"],"repeat_families":repeated["families"],"copy_status":r["status"]}
def dispatch(phase,run,args):
    run=dc.valid_run(run)
    if reserved_run(run):raise ValueError("Reserved run ID")
    if phase=="status":
        if not (LAB/run/"cohort.json").exists():return {"run":run,"status":"not_started"}
        row=row_for(run)
        if not (LAB/run/"segmentation-request.json").exists():
            r={"status":"prepare_incomplete","next":"start with the same run and input"}
        else:
            bound(run,row);r=current(run,row)
            if r["status"]=="candidate_complete":r=verify_complete(run,row)
    else:
        support.event(run,phase,"requested")
        try:
            with dc.lock(run):
                support.event(run,phase,"acquired")
                if phase=="start":
                    r=start(run,args);row=row_for(run)
                else:row=row_for(run);r=advance(run,row)
                support.event(run,phase,"returned",result=r["status"])
        except Exception as e:
            support.event(run,phase,"blocked_or_failed",error_type=type(e).__name__,reason=str(e)[:500])
            raise
    return {"run":run,"product_id":row["product_id"],**r}

def batch(manifest,phase,node=None):
    # A manifest is the durable task list; each single-run receipt remains authoritative.
    path=Path(manifest).resolve()
    if not path.is_relative_to(dc.ROOT):raise ValueError("Batch manifest must be inside project")
    manifest_sha=dc.sha(path);data=dc.read(path)
    if dc.sha(path)!=manifest_sha:raise ValueError("Batch manifest changed during read")
    if data.get("schema")!=1 or not isinstance(data.get("items"),list) or not data["items"]:
        raise ValueError("Batch schema 1 with nonempty items required")
    items=[];runs=set();inputs=set()
    for item in data["items"]:
        if not isinstance(item,dict) or set(item)-{"run","product","source"}:
            raise ValueError("Invalid batch item fields")
        run=dc.valid_run(item["run"]);product=item.get("product");source=item.get("source")
        if bool(product)==bool(source) or not isinstance(product or source,str):
            raise ValueError("Each item needs one source or product")
        if reserved_run(run) or run.casefold() in runs:raise ValueError("Duplicate or reserved run")
        identity=("product",product) if product else ("source",str(Path(source).resolve()).casefold())
        if identity in inputs:raise ValueError("Duplicate input in batch; use one run")
        runs.add(run.casefold());inputs.add(identity)
        items.append((run,NS(product=product,source=source,node=node)))
    if phase=="status":return batch_items(items,phase,manifest_sha)
    # Lock the whole canonical run set, including different manifest ordering.
    # A redispatched command must not iterate the batch while its owner is active.
    with ExitStack() as stack:
        try:stack.enter_context(dc.lock(batch_lock_id(runs)))
        except (RuntimeError,BlockingIOError) as e:
            if isinstance(e,RuntimeError) and str(e)!="Run already active; inspect existing receipts":raise
            return {"status":"batch_in_progress","manifest_sha256":manifest_sha,"phase":phase,"failed":0,"items":[],"next":"batch status; original owner may still be running"}
        if dc.sha(path)!=manifest_sha:raise ValueError("Batch manifest changed before execution")
        return batch_items(items,phase,manifest_sha)

def batch_items(items,phase,manifest_sha):
    results=[]
    for run,args in items:
        try:
            if (LAB/run/"cohort.json").exists():
                row=row_for(run)
                if args.product:
                    if row["product_id"]!=args.product or row["input_mode"]!="eagle_live_read_only":
                        raise ValueError("Batch item differs from bound product")
                elif row["input_mode"]!="explicit_local_file" or Path(row["source"]).resolve()!=Path(args.source).resolve():
                    raise ValueError("Batch item differs from bound source")
            elif phase=="advance":
                results.append({"run":run,"status":"not_started","next":"batch start"});continue
            results.append(dispatch(phase,run,args))
        except Exception as e:
            results.append({"run":run,"status":"blocked_or_failed","error_type":type(e).__name__,"reason":str(e)[:500]})
    return {"status":"batch_processed","manifest_sha256":manifest_sha,"phase":phase,
            "failed":sum(r["status"]=="blocked_or_failed" for r in results),"items":results}

def main():
    p=argparse.ArgumentParser()
    p.add_argument("phase",choices=["start","advance","status","batch"])
    p.add_argument("--run");p.add_argument("--manifest")
    p.add_argument("--batch-action",choices=["start","advance","status"])
    g=p.add_mutually_exclusive_group();g.add_argument("--product");g.add_argument("--source")
    p.add_argument("--node");a=p.parse_args()
    if a.phase=="batch":
        if not a.manifest or not a.batch_action or a.run or a.product or a.source:
            p.error("batch requires --manifest and --batch-action; no single-run options")
        r=batch(a.manifest,a.batch_action,a.node)
        print(json.dumps(r,ensure_ascii=False),flush=True)
        return 1 if r["failed"] else 0
    if not a.run or a.manifest or a.batch_action:p.error("Single-run operation requires --run")
    if a.phase=="start" and not (a.product or a.source):p.error("Specify source or product")
    if a.phase!="start" and (a.product or a.source):p.error("Existing run only; do not change input")
    r=dispatch(a.phase,a.run,a)
    print(json.dumps(r,ensure_ascii=False),flush=True)
    return 0
if __name__=="__main__":sys.exit(main())
