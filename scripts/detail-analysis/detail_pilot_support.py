"""Pilot reliability helpers; no changes to frozen OCR/semantic workers.
Cache references immutable, validated completed OCR artifacts; no global semantic
role reuse. New cache entries bind the installed OCR configuration as well.
"""
from contextlib import contextmanager
from pathlib import Path
import hashlib, json, os, shutil, subprocess, time, uuid
import numpy as np
from PIL import Image
import importlib.metadata as md
import detail_candidate as dc

CACHE = dc.ROOT / "output" / "detail-analysis" / "_detail-ocr-cache-v1"
EVENTS = dc.LAB / "pilot-events"
LOCK = "pilot-shared-ocr-v1"
def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False,
        separators=(",", ":"), allow_nan=False).encode("utf-8")).hexdigest()

def event(run, phase, state, **extra):
    folder = EVENTS / dc.valid_run(run)
    folder.mkdir(parents=True, exist_ok=True)
    dc.save(folder / (str(time.time_ns()) + "-" + uuid.uuid4().hex + ".json"),
        {"run":run,"phase":phase,"state":state,"pid":os.getpid(),
         "ppid":os.getppid(),"time_ns":time.time_ns(),**extra})

def preserve_partial(run, stage, root, names):
    """Retain incomplete files, never move a completed stage or source evidence."""
    root=Path(root)
    files=[root/n for n in names if (root/n).exists()]
    if not files:return None
    dest=root/"_partial-attempts"/(stage+"-"+uuid.uuid4().hex)
    dest.mkdir(parents=True)
    for f in files:
        f.rename(dest/f.name)
    event(run,stage,"partial_preserved",attempt=str(dest.relative_to(dc.ROOT)))
    return dest

def resolve_input(args):
    if args.source:
        return dc.resolve(args),None
    node=args.node or shutil.which("node")
    if not node:raise ValueError("Configured Node executable required (--node)")
    proc=subprocess.run([str(node),str(dc.WORKER_DIR/"detail_source_readback.mjs"),str(args.product)],
        cwd=dc.ROOT,capture_output=True,text=True,encoding="utf-8",timeout=105)
    if proc.returncode:raise RuntimeError("Verified Eagle source unavailable: "+proc.stderr[-1000:])
    proof=json.loads(proc.stdout)
    if proof["product_id"]!=args.product or proof["input_mode"]!="eagle_live_read_only":
        raise ValueError("Source proof identity mismatch")
    receipt=(dc.ROOT/proof["receipt"]).resolve()
    if not receipt.is_relative_to(dc.ROOT/"data"/"stitch-eagle"/args.product) or dc.sha(receipt)!=proof["receipt_sha256"]:
        raise ValueError("Source receipt changed")
    row={"product_id":args.product,"input_mode":"eagle_live_read_only",
         "receipt":str(receipt.relative_to(dc.ROOT)),"item_id":proof["item_id"],
         **dc.inspect_image(proof["source"],{"sha256":proof["source_sha256"],"bytes":proof["bytes"],
                                      "width":proof["width"],"height":proof["height"]})}
    return row,proof

def prepare_input(run,row,proof):
    # The frozen worker's source preparation format and algorithms are reused.
    # New source resolution lives here to preserve its historical hash binding.
    out=dc.LAB/run;out.mkdir(exist_ok=True)
    dc.ensure_json(out/"cohort.json",{"schema":1,"source_binding":row["input_mode"],
        "development":[row],"holdout":[],"ground_truth":"pending","version":dc.VERSION})
    if proof is not None:dc.ensure_json(out/"source-readback.json",proof)
    p=out/row["product_id"];p.mkdir(exist_ok=True)
    if (p/"A-baseline.json").exists():
        a=dc.read(p/"A-baseline.json")
        if a["source_sha256"]!=row["source_sha256"] or dc.sha(p/"features.npz")!=a["features_sha256"] or dc.sha(p/"overview.jpg")!=a["overview_sha256"]:
            raise ValueError("Prepare artifacts stale")
    else:
        if (p/"features.npz").exists() or (p/"overview.jpg").exists():
            raise RuntimeError("Incomplete prepare; recover under run lock")
        with Image.open(row["source"]) as x:im=x.convert("RGB")
        score,risk,seam=dc.sl.features(np.asarray(im));cuts,cutoff=dc.sl.peaks(score,im.width)
        np.savez_compressed(p/"features.npz",score=score,risk=risk,seam=seam)
        dc.prep.montage(im,p/"overview.jpg")
        dc.save(p/"A-baseline.json",{"product_id":row["product_id"],"source_sha256":row["source_sha256"],
            "cuts":cuts,"threshold":cutoff,"features_sha256":dc.sha(p/"features.npz"),"overview_sha256":dc.sha(p/"overview.jpg")})
    if dc.sha(Path(row["source"]))!=row["source_sha256"]:raise ValueError("Source changed")

def runtime_identity():
    import rapidocr_onnxruntime as rp
    root=Path(rp.__file__).resolve().parent
    models={str(p.relative_to(root)):dc.sha(p) for p in sorted(root.rglob("*.onnx"))}
    if not models:raise ValueError("Installed OCR model identity missing")
    config={str(p.relative_to(root)):dc.sha(p) for p in sorted(root.rglob("*"))
            if p.is_file() and p.suffix.lower() in (".yaml",".yml",".json",".txt",".py")}
    base={"version":dc.VERSION,"worker_sha256":dc.sha(Path(dc.__file__)),
        "ocr_helper_sha256":dc.sha(dc.WORKER_DIR/"detail_analysis.py"),
        "runtime":{n:md.version(n) for n in ("rapidocr-onnxruntime","onnxruntime","numpy","Pillow")},
        "models":models,"window_height":dc.ocr.WINDOW_HEIGHT,"overlap":dc.ocr.OVERLAP,
        "low_confidence":dc.ocr.LOW_CONFIDENCE}
    return base,{"schema":1,"worker":base,"package_config":config}

def key_for(row,folder,base):
    # Preserve the frozen worker's serialized key order (create-only equality).
    return {"version":base["version"],"source_sha256":row["source_sha256"],
        "boundary_sha256":dc.sha(folder/"D3-safe"/"boundaries.json"),
        **{k:v for k,v in base.items() if k!="version"}}

def cache_path(screen_sha,identity):
    return CACHE/(digest({"screen_sha256":screen_sha,"identity":identity})+".json")

def within(base,path):
    p=(base/path).resolve()
    if not p.is_relative_to(base.resolve()):raise ValueError("Cache origin outside output")
    return p

def artifact(manifest,record_path,screen_path,record_sha,screen_sha):
    files={f["path"]:f["sha256"] for f in manifest["files"]}
    if files.get(record_path)!=record_sha or files.get(screen_path)!=screen_sha:
        raise ValueError("OCR cache origin not bound to receipt")

def read_entry(entry,identity,screen_sha):
    base=dc.ROOT/"output"/"detail-analysis"
    e=dc.read(entry)
    if e["identity"]!=identity or e["screen_sha256"]!=screen_sha:
        raise ValueError("Shared OCR identity mismatch")
    m=within(base,e["manifest"])
    if dc.sha(m)!=e["manifest_sha256"]:raise ValueError("Shared OCR origin receipt changed")
    receipt=dc.read(m)
    if dc.read(m.parent/"pilot-ocr-identity.json")!=identity:
        raise ValueError("Shared OCR origin configuration binding changed")
    if receipt["status"]!="candidate_complete" or not receipt["pixel_reconstruction_exact"]:
        raise ValueError("Shared OCR origin incomplete")
    artifact(receipt,e["record"],e["screen"],e["record_sha256"],screen_sha)
    q=within(m.parent,e["record"]);s=within(m.parent,e["screen"])
    if dc.sha(q)!=e["record_sha256"] or dc.sha(s)!=screen_sha:
        raise ValueError("Shared OCR origin changed")
    record=dc.read(q)
    if record["run_key"]!=receipt["run_key"] or record["screen_sha256"]!=screen_sha:
        raise ValueError("Shared OCR record identity mismatch")
    if any(record["run_key"].get(k)!=v for k,v in identity["worker"].items()):
        raise ValueError("Shared OCR worker identity mismatch")
    return record,e

def copy_verified(source,target,expected):
    if target.exists():
        if dc.sha(target)!=expected:raise ValueError("Existing cached stage artifact differs")
        return
    target.parent.mkdir(parents=True,exist_ok=True)
    tmp=target.with_name(target.name+"."+uuid.uuid4().hex+".part")
    with source.open("rb") as a,tmp.open("xb") as b:
        shutil.copyfileobj(a,b);b.flush();os.fsync(b.fileno())
    if dc.sha(tmp)!=expected:raise ValueError("Copied stage artifact differs")
    tmp.rename(target)

SEG_LOCK="pilot-shared-segmentation-v1"
def segmentation_files(folder,proof,worker):
    for name in ("text-detection.json","D1-candidates.json","D3-comparison.json"):
        if dc.read(folder/name)["run_key"]!=worker:
            raise ValueError("Segmentation stage evidence key changed")
    names={"text-detection.json","D1-candidates.json","D1-D2-D3-review.jpg",
           "D3-safe/boundaries.json","D3-comparison.json"}|{s["path"] for s in proof["segments"]}
    return {name:dc.sha(within(folder,name)) for name in sorted(names)}

def recover_segmentation_index(run,row,folder,summary):
    marker=folder/"pilot-segmentation-identity.json"
    if not marker.exists():return False
    identity=dc.read(marker);worker=dc.read(summary)["run_key"]
    if identity["product_id"]!=row["product_id"] or identity["worker"]!=worker:
        raise ValueError("Segmentation cache recovery binding mismatch")
    entry=CACHE/"segmentation"/(digest(identity)+".json")
    if entry.exists():return False
    with dc.lock(SEG_LOCK):
        if entry.exists():return False
        _,runtime=runtime_identity()
        if (identity["ocr_runtime"]!=runtime or
            identity["segment_lab_sha256"]!=dc.sha(dc.WORKER_DIR/"segment_lab.py") or
            identity["prepare_sha256"]!=dc.sha(dc.WORKER_DIR/"p3_prepare.py")):
            return False # Historical results remain usable, but not republished under changed runtime.
        proof=dc.verify_screens(row,folder)
        entry.parent.mkdir(parents=True,exist_ok=True)
        dc.save(entry,{"identity":identity,"folder":folder.relative_to(dc.LAB).as_posix(),
                       "files":segmentation_files(folder,proof,worker)})
        event(run,"segmentation","index_recovered",new_inferences=0)
        return True

def segmentation(run,row):
    """Reuse only an exact visual proposal, feature, source and detector identity.
    Preserve original D3 results and timings; a sidecar records reuse this run.
    """
    pid=row["product_id"];folder=dc.LAB/run/pid
    summary=folder/"D3-comparison.json";proposal=dc.LAB/run/"D2-agent-proposals.json"
    args=__import__("types").SimpleNamespace(run=run,only=pid)
    if summary.exists():
        m=dc.read(summary)
        if m["run_key"]["proposal_sha256"]!=dc.sha(proposal) or m["run_key"]["worker_sha256"]!=dc.sha(dc.WORKER_DIR/"p3_compare.py") or m["run_key"]["features_sha256"]!=dc.sha(folder/"features.npz"):
            raise ValueError("Segmentation identity changed")
        return {"status":"already_complete","index_recovered":recover_segmentation_index(run,row,folder,summary)}
    with dc.lock(SEG_LOCK):
        _,runtime=runtime_identity()
        worker={"version":"p3-layout-0.1","source_sha256":row["source_sha256"],
            "worker_sha256":dc.sha(dc.WORKER_DIR/"p3_compare.py"),
            "proposal_sha256":dc.sha(proposal),"features_sha256":dc.sha(folder/"features.npz"),
            "detector_width":420,"window":2400,"stride":2000}
        identity={"schema":1,"product_id":pid,"worker":worker,"ocr_runtime":runtime,
            "segment_lab_sha256":dc.sha(dc.WORKER_DIR/"segment_lab.py"),
            "prepare_sha256":dc.sha(dc.WORKER_DIR/"p3_prepare.py")}
        marker=folder/"pilot-segmentation-identity.json"
        detection=folder/"text-detection.json"
        exportable=marker.exists() or not detection.exists()
        if exportable:dc.ensure_json(marker,identity)
        root=CACHE/"segmentation";root.mkdir(parents=True,exist_ok=True)
        entry=root/(digest(identity)+".json")
        hit=False
        if exportable and not detection.exists() and entry.exists():
            e=dc.read(entry)
            if e["identity"]!=identity:raise ValueError("Segmentation cache identity changed")
            origin=within(dc.LAB,e["folder"])
            if dc.read(origin/"pilot-segmentation-identity.json")!=identity:
                raise ValueError("Segmentation origin identity changed")
            if dc.read(origin/"D3-comparison.json")["run_key"]!=worker:
                raise ValueError("Segmentation origin worker mismatch")
            proof=dc.verify_screens(row,origin)
            names={"text-detection.json","D1-candidates.json","D1-D2-D3-review.jpg","D3-safe/boundaries.json","D3-comparison.json"}|{s["path"] for s in proof["segments"]}
            if set(e["files"])!=names:raise ValueError("Segmentation cache file set mismatch")
            for name,sha in e["files"].items():
                if dc.sha(within(origin,name))!=sha:raise ValueError("Segmentation origin changed")
            # Publish the stage receipt last, so interruption remains recoverable.
            for name in sorted(names-{"D3-comparison.json"})+["D3-comparison.json"]:
                copy_verified(within(origin,name),within(folder,name),e["files"][name])
            hit=True
        else:
            dc.compare(args)
        proof=dc.verify_screens(row,folder)
        if dc.read(summary)["run_key"]!=worker:raise ValueError("Segmentation output key mismatch")
        if exportable and not entry.exists():
            dc.save(entry,{"identity":identity,"folder":folder.relative_to(dc.LAB).as_posix(),
                "files":segmentation_files(folder,proof,worker)})
        result={"status":"segmentation_complete","shared_hit":hit,"exportable":exportable}
        if hit:result["origin"]=dc.read(entry)["folder"]
        event(run,"segmentation","complete",**result)
        return result

def publish_ocr_indexes(dest,receipt,m,manifest,identity):
    published=0
    CACHE.mkdir(parents=True,exist_ok=True)
    for s in manifest["segments"]:
        sid=f"P{s['index']:02}";entry=cache_path(s["file_sha256"],identity)
        if entry.exists():
            read_entry(entry,identity,s["file_sha256"]);continue
        rel_record="ocr-cache/"+sid+".json";rel_screen="screens/"+sid+".png"
        record_sha=dc.sha(dest/rel_record)
        artifact(m,rel_record,rel_screen,record_sha,s["file_sha256"])
        record=dc.read(dest/rel_record)
        if record["run_key"]!=m["run_key"] or record["screen_sha256"]!=s["file_sha256"] or dc.sha(dest/rel_screen)!=s["file_sha256"]:
            raise ValueError("OCR index publication evidence mismatch")
        dc.save(entry,{"identity":identity,"screen_sha256":s["file_sha256"],
            "manifest":receipt.relative_to(CACHE.parent).as_posix(),
            "manifest_sha256":dc.sha(receipt),"record":rel_record,
            "record_sha256":record_sha,"screen":rel_screen})
        published+=1
    return published

def recover_ocr_indexes(run,row):
    folder=dc.LAB/run/row["product_id"]
    dest=dc.ROOT/"output"/"detail-analysis"/run/row["product_id"]
    receipt=dest/"manifest.json";marker=dest/"pilot-ocr-identity.json"
    if not receipt.exists() or not marker.exists():return 0
    identity=dc.read(marker)
    segments=dc.read(folder/"D3-safe"/"boundaries.json")["segments"]
    if all(cache_path(s["file_sha256"],identity).exists() for s in segments):return 0
    with dc.lock(LOCK):
        base,current=runtime_identity()
        if current!=identity:return 0 # Do not publish old-runtime evidence as a current cache.
        manifest=dc.verify_screens(row,folder);m=dc.read(receipt)
        if m["status"]!="candidate_complete" or not m["pixel_reconstruction_exact"] or m["run_key"]!=key_for(row,folder,base):
            raise ValueError("OCR recovery receipt identity mismatch")
        for f in m["files"]:
            if dc.sha(within(dest,f["path"]))!=f["sha256"]:
                raise ValueError("OCR recovery artifact changed")
        count=publish_ocr_indexes(dest,receipt,m,manifest,identity)
        event(run,"ocr","index_recovered",published=count,new_inferences=0)
        return count

def deliver(run,row):
    """Serialize cache fill; a second invocation can safely retry the same run.
    Only raw OCR data are shared; regenerate run identity and geometry.
    Old reports remain read-only. No stale-cache fallback on a mismatch.
    """
    pid=row["product_id"];folder=dc.LAB/run/pid
    dest=dc.ROOT/"output"/"detail-analysis"/run/pid
    receipt=dest/"manifest.json"
    if receipt.exists():
        # Existing worker validates the entire legacy manifest and source.
        dc.deliver(__import__("types").SimpleNamespace(run=run,only=pid))
        return {"status":"already_complete","shared_hits":0}
    if run==LOCK:raise ValueError("Reserved run ID")
    with dc.lock(LOCK):
        base,identity=runtime_identity()
        manifest=dc.verify_screens(row,folder)
        key=key_for(row,folder,base)
        dest.mkdir(parents=True,exist_ok=True)
        dc.ensure_json(dest/"run-key.json",key)
        # A resumed legacy run without a config binding may reuse its own
        # verified worker cache, but is not exported as a new shared entry.
        marker=dest/"pilot-ocr-identity.json"
        had_cache=any((dest/"ocr-cache").glob("*.json"))
        exportable=marker.exists() or not had_cache
        if exportable:dc.ensure_json(marker,identity)
        (dest/"screens").mkdir(exist_ok=True)
        (dest/"ocr-cache").mkdir(exist_ok=True)
        CACHE.mkdir(parents=True,exist_ok=True)
        hits=[];before=0
        for s in manifest["segments"]:
            sid=f"P{s['index']:02}";cache=dest/"ocr-cache"/(sid+".json")
            if cache.exists():before+=1;continue
            if not exportable:continue
            entry=cache_path(s["file_sha256"],identity)
            if not entry.exists():continue
            r,e=read_entry(entry,identity,s["file_sha256"])
            if (r["width"],r["height"])!=(s["width"],s["height"]):
                raise ValueError("Shared OCR dimensions mismatch")
            # Rebind local fields; raw observations and IDs are screen-local.
            result=dict(r,screen_id=sid,run_key=key,y0=s["y0"],
                        y1_exclusive=s["y1_exclusive"],ocr_seconds=0.0)
            hit={"screen_id":sid,"entry":entry.name,
                 "origin_manifest":e["manifest"],"origin_record":e["record"],
                 "origin_record_sha256":e["record_sha256"]}
            proof=dest/"ocr-cache"/(sid+".reuse.json")
            dc.ensure_json(proof,hit)
            dc.ensure_json(cache,result);hits.append(hit)
        dc.deliver(__import__("types").SimpleNamespace(run=run,only=pid))
        m=dc.read(receipt)
        if m["run_key"]!=key:raise ValueError("Worker output key differs")
        published=publish_ocr_indexes(dest,receipt,m,manifest,identity) if exportable else 0
        result={"status":"ocr_complete","shared_hits":len(hits),
                "existing_screens":before,"new_inferences":len(manifest["segments"])-before-len(hits),
                "exportable":exportable,"hits":hits,"published":published}
        event(run,"ocr","complete",**result)
        return result
