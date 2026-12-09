#!/usr/bin/env python3
"""Read-only repeat-family evidence for V2. Never modifies approved text or roles."""
from collections import defaultdict, Counter
from pathlib import Path
import argparse, html, json, re, unicodedata
from difflib import SequenceMatcher
import copy_layout_v2 as v
import detail_candidate as dc
import copy_workflow as wf

VERSION="repeat-evidence-0.1"
def normal(s):return v.normal(s)
def raw_key(r):return normal(r["text"])
def sim(a,b):
    return SequenceMatcher(None,a,b,autojunk=False).ratio()
def latin(s):return bool(re.fullmatch("[a-z]{8,}",s))
def geom(a,b):
    # Only similar short series/label boxes, never numbers, Chinese or core-role text.
    ah,bh=a["height"],b["height"]
    aw,bw=a["width"],b["width"]
    return min(ah,bh)/max(ah,bh,1e-9)>=.65 and min(aw,bw)/max(aw,bw,1e-9)>=.65
def raw_items(screens):
    rows=[]
    for s in screens:
        for l in s.get("lines",s.get("raw_ocr_lines",[])):
            x0,y0,x1,y1=l["bbox"]
            rows.append({"screen":s["screen_id"],"id":l["id"],"text":l["text"],"bbox":l["bbox"],"height":round((y1-y0)/s["width"],5),"width":round((x1-x0)/s["width"],5),"relative_y":round(y0/s["height"],5),"confidence":l["confidence"]})
    return rows
def candidates(screens):
    raw=raw_items(screens);groups=defaultdict(list)
    for x in raw:
        k=raw_key(x)
        if len(k)>=2:groups[k].append(x)
    exact=[{"key":k,"occurrences":r} for k,r in groups.items() if len({x["screen"] for x in r})>=2]
    # Candidate-only complete-link fuzzy groups of Latin strings. Prevent chain merges.
    clusters=[]
    for key in sorted(k for k in groups if latin(k)):
        eligible=[]
        for i,c in enumerate(clusters):
            if all(sim(key,k)>=.86 and abs(len(key)-len(k))<=2 and any(geom(a,b) and abs(a["relative_y"]-b["relative_y"])<=.12 and a["screen"]!=b["screen"] for a in groups[key] for b in groups[k]) for k in c):
                eligible.append(i)
        if len(eligible)==1:clusters[eligible[0]].append(key)
        else:clusters.append([key])
    fuzzy=[{"keys":c,"occurrences":[x for k in c for x in groups[k]],"status":"candidate_only_visual_confirmation_required"} for c in clusters if len(c)>1]
    return {"version":VERSION,"policy":"exact raw candidates plus conservative Latin geometry/text similarity; no semantic role or deletion decisions","exact":sorted(exact,key=lambda x:(-len(x["occurrences"]),x["key"])),"fuzzy":fuzzy}
def families(data):
    groups=defaultdict(list)
    for s in data["screens"]:
        lookup={r["id"]:r for r in s["raw_ocr_lines"]}
        for b in s["blocks"]:
            for f in b["fields"]:
                key=normal(f["text"])
                if len(key)<2:continue
                raw=[lookup[i]["text"] for i in f["ocr_line_ids"]]
                groups[key].append({"screen":s["screen_id"],"block":b["id"],"field_role":f["role"],"block_kind":b["kind"],"core":bool(b["in_core"] and f["role"]!="embedded_text"),"text":f["text"],"raw":raw,"raw_ids":f["ocr_line_ids"],"review_status":f["review_status"],"bbox":f["bbox"]})
    result=[]
    for k,occ in groups.items():
        n=len({o["screen"] for o in occ})
        if n<2:continue
        aliases=sorted({r for o in occ for r in o["raw"] if normal(r)!=k})
        result.append({"key":k,"text":occ[0]["text"],"screen_count":n,"occurrence_count":len(occ),"raw_variants":aliases,"core_count":sum(o["core"] for o in occ),"noncore_count":sum(not o["core"] for o in occ),"roles":dict(Counter(o["block_kind"] for o in occ)),"occurrences":occ})
    return sorted(result,key=lambda x:(-x["screen_count"],x["key"]))
def render(d,old,out):
    e=lambda x:html.escape(str(x),quote=True)
    rows=[]
    for r in d["families"]:
        roles="、".join(f"{k}:{n}" for k,n in r["roles"].items())
        occ="、".join(f'{o["screen"]}/{o["block"]}' for o in r["occurrences"])
        rows.append(f'<tr><td>{e(r["text"])}</td><td>{r["screen_count"]}</td><td>{e(" / ".join(r["raw_variants"]) or "—")}</td><td>{r["core_count"]} / {r["noncore_count"]}</td><td>{e(roles)}</td><td>{e(occ)}</td></tr>')
    c=[]
    for r in d["raw_candidates"]["fuzzy"]:
        occ="、".join(f'{o["screen"]}:{o["text"]}' for o in r["occurrences"])
        c.append(f'<tr><td>{e(" / ".join(r["keys"]))}</td><td>{e(occ)}</td></tr>')
    link=v.rel(old/"index.html",out)
    return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>跨屏重复文字复核</title><style>body{font:15px/1.65 system-ui,"Microsoft YaHei",sans-serif;color:#233348;background:#f5f7fa;margin:0}main{max-width:1350px;margin:auto;padding:24px}section{background:white;padding:18px;margin:14px 0;border:1px solid #dae2eb;border-radius:9px}h1{font-size:26px}h2{font-size:19px}table{border-collapse:collapse;width:100%;word-break:break-word}td,th{padding:9px;border-bottom:1px solid #e2e6ed;text-align:left;vertical-align:top}a{color:#1c5b99}.note{color:#755321;background:#fff6df;padding:10px}</style><main><section><h1>跨屏文字归并 · '+e(d["product_id"])+'</h1><p class="note">原报告及核心文案不变。确认族来自V2已校正字段的规范化文本；原始OCR模糊族仅提示视觉复核，绝不自动过滤。</p><a href="'+e(link)+'">原V2图文报告</a>　<a href="repetition-review.json">完整证据JSON</a></section><section><h2>校正后重复族</h2><table><tr><th>规范文案</th><th>屏数</th><th>OCR原文变体</th><th>核心 / 非核心次数</th><th>角色</th><th>位置</th></tr>'+''.join(rows)+'</table></section><section><h2>未确认模糊候选</h2><table><tr><th>候选词</th><th>原始出现位置</th></tr>'+(''.join(c) or '<tr><td colspan="2">无</td></tr>')+'</table></section></main></html>'
def deliver(report,out):
    report=wf.inside(report,wf.BASE);out=wf.inside(out,wf.BASE)
    if out==report or out.is_relative_to(report):raise ValueError("Separate evidence destination required")
    m=wf.output_verify(report)
    data=v.read(report/"03-结构化文案.json")
    result={"schema":1,"version":VERSION,"product_id":data["product_id"],"source_report_sha256":v.digest(report/"manifest.json"),"source_json_sha256":v.digest(report/"03-结构化文案.json"),"human_verified":False,"raw_candidates":candidates(data["screens"]),"families":families(data),"policy":"retain original report and occurrence-level roles; confirmed text families depend on V2 visual transcription, fuzzy families never automatically delete"}
    out.mkdir(parents=True,exist_ok=True)
    dc.ensure_json(out/"repetition-review.json",result)
    dc.ensure_text(out/"index.html",render(result,report,out))
    return {"product_id":data["product_id"],"families":len(result["families"]),"families_with_raw_variants":sum(bool(r["raw_variants"]) for r in result["families"]),"fuzzy_candidates":len(result["raw_candidates"]["fuzzy"]),"report":str(out/"index.html")}
def main():
    ap=argparse.ArgumentParser();ap.add_argument("--report",required=True);ap.add_argument("--out",required=True);a=ap.parse_args()
    print(json.dumps(deliver(Path(a.report),Path(a.out)),ensure_ascii=False))
if __name__=="__main__":main()
