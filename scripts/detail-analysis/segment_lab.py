#!/usr/bin/env python3
"""Detail layout primitives; no Eagle writes or network."""
from pathlib import Path
from datetime import datetime, timezone
import argparse, hashlib, html, json, time
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

VERSION = "segment-lab-0.1.0"
ROOT = Path(__file__).resolve().parent
def digest(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()
def save_json(p, obj):
    with p.open("x", encoding="utf-8", newline="\n") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
        f.write("\n")
def read_json(p):
    return json.loads(p.read_text(encoding="utf-8"))
def now():
    return datetime.now(timezone.utc).isoformat()
def check_image(path, sha):
    if digest(path) != sha:
        raise ValueError("Source hash mismatch")
    with Image.open(path) as im:
        im.load()
        if getattr(im, "n_frames", 1) != 1:
            raise ValueError("Static image only")
        return im.convert("RGB")
def normalized(x, q=97):
    return np.clip(x / max(float(np.percentile(x, q)), 1e-6), 0, 4)
def box_average(a, lo, hi):
    pref = np.concatenate([np.zeros_like(a[:1]), np.cumsum(a, axis=0, dtype=np.float64)], axis=0)
    return (pref[hi] - pref[lo]) / np.maximum(1, hi-lo).reshape((-1,) + (1,)*(a.ndim-1))
def features(img):
    # Keep original y coordinate. Reduce x only for robust regional features.
    h,w=img.shape[:2]
    small=cv2.resize(img,(min(w,384),h),interpolation=cv2.INTER_AREA)
    lab=cv2.cvtColor(small,cv2.COLOR_RGB2LAB).astype(np.float32)/255
    n=12
    tiles=np.stack([t.mean(axis=1) for t in np.array_split(lab,n,axis=1)],axis=1)
    yy=np.arange(h)
    ds=[]
    for k in (8,24,64,128):
        above=box_average(tiles,np.maximum(0,yy-k),yy)
        below=box_average(tiles,yy,np.minimum(h,yy+k))
        d=np.linalg.norm(above-below,axis=2)
        ds.append(normalized(.55*np.median(d,axis=1)+.45*np.mean(d,axis=1)))
    gray=cv2.cvtColor(small,cv2.COLOR_RGB2GRAY).astype(np.float32)/255
    gx=np.abs(cv2.Sobel(gray,cv2.CV_32F,1,0,ksize=3)).mean(axis=1)
    gy=np.abs(cv2.Sobel(gray,cv2.CV_32F,0,1,ksize=3)).mean(axis=1)
    risk=normalized(box_average(gx+gy,np.maximum(0,yy-8),np.minimum(h,yy+9)),90)
    # Seam and broad region changes, plus weak preference for quiet cutting bands.
    immediate=np.zeros(h,dtype=np.float32)
    immediate[1:]=np.median(np.linalg.norm(lab[1:]-lab[:-1],axis=2),axis=1)
    seam=normalized(immediate,99)
    s=.33*ds[0]+.30*ds[1]+.22*ds[2]+.15*ds[3]+.26*seam
    score=s+0.12*np.maximum(0,1-risk)
    score[:max(15,int(.15*w))]=0
    score[-max(15,int(.15*w)):]=0
    return score,risk,seam
def peaks(score,w):
    # A uses only visual statistics. Fixed before semantic observation.
    cutoff=max(1.08,float(np.percentile(score,94)))
    radius=max(24,round(w*.085))
    maxima=cv2.dilate(score.astype(np.float32).reshape(-1,1),np.ones((radius*2+1,1),np.uint8)).ravel()
    ys=np.flatnonzero((score>=cutoff)&(score>=maxima-1e-6))
    picked=[]
    for i in sorted(ys,key=lambda i:(-float(score[i]),int(i))):
        if all(abs(int(i)-p)>=round(w*.45) for p in picked):
            picked.append(int(i))
    return sorted(picked),cutoff
def partition(h, cuts):
    cuts=list(cuts)
    if any(type(x)!=int for x in cuts) or cuts!=sorted(set(cuts)) or any(x<=0 or x>=h for x in cuts):
        raise ValueError("Invalid strictly increasing interior boundaries")
    p=[0]+cuts+[h]
    return list(zip(p[:-1],p[1:]))
def export_group(im, run, name, cuts, extra=None):
    rows=partition(im.height,cuts)
    folder=run/name
    folder.mkdir(exist_ok=False)
    original=hashlib.sha256()
    actual=hashlib.sha256()
    original.update(im.tobytes())
    meta=[]
    for i,(a,b) in enumerate(rows,1):
        p=folder/f"{i:03d}.png"
        crop=im.crop((0,a,im.width,b))
        crop.save(p,format="PNG",compress_level=3)
        with Image.open(p) as read:
            read.load()
            if read.size!=(im.width,b-a) or read.mode!="RGB":
                raise ValueError("Export dimensions or mode changed")
            if read.tobytes()!=crop.tobytes():
                raise ValueError("Export pixels mismatch")
            actual.update(read.tobytes())
        meta.append({"index":i,"y0":a,"y1_exclusive":b,"width":im.width,"height":b-a,"path":f"{name}/{p.name}","file_sha256":digest(p)})
    if original.hexdigest()!=actual.hexdigest():
        raise ValueError("Reconstruction pixel hash mismatch")
    info={"group":name,"cuts":cuts,"screen_count":len(rows),"segments":meta,
          "pixel_reconstruction_exact":True,"decoded_rgb_sha256":original.hexdigest(),
          "missing_rows":0,"overlap_rows":0,**(extra or {})}
    save_json(folder/"boundaries.json",info)
    return info
def annotated(im,a,b,path,scale=.68):
    tile=im.crop((0,a,im.width,b))
    nw=round(im.width*scale); nh=round((b-a)*scale)
    tile=tile.resize((nw,nh),Image.Resampling.LANCZOS)
    margin=72
    canvas=Image.new("RGB",(nw+margin,nh+32),"white")
    canvas.paste(tile,(margin,32))
    d=ImageDraw.Draw(canvas)
    try: font=ImageFont.truetype("arial.ttf",16)
    except OSError: font=ImageFont.load_default()
    d.text((5,6),f"Y {a} - {b} | original pixels",font=font,fill="black")
    for y in range(((a+199)//200)*200,b,200):
        pos=32+round((y-a)*nh/(b-a))
        d.line((margin-10,pos,margin-1,pos),fill="black",width=2)
        d.text((3,pos-9),str(y),font=font,fill="black")
    canvas.save(path,"JPEG",quality=90,subsampling=0)
