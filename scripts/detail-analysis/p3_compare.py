#!/usr/bin/env python3
"""P3 candidate experiments: D1 layout + OCR detection, D2 agent proposals, D3 safe calibration.
All proposals are experimental. No independent designer ground truth, no production use.
"""
from pathlib import Path
import argparse, hashlib, json, math, time, statistics
import numpy as np
from PIL import Image, ImageDraw
from rapidocr_onnxruntime import RapidOCR
import segment_lab as sl

LAB=Path(__file__).resolve().parents[2]/"runtime"/"detail-analysis"
VERSION="p3-layout-0.1"
def read(p):return json.loads(p.read_text(encoding="utf-8-sig"))
def save(p,obj):
    with p.open("x",encoding="utf-8",newline="\n") as f:json.dump(obj,f,ensure_ascii=False,indent=2,allow_nan=False)
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def text_boxes(engine,im):
    # Detection only, no repeated recognition. Resize for candidate-layout analysis,
    # retain coordinate mapping to source; final pixels always use original.
    h,w=im.height,im.width
    dw=min(w,420)
    win=2400
    stride=2000
    starts=list(range(0,max(1,h-win+1),stride))
    last=max(0,h-win)
    if starts[-1]!=last:starts.append(last)
    boxes=[]
    for s in starts:
        b=min(h,s+win)
        dh=max(1,round((b-s)*dw/w))
        img=im.crop((0,s,w,b)).resize((dw,dh),Image.Resampling.LANCZOS)
        rows,_=engine(np.asarray(img)[:,:,::-1].copy(),use_det=True,use_cls=False,use_rec=False)
        for pts in rows if rows is not None else []:
            a=np.array(pts,dtype=float)
            if a.shape!=(4,2) or not np.isfinite(a).all():continue
            x0,y0,x1,y1=max(0,math.floor(a[:,0].min()*w/dw)),max(s,math.floor(a[:,1].min()*(b-s)/dh)+s),min(w,math.ceil(a[:,0].max()*w/dw)),min(b,math.ceil(a[:,1].max()*(b-s)/dh)+s)
            if x1<=x0 or y1<=y0:continue
            edge=min(y0-s,b-y1)
            boxes.append(([x0,y0,x1,y1],edge))
    boxes.sort(key=lambda p:(p[1]>12,p[1]),reverse=True)
    result=[]
    for box,_ in boxes:
        if any(overlap(box,p)>=.72 for p in result):continue
        result.append(box)
    return sorted(result,key=lambda p:(p[1],p[0]))
def overlap(a,b):
    inter=max(0,min(a[2],b[2])-max(a[0],b[0]))*max(0,min(a[3],b[3])-max(a[1],b[1]))
    denom=(a[2]-a[0])*(a[3]-a[1])+(b[2]-b[0])*(b[3]-b[1])-inter
    return inter/denom if denom else 0
def mask_text(boxes,h,pad=6):
    mask=np.zeros(h,dtype=bool)
    for x0,y0,x1,y1 in boxes:mask[max(0,y0-pad):min(h,y1+pad+1)]=True
    return mask
def quiet_bands(region,mask,risk,white=None):
    ok=(~mask[region])&(risk[region]<=.25)
    if white is not None:ok&=white[region]>=.97
    rows=region[ok]
    return [p for p in np.split(rows,np.where(np.diff(rows)>1)[0]+1) if len(p)>=3]
def pick_gap(y,lo,hi,mask,risk,score,white=None):
    region=np.arange(max(1,lo),min(len(risk)-2,hi)+1)
    if not len(region):raise ValueError("empty gap")
    # Preserve white-safe strategy when available; allow neutral colored quiet bands.
    for kind,w in (("white_quiet_band",white),("color_independent_quiet_band",None)):
        if kind=="white_quiet_band" and w is None:continue
        bands=quiet_bands(region,mask,risk,w)
        if not bands:continue
        gap=min(bands,key=lambda p:(0 if p[0]<=y<=p[-1] else min(abs(p[0]-y),abs(p[-1]-y)),-len(p)))
        cut=int((int(gap[0])+int(gap[-1]))//2)
        return cut,kind,False
    # A fallback is explicitly unresolved; it is not accepted as a safe semantic cut.
    allowed=region[~mask[region]]
    if len(allowed):
        cost=risk[allowed]+.40*np.abs(allowed-y)/max(1,hi-lo)
        return int(allowed[np.argmin(cost)]),"no_proven_quiet_band",True
    return int(np.clip(y,region[0],region[-1])),"text_crossing_unresolved",True
def d1(boxes,w,h,score,risk,a_cuts,mask):
    # Headline geometry is a candidate, not a decision. Preserve large structural seams.
    heads=[b for b in boxes if b[3]-b[1]>=w*.045 and b[2]-b[0]>=w*.16]
    clusters=[]
    for b in heads:
        if clusters and b[1]-clusters[-1][1]<=w*.14:
            clusters[-1][1]=max(clusters[-1][1],b[3])
            clusters[-1][2]=max(clusters[-1][2],b[3]-b[1])
        else:clusters.append([b[1],b[3],b[3]-b[1]])
    options=[]
    for y,end,ht in clusters:
        if y<=w*.24:continue
        lo=max(1,y-round(w*.24));hi=y-6
        if hi<=lo:continue
        nearby=[c for c in a_cuts if lo<=c<=hi and not mask[c]]
        target=max(nearby,key=lambda c:score[c]) if nearby else y-round(w*.07)
        cut,kind,review=pick_gap(target,lo,hi,mask,risk,score)
        if not review:
            rank=float(score[cut])+.5+min(1,ht/w*10)
            options.append((cut,rank,"headline_gap"))
    for y in a_cuts:
        if score[y]<max(1.5,np.percentile(score,96)):continue
        cut,kind,review=pick_gap(y,y-40,y+40,mask,risk,score)
        if not review:options.append((cut,float(score[y]),"visual_seam"))
    picked=[]
    for y,rank,origin in sorted(options,key=lambda p:(-p[1],p[0])):
        if y<w*.16 or y>h-w*.16:continue
        if all(abs(y-p["y"])>=w*.42 for p in picked):
            picked.append({"y":int(y),"score":round(rank,4),"origin":origin})
    return sorted(picked,key=lambda p:p["y"])
def matched(cuts,anchors):
    # Agreement to provisional D2 intervals, not accuracy.
    remain=set(cuts)
    pairs=[]
    for a in anchors:
        eligible=[p for p in remain if a["lo"]<=p<=a["hi"]]
        if eligible:
            y=min(eligible,key=lambda p:abs(p-a["y"]))
            pairs.append([y,a["y"]]);remain.remove(y)
    return len(pairs)
def report(p,im,sets):
    # Compact boundary overlay for visual review (PNG exports limited to D3).
    w=220
    n=max(3,math.ceil(im.height/6500))
    panels=[]
    colors={"D1":"#c05f1b","D2":"#285eb8","D3":"#078554"}
    for i in range(n):
        a=round(im.height*i/n);b=round(im.height*(i+1)/n)
        thumb=im.crop((0,a,im.width,b)).resize((w,round((b-a)*w/im.width)),Image.Resampling.LANCZOS)
        panel=Image.new("RGB",(w+85,thumb.height+24),"white");panel.paste(thumb,(85,24))
        draw=ImageDraw.Draw(panel);draw.text((3,4),f"{a}-{b}",fill="black")
        for name,cuts in sets.items():
            for y in cuts:
                if a<=y<b:
                    yy=24+round((y-a)*thumb.height/(b-a))
                    draw.line((85,yy,85+w,yy),fill=colors[name],width=2)
                    off={"D1":0,"D2":26,"D3":52}[name]
                    draw.text((off,yy-6),name,fill=colors[name])
        panels.append(panel)
    canvas=Image.new("RGB",(sum(p.width for p in panels),max(p.height for p in panels)),"white")
    x=0
    for t in panels:canvas.paste(t,(x,0));x+=t.width
    canvas.save(p,"JPEG",quality=82)
def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("run")
    parser.add_argument("--only")
    args=parser.parse_args()
    if not args.run or not all(c.isalnum() or c in "-_" for c in args.run):raise ValueError("invalid run")
    out=LAB/args.run
    cohort=read(out/"cohort.json")
    proposals=read(out/"D2-agent-proposals.json")
    samples={r["product_id"]:r for r in proposals["samples"]}
    engine=None
    receipts=[]
    for row in cohort["development"]:
        pid=row["product_id"]
        if args.only and pid!=args.only:continue
        p=out/pid
        src=Path(row["source"])
        if sha(src)!=row["source_sha256"]:raise ValueError("source sha mismatch")
        proposal=samples[pid]
        if proposal["source_sha256"]!=row["source_sha256"]:raise ValueError("proposal identity")
        key={"version":VERSION,"source_sha256":row["source_sha256"],"worker_sha256":sha(Path(__file__)),"proposal_sha256":sha(out/"D2-agent-proposals.json"),"features_sha256":sha(p/"features.npz"),"detector_width":420,"window":2400,"stride":2000}
        summary=p/"D3-comparison.json"
        if summary.exists():
            result=read(summary)
            if result["run_key"]!=key:raise ValueError("stale result")
            receipt=read(p/"D3-safe"/"boundaries.json")
            if not receipt["pixel_reconstruction_exact"] or any(sha(p/s["path"])!=s["file_sha256"] for s in receipt["segments"]):raise ValueError("cached file mismatch")
            receipts.append(result);continue
        started=time.perf_counter()
        with Image.open(src) as x:im=x.convert("RGB")
        if im.size!=(row["width"],row["height"]):raise ValueError("source dimensions")
        h,w=im.height,im.width
        with np.load(p/"features.npz") as f:score=f["score"];risk=f["risk"]
        if len(score)!=h or len(risk)!=h:raise ValueError("features height")
        detection=p/"text-detection.json"
        if detection.exists():
            prior=read(detection)
            if prior["run_key"]!=key:raise ValueError("stale detection")
            boxes=prior["boxes"];det_seconds=prior["seconds"]
        else:
            if engine is None:engine=RapidOCR()
            t=time.perf_counter()
            boxes=text_boxes(engine,im)
            det_seconds=round(time.perf_counter()-t,3)
            save(detection,{"run_key":key,"boxes":boxes,"seconds":det_seconds})
        mask=mask_text(boxes,h)
        a=read(p/"A-baseline.json")
        candidates=d1(boxes,w,h,score,risk,a["cuts"],mask)
        d1cuts=[c["y"] for c in candidates]
        anchors=proposal["anchors"]
        d2cuts=[r["y"] for r in anchors];sl.partition(h,d2cuts)
        rgb=np.asarray(im)
        white=(rgb.min(axis=2)>=245).mean(axis=1)
        del rgb
        d3cuts=[];decisions=[]
        for i,r in enumerate(anchors):
            lo=max(1,r["lo"],d3cuts[-1]+1 if d3cuts else 1)
            hi=min(h-1,r["hi"],d2cuts[i+1]-1 if i+1<len(d2cuts) else h-1)
            y,kind,review=pick_gap(r["y"],lo,hi,mask,risk,score,white)
            d3cuts.append(y)
            decisions.append({"anchor":r["y"],"cut":y,"lo":lo,"hi":hi,"reason":r["reason"],"strategy":kind,
                              "text_crossing":bool(mask[y]),"risk":round(float(risk[y]),4),"local_cut_needs_review":review,
                              "semantic_review_pending":True})
        save(p/"D1-candidates.json",{"run_key":key,"cuts":d1cuts,"candidates":candidates,"text_box_count":len(boxes)})
        # No output image is a production source; all D3 results require semantic review.
        info=sl.export_group(im,p,"D3-safe",d3cuts,{"decisions":decisions,"semantic_review_pending":True})
        report(p/"D1-D2-D3-review.jpg",im,{"D1":d1cuts,"D2":d2cuts,"D3":d3cuts})
        if sha(src)!=row["source_sha256"]:raise ValueError("source changed")
        result={"product_id":pid,"run_key":key,"height":h,"text_boxes":len(boxes),"detection_seconds":det_seconds,
                "D1_screens":len(d1cuts)+1,"D2_screens":len(d2cuts)+1,"D3_screens":len(d3cuts)+1,
                "D1_D2_interval_agreement":matched(d1cuts,anchors),"D2_boundary_count":len(d2cuts),
                "D2_text_crossings":sum(bool(mask[y]) for y in d2cuts),"D3_text_crossings":sum(bool(mask[y]) for y in d3cuts),
                "D3_white_quiet":sum(r["strategy"]=="white_quiet_band" for r in decisions),
                "D3_color_quiet":sum(r["strategy"]=="color_independent_quiet_band" for r in decisions),
                "D3_local_review":sum(r["local_cut_needs_review"] for r in decisions),
                "pixel_reconstruction_exact":info["pixel_reconstruction_exact"],"source_unchanged":True,
                "independent_human_ground_truth":False,"elapsed_seconds":round(time.perf_counter()-started,3)}
        save(summary,result);receipts.append(result)
        print(json.dumps({k:v for k,v in result.items() if k!="run_key"},ensure_ascii=False),flush=True)
    if not receipts:raise ValueError("No matching samples")
if __name__=="__main__":main()
