#!/usr/bin/env python3
"""Opt-in candidate workflow. Existing project only; no capture/import/network upload.
Prepare verified local/Eagle source, Agent supplies semantic proposals, compare, deliver.
Experimental until independent semantic/OCR acceptance. Run via configured OCR Python.
"""
from __future__ import annotations
import argparse
from contextlib import contextmanager
import hashlib
import importlib.metadata as md
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
import uuid

import numpy as np
from PIL import Image
import detail_analysis as ocr
import segment_lab as sl
import p3_prepare as prep

WORKER_DIR=Path(__file__).resolve().parent
ROOT=WORKER_DIR.parents[1]
LAB=ROOT/"runtime"/"detail-analysis"
VERSION="detail-candidate-0.1"
def sha(p):return ocr.sha(p)
def read(p):return ocr.read_json(p)
def save(p,j):ocr.save_json(p,j)
def ensure_text(p,s):
    if p.exists():
        if p.read_text(encoding="utf-8")!=s:raise ValueError("Existing output differs: "+str(p))
    else:ocr.write_once(p,s)
def ensure_json(p,j):ensure_text(p,json.dumps(j,ensure_ascii=False,indent=2,allow_nan=False)+"\n")
def valid_run(x):
    if not re.fullmatch(r"[A-Za-z0-9_-]+",x):raise ValueError("Invalid run ID")
    return x
@contextmanager
def lock(run):
    # OS-owned advisory byte lock. Persistent empty lock file is harmless;
    # no stale PID file deletion and no global capture/Chrome/Eagle locks.
    lockroot=LAB/"candidate-locks"
    lockroot.mkdir(parents=True,exist_ok=True)
    with (lockroot/(valid_run(run)+".lock")).open("a+b") as f:
        if f.seek(0,2)==0:f.write(b"0");f.flush()
        f.seek(0)
        if sys.platform=="win32":
            import msvcrt
            try:msvcrt.locking(f.fileno(),msvcrt.LK_NBLCK,1)
            except OSError as e:raise RuntimeError("Run already active; inspect existing receipts") from e
            try:yield
            finally:f.seek(0);msvcrt.locking(f.fileno(),msvcrt.LK_UNLCK,1)
        else:
            import fcntl
            fcntl.flock(f.fileno(),fcntl.LOCK_EX|fcntl.LOCK_NB)
            try:yield
            finally:fcntl.flock(f.fileno(),fcntl.LOCK_UN)

def inspect_image(src,expected=None):
    src=Path(src).resolve(strict=True)
    if not src.is_file():raise ValueError("Source not file")
    size=src.stat().st_size
    digest=sha(src)
    with Image.open(src) as im:
        if getattr(im,"n_frames",1)!=1:raise ValueError("Static long image only")
        w,h=im.size
        if w<32 or w>8192 or h<1 or w*h>120_000_000:raise ValueError("Source dimension/resource limit")
        im.load()
    if expected and (digest!=expected["sha256"] or size!=expected["bytes"] or (w,h)!=(expected["width"],expected["height"])):
        raise ValueError("Source identity differs from verified Eagle proof")
    return {"source":str(src),"source_sha256":digest,"bytes":size,"width":w,"height":h}

def resolve(args):
    if args.source:
        row=inspect_image(args.source)
        return {"product_id":"local-"+row["source_sha256"][:12],"input_mode":"explicit_local_file",**row}
    raise ValueError("Product inputs require the verified source readback route")

def compare(args):
    out=LAB/args.run
    cohort=read(out/"cohort.json")
    for row in cohort["development"]:
        if args.only and row["product_id"]!=args.only:continue
        p=out/row["product_id"]
        if not (p/"D3-comparison.json").exists() and ((p/"D3-safe").exists() or (p/"D1-candidates.json").exists()):
            raise RuntimeError("Partial candidate export; retain evidence, new attempt required")
    cmd=[sys.executable,"-B",str(WORKER_DIR/"p3_compare.py"),args.run]
    if args.only:cmd+=["--only",args.only]
    subprocess.run(cmd,cwd=ROOT,check=True)

def verify_screens(row,p):
    src=Path(row["source"])
    if sha(src)!=row["source_sha256"]:raise ValueError("Source changed")
    comparison=read(p/"D3-comparison.json")
    if comparison["run_key"]["source_sha256"]!=row["source_sha256"]:raise ValueError("Comparison input mismatch")
    manifest=read(p/"D3-safe"/"boundaries.json")
    with Image.open(src) as x:im=x.convert("RGB")
    if im.size!=(row["width"],row["height"]):raise ValueError("Dimensions changed")
    h=hashlib.sha256();y=0
    for i,s in enumerate(manifest["segments"],1):
        f=p/s["path"]
        if s["index"]!=i or s["y0"]!=y or sha(f)!=s["file_sha256"]:raise ValueError("Screen proof mismatch")
        with Image.open(f) as x:
            c=x.convert("RGB")
            if c.size!=(im.width,s["y1_exclusive"]-y) or c.tobytes()!=im.crop((0,y,im.width,s["y1_exclusive"])).tobytes():raise ValueError("Screen RGB mismatch")
            h.update(c.tobytes())
        y=s["y1_exclusive"]
    if y!=im.height or h.hexdigest()!=manifest["decoded_rgb_sha256"] or not manifest["pixel_reconstruction_exact"]:raise ValueError("Reconstruction mismatch")
    return manifest

def deliver(args):
    from rapidocr_onnxruntime import RapidOCR
    import rapidocr_onnxruntime as rp
    runtime={n:md.version(n) for n in ("rapidocr-onnxruntime","onnxruntime","numpy","Pillow")}
    modelroot=Path(rp.__file__).resolve().parent
    models={str(p.relative_to(modelroot)):sha(p) for p in sorted(modelroot.rglob("*.onnx"))}
    if not models:raise ValueError("Installed OCR model identity missing")
    out=LAB/args.run;cohort=read(out/"cohort.json")
    engine=None;seen=0
    for row in cohort["development"]:
        pid=row["product_id"]
        if args.only and pid!=args.only:continue
        seen+=1
        p=out/pid
        manifest=verify_screens(row,p)
        dest=ROOT/"output"/"detail-analysis"/args.run/pid
        dest.mkdir(parents=True,exist_ok=True)
        key={"version":VERSION,"source_sha256":row["source_sha256"],"boundary_sha256":sha(p/"D3-safe"/"boundaries.json"),"worker_sha256":sha(Path(__file__)),"ocr_helper_sha256":sha(WORKER_DIR/"detail_analysis.py"),"runtime":runtime,"models":models,"window_height":ocr.WINDOW_HEIGHT,"overlap":ocr.OVERLAP,"low_confidence":ocr.LOW_CONFIDENCE}
        ensure_json(dest/"run-key.json",key)
        (dest/"screens").mkdir(exist_ok=True);(dest/"ocr-cache").mkdir(exist_ok=True)
        receipt=dest/"manifest.json"
        if receipt.exists():
            r=read(receipt)
            if r["run_key"]!=key or any(sha(dest/f["path"])!=f["sha256"] for f in r["files"]):raise ValueError("Completed result differs")
            print(json.dumps({"status":"already_complete","product_id":pid,"screen_count":r["screen_count"],"inferred_this_run":0,"report":str(dest/"index.html")},ensure_ascii=False));continue
        t=time.perf_counter();records=[];inferred=0
        for s in manifest["segments"]:
            sid=f"P{s['index']:02}"
            src=p/s["path"];imagepath=dest/"screens"/(sid+".png")
            if not imagepath.exists():
                tmp=imagepath.with_name(imagepath.name+"."+uuid.uuid4().hex+".part")
                with tmp.open("xb") as a,src.open("rb") as b:shutil.copyfileobj(b,a)
                if sha(tmp)!=s["file_sha256"]:raise ValueError("Copy hash mismatch")
                tmp.rename(imagepath)
            if sha(imagepath)!=s["file_sha256"]:raise ValueError("Screen output mismatch")
            cache=dest/"ocr-cache"/(sid+".json")
            if cache.exists():
                r=read(cache)
                if r["run_key"]!=key or r["screen_sha256"]!=s["file_sha256"]:raise ValueError("Stale OCR cache")
            else:
                if engine is None:engine=RapidOCR()
                started=time.perf_counter()
                with Image.open(imagepath) as x:raw,lines=ocr.scan(engine,x)
                r={"screen_id":sid,"run_key":key,"screen_sha256":s["file_sha256"],"width":s["width"],"height":s["height"],"y0":s["y0"],"y1_exclusive":s["y1_exclusive"],"observations":raw,"lines":lines,"roles":ocr.classify(lines,s["width"],s["height"]),"classification_status":"布局规则初稿，待复核","ocr_seconds":round(time.perf_counter()-started,3)}
                save(cache,r);inferred+=1
            records.append(r)
        if sha(Path(row["source"]))!=row["source_sha256"]:raise ValueError("Source changed")
        texts=ocr.render(dest,row,records,manifest,False)
        texts["01-完整文案.txt"]=texts["01-完整文案.txt"].replace("C2语义分屏实验","D3候选语义分屏")
        texts["index.html"]=texts["index.html"].replace("P03/P04 边界待复核。","全部候选语义边界仍待独立设计复核；OCR高置信度也不等于正确。")
        data={"schema_version":1,"product_id":pid,"source_sha256":row["source_sha256"],"segmentation_status":"D3 candidate; independent ground truth pending","human_verified":False,"run_key":key,"boundary_decisions":manifest.get("decisions",[]),"screens":records}
        texts["03-结构化文案.json"]=json.dumps(data,ensure_ascii=False,indent=2,allow_nan=False)+"\n"
        for n,txt in texts.items():ensure_text(dest/n,txt)
        files=[dest/n for n in texts]+[dest/"screens"/(r["screen_id"]+".png") for r in records]+[dest/"ocr-cache"/(r["screen_id"]+".json") for r in records]
        result={"status":"candidate_complete","run_key":key,"source_unchanged":True,"pixel_reconstruction_exact":True,"human_verified":False,"screen_count":len(records),"line_count":sum(len(r["lines"]) for r in records),"low_confidence_or_conflict_count":sum(l["needs_review"] for r in records for l in r["lines"]),"ocr_total_seconds":round(sum(r["ocr_seconds"] for r in records),3),"files":[{"path":f.relative_to(dest).as_posix(),"sha256":sha(f)} for f in files]}
        save(receipt,result)
        print(json.dumps({k:v for k,v in result.items() if k not in ("files","run_key")} | {"product_id":pid,"inferred_this_run":inferred,"elapsed_seconds":round(time.perf_counter()-t,3),"report":str(dest/"index.html")},ensure_ascii=False),flush=True)
    if seen==0:raise ValueError("No selected samples")
