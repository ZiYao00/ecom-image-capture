#!/usr/bin/env python3
"""Compile image-grounded layout proposals against frozen OCR evidence.
Provider-neutral, occurrence-level, no model/installation/Eagle/source changes.
Input is a verified previous report and a semantic proposal with exact line IDs.
"""
from pathlib import Path
from collections import Counter, defaultdict
import argparse, hashlib, html, json, math, os, re, sys, time, unicodedata
from PIL import Image
import detail_analysis as da
import detail_candidate as dc
from copy_layout_prepare import BASE

VERSION="copy-layout-v2.0-candidate"
KINDS={
 "T":("title",["title"]), "S":("subtitle",["subtitle"]),
 "H":("section_heading",["heading"]), "B":("benefit",["emphasis","description","embedded_text"]),
 "P":("parameter",["label","value"]), "K":("instruction_step",["heading","description","embedded_text"]),
 "R":("body",["description"]), "A":("auxiliary",["text"]), "F":("footnote",["text"]),
 "D":("decoration",["text"]), "L":("brand_or_series",["text"]),
 "I":("embedded_text",["text"]), "U":("uncertain",["text"]), "X":("ocr_artifact",["text"])
}
LABEL={"title":"大标题","subtitle":"副标题","section_heading":"分区标题","benefit":"卖点组","parameter":"参数","instruction_step":"操作步骤","body":"说明文案","auxiliary":"辅助文案","footnote":"备注 / 提醒","decoration":"装饰文字","brand_or_series":"品牌 / 系列标识","embedded_text":"画面内嵌文字","uncertain":"待核文字","ocr_artifact":"疑似重复 / 图形误检"}
NONCORE={"decoration","brand_or_series","embedded_text","uncertain","ocr_artifact"}
FIELD_LABEL={"title":"大标题","subtitle":"副标题","heading":"标题","emphasis":"卖点强调","description":"对应描述","embedded_text":"画面内嵌文字","label":"参数项","value":"参数值","text":"文字"}
def read(p):return da.read_json(p)
def digest(p):return da.sha(p)
def esc(t):return html.escape(str(t),quote=True)
def rel(path,start):return os.path.relpath(path,start).replace("\\","/")
def normal(t):return "".join(c for c in unicodedata.normalize("NFKC",str(t)).casefold() if c.isalnum())
def union(boxes):return [min(b[0] for b in boxes),min(b[1] for b in boxes),max(b[2] for b in boxes),max(b[3] for b in boxes)] if boxes else None
def pos(b,w,h):return [round(b[0]/w,4),round(b[1]/h,4),round(b[2]/w,4),round(b[3]/h,4)]
def ids(s):
    if not s:return []
    out=[]
    for n in s.split(","):
        if not re.fullmatch(r"\d+",n):raise ValueError("Invalid line number "+n)
        out.append("L"+n.zfill(3))
    return out
def join_text(lines,role):
    ts=[l["text"] for l in lines]
    if not ts:return ""
    if role=="embedded_text":return "\n".join(ts)
    if role in ("description","text") and len(ts)>1:
        ret=ts[0]
        for a,b in zip(ts,ts[1:]):
            # Preserve distinct short display phrases; merge clear prose wraps.
            if a.endswith(("。","！","？","!","?","；",";")): sep="\n"
            elif a.endswith(("，",",","：",":","、","（","(")) or len(a)>=14: sep=" " if a[-1:].isascii() and b[:1].isascii() and a[-1:].isalnum() and b[:1].isalnum() else ""
            elif all(c.isascii() for c in a+b):sep=" "
            else:sep="\n"
            ret+=sep+b
        return ret
    return "\n".join(ts)
def field(raw,role,lookup,corrections,uncertain,consumed):
    lid=ids(raw)
    if not lid:return None
    if len(set(lid))!=len(lid) or any(k not in lookup for k in lid):raise ValueError("Unknown/duplicate ids: "+raw)
    if any(k in consumed for k in lid):raise ValueError("Line assigned more than once: "+raw)
    consumed.update(lid);lines=[lookup[k] for k in lid]
    original=[l["text"] for l in lines]
    txt=join_text(lines,role)
    correction=corrections.get(raw)
    issues=[l["id"] for l in lines if l.get("needs_review",False) or l.get("confidence",0)<.85 or l["id"] in uncertain]
    if correction:
        if not isinstance(correction,list) or len(correction)!=2 or not all(isinstance(v,str) and v.strip() for v in correction):raise ValueError("Invalid correction")
        txt=correction[0]
    return {"role":role,"text":txt,"ocr_line_ids":lid,"raw_text_lines":original,"bbox":union([l["bbox"] for l in lines]),"min_ocr_confidence":round(min(l["confidence"] for l in lines),6),"uncertain_ocr_line_ids":issues,"review_status":"agent_corrected_source" if correction else ("needs_review" if issues else "ocr_evidence"),"correction":({"kind":"source_visual_correction_or_supplement","raw_text_lines":original,"corrected_text":txt,"reason":correction[1]} if correction else None)}
def compile_screen(s,proposal):
    lookup={l["id"]:l for l in s["lines"]}
    if len(lookup)!=len(s["lines"]):raise ValueError("Duplicate OCR ID")
    if set(proposal.get("uncertain_line_ids",[]))-set(lookup):raise ValueError("Unknown uncertainty ID")
    corrected=set();consumed=set();blocks=[]
    corrections=proposal.get("corrections",{})
    uncertain=set(proposal.get("uncertain_line_ids",[]))
    supplements=proposal.get("supplements",[])
    section=None
    for raw in proposal["blocks"]:
        k,fields=raw.split(":",1)
        if k not in KINDS:raise ValueError("Unknown block kind "+k)
        kind,roles=KINDS[k];parts=fields.split("|")
        if len(parts)>len(roles):raise ValueError("Too many fields "+raw)
        vals=[]
        for part,role in zip(parts,roles):
            f=field(part,role,lookup,corrections,uncertain,consumed)
            if f:
                vals.append(f)
                if part in corrections:corrected.add(part)
        if not vals:raise ValueError("Empty block")
        block={"id":f"B{len(blocks)+1:03d}","kind":kind,"fields":vals,"bbox":union([f["bbox"] for f in vals]),"in_core":kind not in NONCORE,"parent_section":section,"layout_authority":"agent_visual_region"}
        if kind=="section_heading":section=block["id"];block["parent_section"]=None
        if kind=="title":section=None;block["parent_section"]=None
        if kind=="ocr_artifact":block["note"]="视觉判断为疑似重叠框、图形误识或重复；原始文字完整保留，不作直接删除。"
        if kind=="embedded_text":block["note"]="截图、包装或证书内文字，与详情页主文案分开；细小字尚待逐字核对。"
        blocks.append(block)
        for sup in supplements:
            if sup["after"]!=raw:continue
            role=sup["role"];b=sup["bbox"]
            if role not in LABEL or len(b)!=4 or not (0<=b[0]<b[2]<=s["width"] and 0<=b[1]<b[3]<=s["height"]):raise ValueError("Bad visual supplement")
            blocks.append({"id":f"B{len(blocks)+1:03d}","kind":role,"fields":[{"role":"text","text":sup["text"],"ocr_line_ids":[],"raw_text_lines":[],"bbox":b,"min_ocr_confidence":None,"uncertain_ocr_line_ids":[],"review_status":"agent_visual_only","correction":{"kind":"visual_only","corrected_text":sup["text"],"reason":sup["reason"]}}],"bbox":b,"in_core":role not in NONCORE,"parent_section":section,"layout_authority":"agent_visual_region"})
    if consumed!=set(lookup):raise ValueError("Missing evidence "+s["screen_id"]+" "+str(sorted(set(lookup)-consumed)))
    if corrected!=set(corrections):raise ValueError("Unapplied corrections "+str(set(corrections)-corrected))
    if sum(len([b for b in blocks if b["layout_authority"]=="agent_visual_region" and any(f["review_status"]=="agent_visual_only" for f in b["fields"])]) for _ in [0])!=len(supplements):raise ValueError("Unapplied supplement")
    for i,b in enumerate(blocks,1):b["reading_order"]=i;b["normalized_bbox"]=pos(b["bbox"],s["width"],s["height"])
    return {"screen_id":s["screen_id"],"width":s["width"],"height":s["height"],"y0":s["y0"],"y1_exclusive":s["y1_exclusive"],"screen_sha256":s["screen_sha256"],"reading_order":[b["id"] for b in blocks],"blocks":blocks,"raw_ocr_lines":s["lines"],"raw_ocr_observations":s.get("observations",[]),"legacy_roles":s.get("roles",{}),"review_note":proposal.get("note",""),"layout_review_status":"agent_visual_reviewed_not_independent","raw_line_count":len(lookup)}
def repeats(screens):
    # Repeated string is evidence, never a deletion decision.
    by=defaultdict(list)
    for s in screens:
        lookup={l["id"]:l for l in s["raw_ocr_lines"]}
        for b in s["blocks"]:
            for f in b["fields"]:
                for line in f["ocr_line_ids"]:
                    l=lookup[line];key=normal(l["text"])
                    if len(key)<2:continue
                    by[key].append({"screen":s["screen_id"],"block":b["id"],"line_id":line,"text":l["text"],"role":b["kind"],"field_role":f["role"],"bbox_normalized":pos(l["bbox"],s["width"],s["height"]),"relative_font_height":round((l["bbox"][3]-l["bbox"][1])/s["width"],4),"core_included":b["in_core"] and f["role"]!="embedded_text"})
                if not f["ocr_line_ids"]:
                    key=normal(f["text"])
                    if len(key)>=2:by[key].append({"screen":s["screen_id"],"block":b["id"],"line_id":None,"text":f["text"],"role":b["kind"],"field_role":f["role"],"bbox_normalized":pos(f["bbox"],s["width"],s["height"]),"relative_font_height":round((f["bbox"][3]-f["bbox"][1])/s["width"],4),"core_included":b["in_core"],"visual_only":True})
    out=[]
    for key,occ in by.items():
        n=len(set(o["screen"] for o in occ))
        if n<2:continue
        roles=Counter(o["role"] for o in occ)
        mixed=any(o["core_included"] for o in occ) and any(not o["core_included"] for o in occ)
        out.append({"normalized_text":key,"display_text":occ[0]["text"],"screen_count":n,"occurrence_count":len(occ),"roles":dict(roles),"mixed_core_and_noncore":mixed,"decision":"per_occurrence_visual_role_not_global_dedup","occurrences":occ})
    return sorted(out,key=lambda o:(-o["screen_count"],-o["occurrence_count"],o["normalized_text"]))
def core_fields(b):
    return [f for f in b["fields"] if f["role"]!="embedded_text"]
def plain(data,core=False):
    chunks=[f"商品：{data['product_id']}","文案解析 V2｜按版式区域阅读；原图转录，非产品事实核验。","Agent 版式复核候选；非独立逐字验收。",""]
    for s in data["screens"]:
        chunks.append(f"【{s['screen_id']}】")
        for b in s["blocks"]:
            if core and not b["in_core"]:continue
            fs=core_fields(b) if core else b["fields"]
            if not fs:continue
            if b["kind"] in ("benefit","instruction_step"):
                chunks.append("  "+LABEL[b["kind"]]+"：")
                for f in fs:chunks.append("    "+FIELD_LABEL[f["role"]]+"："+f["text"]+(" [待核]" if f["review_status"]=="needs_review" else ""))
            elif b["kind"]=="parameter":
                chunks.append("  参数："+"：".join(f["text"] for f in fs))
            else:chunks.append("  "+LABEL[b["kind"]]+"："+" ".join(f["text"] for f in fs)+(" [待核]" if any(f["review_status"]=="needs_review" for f in fs) else ""))
        if s["review_note"] and not core:chunks.append("  复核备注："+s["review_note"])
        chunks.append("")
    return "\n".join(chunks)+"\n"
CSS="""*{box-sizing:border-box}body{margin:0;background:#f4f6f8;color:#263445;font:15px/1.65 system-ui,"Microsoft YaHei",sans-serif}main{max-width:1440px;margin:auto;padding:22px}header,.screen,.summary,.repeat{background:white;border:1px solid #dce3eb;border-radius:12px;overflow:hidden;margin:16px 0}header,.summary,.repeat{padding:20px}h1{font-size:28px;margin:0}h2{font-size:20px;margin:0 0 8px}h3{font-size:17px;margin:0 0 6px}nav a{margin-right:16px}a{color:#205caa}p{margin:6px 0}.note{background:#fff6e2;color:#81551d;padding:10px;border-radius:6px}.meta{color:#647487;font-size:13px}.screen-head{padding:14px 18px;background:#f9fafc;border-bottom:1px solid #e2e7ec;display:flex;align-items:center;justify-content:space-between;gap:10px}.screen-head h2{margin:0}.split{display:grid;grid-template-columns:minmax(0,43%) minmax(0,57%);align-items:start}.image{background:#e8edf2;padding:12px}.image img{width:100%;display:block;height:auto}.content{padding:20px;min-width:0}.block{margin:0 0 12px;padding:10px 12px;border-radius:7px;border-left:3px solid #d9e3ee;background:#f8fafc;overflow-wrap:anywhere}.block.title{border-left-color:#245c97;background:#edf4fa}.block.subtitle{background:white;border-left-color:#86a3c5}.block.benefit{border-left-color:#238c72;background:#f0f8f5}.block.instruction_step{border-left-color:#8a6cb0;background:#f7f4fb}.block.parameter{border-left-color:#7c8b9d;background:#f6f8fa}.block.footnote{border-left-color:#b68a42;background:#fff8eb}.block.section_heading{border-left-color:#405f82;background:#eef2f6}.kind{font-size:12px;font-weight:700;color:#597089;display:flex;justify-content:space-between;gap:8px}.title .text{font-size:25px;font-weight:700;line-height:1.35}.subtitle .text{font-size:19px;font-weight:600}.field{margin:4px 0}.field.emphasis .text,.field.heading .text{font-weight:700;font-size:17px}.fieldlabel{font-size:12px;color:#687b8d}.text{white-space:pre-wrap;overflow-wrap:anywhere}.aux{color:#526374;background:#f2f4f6}.aux .text{font-size:13px}.flag{color:#a26b13;font-size:12px;margin-left:8px}.evidence{font-size:12px;color:#687b8d;white-space:pre-wrap;overflow-wrap:anywhere}details{margin:9px 0}summary{cursor:pointer;color:#34648d;font-size:13px}summary:hover{text-decoration:underline}.metrics{display:flex;flex-wrap:wrap;gap:14px}.metric{border:1px solid #e2e7ec;padding:10px 16px;border-radius:7px;min-width:120px}.metric b{display:block;font-size:25px;color:#294963}.metric span{font-size:12px;color:#697b8d}table{width:100%;border-collapse:collapse;word-break:break-word;font-size:13px}td,th{padding:8px;text-align:left;border-bottom:1px solid #e3e7ee}.nowrap{white-space:nowrap}.toggle{display:flex;gap:8px;flex-wrap:wrap;margin:12px 0}button{border:1px solid #d5dfe8;border-radius:6px;background:white;padding:6px 10px;cursor:pointer;color:#284b6e;font:inherit}button.active{background:#e7f0fa;border-color:#9eb9d4}.old{white-space:pre-wrap;font-size:14px;background:#f6f7f9;padding:10px;overflow-wrap:anywhere}.allmode .noncore{display:block}.coremode .noncore{display:none}.noncore{margin-bottom:8px} .oldmode .newcopy{display:none}.oldmode .oldcopy{display:block}.oldcopy{display:none}.allmode .noncore-embedded{display:block}.coremode .noncore-embedded{display:none}@media(max-width:800px){main{padding:9px}.split{grid-template-columns:1fr}.image{padding:8px}.content{padding:12px}.screen-head{padding:10px}.title .text{font-size:22px}}"""
def show_field(f):
    status=f["review_status"];tag=('<span class="flag">视觉校正</span>' if status=="agent_corrected_source" else '<span class="flag">视觉补录</span>' if status=="agent_visual_only" else '<span class="flag">待核</span>' if status=="needs_review" else "")
    extra=""
    if f["correction"] or status=="needs_review":
        reason=f["correction"]["reason"] if f["correction"] else "低置信度、冲突或视觉判断存在疑点。"
        extra='<details><summary>来源与复核说明</summary><div class="evidence">'+esc(reason)+"\n"+esc("\n".join(f["raw_text_lines"]))+"</div></details>"
    cls="field "+f["role"]+(" noncore-embedded" if f["role"]=="embedded_text" else "")
    return f'<div class="{cls}"><div class="fieldlabel">{esc(FIELD_LABEL.get(f["role"],f["role"]))}{tag}</div><div class="text">{esc(f["text"])}</div>{extra}</div>'
def render_html(data,dest,screenbase,old):
    rows=[]
    for s in data["screens"]:
        sid=s["screen_id"];path=rel(screenbase/(sid+".png"),dest)
        blocks=[]
        for b in s["blocks"]:
            nc=" aux noncore" if not b["in_core"] else ""
            fields="".join(show_field(f) for f in b["fields"])
            evidence=", ".join(i for f in b["fields"] for i in f["ocr_line_ids"])
            n=f'{b["reading_order"]:02d}'
            blocks.append(f'<div class="block {b["kind"]}{nc}" data-order="{n}" id="{sid}-{b["id"]}"><div class="kind"><span>{n} · {esc(LABEL[b["kind"]])}</span><span class="meta">{esc(evidence or "视觉补录")}</span></div>{fields}</div>')
        oldroles=s["legacy_roles"];lu={l["id"]:l for l in s["raw_ocr_lines"]}
        old_text="\n\n".join(LABEL.get(k,k)+"：\n"+"\n".join(lu[i]["text"] for i in v if i in lu) for k,v in oldroles.items() if v)
        raw="".join(f'<tr><td>{esc(l["id"])}</td><td>{esc(l["text"])}</td><td>{l["confidence"]:.3f}</td><td>{esc(str([round(x) for x in l["bbox"]]))}</td></tr>' for l in s["raw_ocr_lines"])
        note='<p class="note">'+esc(s["review_note"])+'</p>' if s["review_note"] else ""
        rows.append(f'<section class="screen" id="{sid}"><div class="screen-head"><h2>{sid}</h2><span class="meta">{s["width"]} × {s["height"]} · 原图 {s["raw_line_count"]} 框</span></div><div class="split"><div class="image"><a href="{esc(path)}" target="_blank"><img loading="lazy" src="{esc(path)}" alt="{sid}"></a></div><div class="content"><div class="newcopy">{note}{"".join(blocks)}</div><div class="oldcopy"><h3>旧版按类别汇总</h3><div class="old">{esc(old_text)}</div></div><details><summary>查看全部原始 OCR 文字框（{s["raw_line_count"]}）</summary><table><tr><th>ID</th><th>原始识别文字</th><th>置信度</th><th>坐标</th></tr>{raw}</table></details></div></div></section>')
    metrics=data["metrics"]
    mhtml="".join(f'<div class="metric"><b>{v}</b><span>{esc(k)}</span></div>' for k,v in [("分屏",metrics["screens"]),("原始 OCR 框保留",metrics["raw_lines"]),("卖点组",metrics["benefit_groups"]),("明确视觉校正",metrics["corrected_fields"]),("跨屏重复候选",metrics["repeated_strings"])])
    repeat_rows=[]
    for r in data["cross_screen_repetitions"]:
        labels="、".join(LABEL.get(k,k)+" "+str(v) for k,v in r["roles"].items())
        occurrences="、".join(f'{o["screen"]}:{LABEL.get(o["role"],o["role"])}' for o in r["occurrences"])
        repeat_rows.append(f'<tr><td>{esc(r["display_text"])}</td><td>{r["screen_count"]}</td><td>{esc(labels)}</td><td>{("不同角色，保留核心出现" if r["mixed_core_and_noncore"] else "按出现位置保留/归类")}</td><td>{esc(occurrences)}</td></tr>')
    nav=" ".join(f'<a href="#{s["screen_id"]}">{s["screen_id"]}</a>' for s in data["screens"])
    return f'<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{esc(data["product_id"])} 文案解析 V2</title><style>{CSS}</style></head><body class="coremode"><main><header><h1>详情页文案解析 V2 · {esc(data["product_id"])}</h1><p class="meta">原图分屏保持不变 · OCR 证据融合视觉版式复核 · 新旧对照</p><p class="note">候选报告：根据实际版式阅读，卖点与描述绑定，重复内容按出现位置判断；并非逐字独立验收。原始文案和数值仅做转录。未核小字、错误候选和重复框全部保留。</p><div class="metrics">{mhtml}</div><nav><a href="01-完整文案.txt">完整文案</a><a href="02-核心文案.txt">核心文案</a><a href="03-结构化文案.json">结构化JSON</a><a href="{esc(rel(old/"index.html",dest))}" target="_blank">旧报告原页</a><a href="#repeats">跨屏重复分析</a></nav><div class="toggle"><button id="bcore" class="active" onclick="mode(\'core\')">核心文案</button><button id="ball" onclick="mode(\'all\')">全部版式文字</button><button id="bold" onclick="mode(\'old\')">旧版对照</button></div><nav>{nav}</nav></header>{"".join(rows)}<section class="repeat" id="repeats"><h2>跨屏重复文字：按每次出现判断</h2><p class="meta">重复频率仅作候选线索；JSON保留每次出现的坐标、相对字高、角色与核心文案归属。</p><table><tr><th>文字</th><th>屏数</th><th>出现角色</th><th>处理原则</th><th>出现位置</th></tr>{"".join(repeat_rows)}</table></section></main><script>function mode(m){{document.body.className=m+"mode";for(const x of ["core","all","old"])document.getElementById("b"+x).classList.toggle("active",x===m);}}</script></body></html>'
def verify_report(old,expected_pid=None):
    old=Path(old).resolve()
    j=read(old/"03-结构化文案.json");manifest=read(old/"manifest.json")
    pid=j["product_id"]
    if expected_pid and expected_pid!=pid:raise ValueError("Product mismatch")
    if not manifest.get("pixel_reconstruction_exact"):raise ValueError("No frozen pixel proof")
    for f in manifest["files"]+manifest.get("screens",[]):
        if digest(old/f["path"])!=f["sha256"]:raise ValueError("Frozen manifest mismatch "+f["path"])
    base=old.parent/"screens" if old.name=="reviewed" else old/"screens"
    if len(j["screens"])!=manifest["screen_count"]:raise ValueError("Screen count mismatch")
    y=0
    for s in j["screens"]:
        f=base/(s["screen_id"]+".png")
        if digest(f)!=s["screen_sha256"] or s["y0"]!=y:raise ValueError("Screen mismatch")
        with Image.open(f) as im:
            if im.size!=(s["width"],s["height"]):raise ValueError("Dimension mismatch")
        y=s["y1_exclusive"]
    frozen={"product_id":pid,"old_manifest_sha256":digest(old/"manifest.json"),"old_json_sha256":digest(old/"03-结构化文案.json"),"source_sha256":j["source_sha256"],"screens":[{"id":s["screen_id"],"sha256":s["screen_sha256"]} for s in j["screens"]]}
    return j,base,frozen
def compile_report(old,dest,proposal_path):
    old,dest,proposal_path=Path(old),Path(dest),Path(proposal_path)
    j,base,frozen=verify_report(old)
    p=read(proposal_path)
    if p.get("schema")!=2 or p.get("product_id")!=j["product_id"] or p.get("frozen_inputs")!=frozen:raise ValueError("Unbound proposal/source")
    if set(p["screens"])!={s["screen_id"] for s in j["screens"]}:raise ValueError("Proposal screen coverage")
    screens=[compile_screen(s,p["screens"][s["screen_id"]]) for s in j["screens"]]
    rep=repeats(screens);blocks=[b for s in screens for b in s["blocks"]];fields=[f for b in blocks for f in b["fields"]]
    metrics={"screens":len(screens),"raw_lines":sum(s["raw_line_count"] for s in screens),"assigned_lines":sum(len(f["ocr_line_ids"]) for f in fields),"blocks":len(blocks),"benefit_groups":sum(b["kind"]=="benefit" for b in blocks),"paired_benefit_groups":sum(b["kind"]=="benefit" and {f["role"] for f in b["fields"]}>={"emphasis","description"} for b in blocks),"instruction_steps":sum(b["kind"]=="instruction_step" for b in blocks),"corrected_fields":sum(f["review_status"]=="agent_corrected_source" for f in fields),"visual_only_fields":sum(f["review_status"]=="agent_visual_only" for f in fields),"uncertain_fields":sum(f["review_status"]=="needs_review" for f in fields),"noncore_blocks":sum(not b["in_core"] for b in blocks),"repeated_strings":len(rep),"mixed_role_repetitions":sum(r["mixed_core_and_noncore"] for r in rep)}
    if metrics["raw_lines"]!=metrics["assigned_lines"]:raise ValueError("Evidence lost")
    data={"schema_version":2,"version":VERSION,"product_id":j["product_id"],"source_sha256":j["source_sha256"],"frozen_inputs":frozen,"provider":p["provider"],"proposal_sha256":digest(proposal_path),"review_scope":p["review_scope"],"human_verified":False,"reading_order_policy":"visual region top-down; same row left-right; within group natural order; no global category sort","core_policy":"exclude only occurrence role decoration/brand_or_series/embedded/uncertain/artifact; keep meaningful repeated text and paired descriptions","metrics":metrics,"cross_screen_repetitions":rep,"screens":screens}
    dest.mkdir(parents=True,exist_ok=True)
    files={"01-完整文案.txt":plain(data),"02-核心文案.txt":plain(data,True),"03-结构化文案.json":json.dumps(data,ensure_ascii=False,indent=2,allow_nan=False)+"\n","index.html":render_html(data,dest,base,old)}
    for name,value in files.items():dc.ensure_text(dest/name,value)
    receipt={"status":"candidate_compiled","version":VERSION,"human_verified":False,"product_id":j["product_id"],"metrics":metrics,"source_sha256":j["source_sha256"],"frozen_inputs":frozen,"proposal_sha256":digest(proposal_path),"compiler_sha256":digest(Path(__file__)),"files":[{"path":n,"sha256":digest(dest/n)} for n in files],"source_screens":[{"path":rel(base/(s["screen_id"]+".png"),dest),"sha256":s["screen_sha256"]} for s in screens]}
    dc.ensure_json(dest/"manifest.json",receipt)
    return receipt
