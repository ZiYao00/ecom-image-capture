#!/usr/bin/env python3
"""P2 prototype: verified existing semantic screens -> local OCR + evidence/report.
No network, Eagle writes, capture, or production CLI changes.
"""
from __future__ import annotations

import argparse
import hashlib
import html
import importlib.metadata
import json
import math
import os
from pathlib import Path
import re
import shutil
import statistics
import sys
import time
import uuid

from PIL import Image
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
LAB = ROOT / "runtime" / "detail-analysis"
VERSION = "detail-analysis-p2-0.1.0"
WINDOW_HEIGHT = 1450
OVERLAP = 230
LOW_CONFIDENCE = 0.85
ROLES = ("title", "subtitle", "emphasis", "description", "other")
LABELS = {"title":"大标题", "subtitle":"副标题", "emphasis":"卖点强调",
          "description":"描述文案", "other":"其他文字"}

def sha(p):
    h = hashlib.sha256()
    with Path(p).open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()

def read_json(p):
    return json.loads(Path(p).read_text(encoding="utf-8-sig"))

def write_once(p, content):
    p = Path(p)
    if p.exists():
        raise FileExistsError(str(p))
    tmp = p.with_name(p.name + "." + uuid.uuid4().hex + ".part")
    with tmp.open("x", encoding="utf-8", newline="\n") as f:
        f.write(content)
        f.flush()
        os.fsync(f.fileno())
    # Target is create-only on Windows; single-writer per run.
    tmp.rename(p)

def save_json(p, data):
    write_once(p, json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n")

def window_ranges(h):
    if h <= WINDOW_HEIGHT:
        return [(0, h)]
    starts = list(range(0, h-WINDOW_HEIGHT+1, WINDOW_HEIGHT-OVERLAP))
    if starts[-1] != h-WINDOW_HEIGHT:
        starts.append(h-WINDOW_HEIGHT)
    return [(a, min(h,a+WINDOW_HEIGHT)) for a in starts]

def iou(a,b):
    x0,y0,x1,y1=a
    u0,v0,u1,v1=b
    inter=max(0,min(x1,u1)-max(x0,u0))*max(0,min(y1,v1)-max(y0,v0))
    den=(x1-x0)*(y1-y0)+(u1-u0)*(v1-v0)-inter
    return inter/den if den else 0

def intersection_ratio(a,b):
    inter=max(0,min(a[2],b[2])-max(a[0],b[0]))*max(0,min(a[3],b[3])-max(a[1],b[1]))
    return inter/max(1,min((a[2]-a[0])*(a[3]-a[1]),(b[2]-b[0])*(b[3]-b[1])))

def scan(engine, image):
    h,w=image.height,image.width
    raw=[]
    for wi,(a,b) in enumerate(window_ranges(h),1):
        arr=np.asarray(image.crop((0,a,w,b)).convert("RGB"))[:,:,::-1].copy()
        rows,_=engine(arr)
        for r in rows if rows is not None else []:
            if len(r)<3 or not isinstance(r[1],str) or not r[1].strip():
                continue
            points=[[round(float(x),2),round(float(y)+a,2)] for x,y in r[0]]
            if not all(math.isfinite(v) for pt in points for v in pt):
                raise ValueError("Nonfinite OCR polygon")
            box=[max(0,min(w,min(x for x,y in points))),max(0,min(h,min(y for x,y in points))),
                 max(0,min(w,max(x for x,y in points))),max(0,min(h,max(y for x,y in points)))]
            conf=float(r[2])
            if box[2]<=box[0] or box[3]<=box[1] or not 0<=conf<=1:
                raise ValueError("Invalid OCR box/confidence")
            raw.append({"observation_id":len(raw)+1,"window":wi,"text":r[1],
                        "polygon":points,"bbox":box,"confidence":round(conf,6),
                        "window_edge_distance":round(min(box[1]-a,b-box[3]),2)})
    # Prefer non-clipped, higher-confidence observations. Preserve every original observation.
    ordered=sorted(raw,key=lambda r:(r["window_edge_distance"]>12,r["confidence"],r["window_edge_distance"]),reverse=True)
    accepted=[]
    for r in ordered:
        duplicates=[p for p in accepted if r["window"]!=p["window"] and
                    (iou(r["bbox"],p["bbox"])>=.72 or
                     (r["text"].strip()==p["text"].strip() and intersection_ratio(r["bbox"],p["bbox"])>=.80))]
        if duplicates:
            p=max(duplicates,key=lambda p:iou(p["bbox"],r["bbox"]))
            p["observation_ids"].append(r["observation_id"])
            if p["text"]!=r["text"]:
                p["conflicting_observations"]=True
            continue
        p=dict(r)
        p["observation_ids"]=[r["observation_id"]]
        p["conflicting_observations"]=False
        accepted.append(p)
    # Line-level reading order: cluster nearly horizontal peers, then x.
    accepted.sort(key=lambda r:((r["bbox"][1]+r["bbox"][3])/2,r["bbox"][0]))
    groups=[]
    for p in accepted:
        y=(p["bbox"][1]+p["bbox"][3])/2
        height=p["bbox"][3]-p["bbox"][1]
        if groups and abs(y-groups[-1][0]) <= min(12,max(3,height*.20)):
            groups[-1][1].append(p)
        else:
            groups.append((y,[p]))
    lines=[p for _,g in groups for p in sorted(g,key=lambda r:r["bbox"][0])]
    for i,p in enumerate(lines,1):
        p["id"]=f"L{i:03}"
        p["needs_review"]=p["confidence"]<LOW_CONFIDENCE or p["conflicting_observations"]
    return raw,lines

def classify(lines,w,h):
    # Conservative geometry heuristic, not semantic ground truth. Never synthesize text.
    roles={k:[] for k in ROLES}
    if not lines: return roles
    def ht(p): return p["bbox"][3]-p["bbox"][1]
    def is_cjk(p): return bool(re.search(r"[\u3400-\u9fff]",p["text"]))
    cjk=[p for p in lines if is_cjk(p) and len(p["text"].strip())>=2]
    typical=statistics.median([ht(p) for p in lines])
    top=[p for p in cjk if p["bbox"][1]<=h*.32]
    titles=[]
    if top:
        biggest=max(ht(p) for p in top)
        choices=[p for p in top if ht(p)>=max(biggest*.73,typical*1.12)]
        if not choices and biggest>=w*.038:
            choices=[p for p in top if ht(p)>=biggest*.90]
        if choices:
            first=min(choices,key=lambda p:p["bbox"][1])
            titles=[p for p in choices if abs(p["bbox"][1]-first["bbox"][1])<=max(ht(first)*1.45,w*.075)]
    title_ids={p["id"] for p in titles}
    last=max((p["bbox"][3] for p in titles),default=-1)
    subtitles=[p for p in cjk if p["id"] not in title_ids and last>=0 and
               last-w*.018<=p["bbox"][1]<=last+w*.12 and ht(p)>=typical*.8 and
               ht(p)<=max(ht(q) for q in titles)*1.05][:3]
    subtitle_ids={p["id"] for p in subtitles}
    for p in lines:
        key=p["id"]
        if key in title_ids: role="title"
        elif key in subtitle_ids: role="subtitle"
        elif is_cjk(p) and ht(p)>=max(typical*1.30,w*.030) and len(p["text"])>=2:
            role="emphasis"
        elif is_cjk(p) and len(p["text"])>=5: role="description"
        else: role="other"
        roles[role].append(key)
    return roles

def render(out,meta,records,manifest,reviewed):
    full=[f"商品：{meta['product_id']}","来源：C2语义分屏实验；OCR原文，未经人工逐字校验。",""]
    core=[f"商品：{meta['product_id']}","核心文案为原文选择，不是改写；分类待独立验收。",""]
    sections=[]
    for r in records:
        sid=r["screen_id"]
        lookup={l["id"]:l for l in r["lines"]}
        full.extend([f"【{sid} | y={r['y0']}–{r['y1_exclusive']}】"])
        core.append(f"【{sid}】")
        fields=[]
        for role in ROLES:
            selected=[lookup[l] for l in r["roles"][role]]
            if not selected: continue
            full.append(LABELS[role]+"：")
            if role in ("title","subtitle","emphasis"): core.append(LABELS[role]+"：")
            for p in selected:
                note=" [待核]" if p["needs_review"] else ""
                full.append(p["text"]+note)
                if role in ("title","subtitle","emphasis"): core.append(p["text"]+note)
            fields.append('<div class="field"><h3>'+LABELS[role]+'</h3>'+
                "".join('<p class="'+("uncertain" if p["needs_review"] else "")+'">'+html.escape(p["text"])+' <small>'+html.escape(p["id"])+' · '+f'{p["confidence"]:.2f}'+(" · 待核" if p["needs_review"] else "")+'</small></p>' for p in selected)+"</div>")
        if not r["lines"]:
            full.append("未检测到文字，待核"); core.append("未检测到文字，待核")
        full.append("");core.append("")
        sections.append(f'<section><div class="visual"><a href="screens/{sid}.png" target="_blank"><img loading="lazy" src="screens/{sid}.png" alt="{sid}"></a></div><div class="copy"><h2>{sid} <small>Y {r["y0"]}–{r["y1_exclusive"]}</small></h2><p class="status">{html.escape(r["classification_status"])} · {len(r["lines"])} 个文字框</p>{"".join(fields) or "<p>未识别到文字，待核</p>"}</div></section>')
    if not reviewed:
        status="OCR和文字层级为自动草稿；语义边界及识别结果未经独立人工验收。P03/P04 边界待复核。"
    else:
        status="已纳入Agent按OCR证据的文字层级复核，仍未通过独立人工验收；P03/P04边界待复核。"
    page='''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>详情页智能解析</title><style>
*{box-sizing:border-box}body{margin:0;background:#f1f3f7;font:15px/1.65 system-ui,"Microsoft YaHei",sans-serif;color:#263141}main{max-width:1320px;margin:auto;padding:24px}h1{font-size:29px;margin:0 0 6px}.intro{background:white;padding:18px 22px;border:1px solid #dce2ea;border-radius:12px;margin-bottom:18px}a{color:#175aab}nav a{margin-right:18px}section{display:grid;grid-template-columns:minmax(0,46%) minmax(0,54%);gap:0;background:white;margin:16px 0;border:1px solid #dce2ea;border-radius:12px;overflow:hidden;align-items:start}.visual{background:#e9edf2;padding:12px}.visual img{display:block;width:100%;height:auto}.copy{padding:20px;min-width:0}h2{font-size:23px;margin:0}.status,small{font-size:12px;color:#64748b}h3{font-size:14px;color:#42678e;margin:0 0 5px}.field{padding:10px 0;border-bottom:1px solid #edf0f5}.field p{margin:4px 0;overflow-wrap:anywhere}.uncertain{color:#a65f12}.note{color:#855321;background:#fff7e7;padding:8px 12px;border-radius:5px}@media(max-width:760px){main{padding:8px}section{grid-template-columns:1fr}.copy{padding:16px}}</style><main>'''
    page+=f'<div class="intro"><h1>详情页智能解析</h1><p>商品 {html.escape(meta["product_id"])} · {meta["width"]} × {meta["height"]} px · {len(records)} 屏 · {sum(len(r["lines"]) for r in records)} 个文字框</p><p class="note">{status}</p><nav><a href="01-完整文案.txt">完整文案</a><a href="02-核心文案.txt">核心文案</a><a href="03-结构化文案.json">结构化JSON</a><a href="manifest.json">验收清单</a></nav></div>'+''.join(sections)+'</main></html>'
    return {"01-完整文案.txt":"\n".join(full)+"\n","02-核心文案.txt":"\n".join(core)+"\n","index.html":page}
