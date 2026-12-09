#!/usr/bin/env python3
"""Generic host-assisted copy-layout candidate workflow. No VLM credentials or network.
Existing candidate segmentation and OCR are reused; a semantic provider must supply
an evidence-bound proposal. Never substitute geometric OCR rules for visual acceptance.
"""
from pathlib import Path
from collections import defaultdict
import argparse, json, re, os, sys, time
import detail_candidate as dc
import copy_layout_v2 as v
import copy_layout_prepare as prep

ROOT=prep.ROOT
BASE=prep.BASE
VERSION="copy-workflow-0.1"
def inside(p,root):
    p=Path(p).resolve();root=Path(root).resolve()
    if not p.is_relative_to(root):raise ValueError("Path outside project output scope")
    return p
def old_path(p):
    p=inside(p,BASE)
    if not (p/"manifest.json").is_file():raise ValueError("Completed OCR report required")
    return p
def work_path(p):
    p=inside(p,BASE)
    if p==BASE:raise ValueError("Dedicated run directory required")
    return p
def lock(p):
    # One lock across prepare/status-changing operations for the same output.
    return dc.lock("copy-"+__import__("hashlib").sha256(str(p).casefold().encode()).hexdigest()[:24])
def output_verify(dest):
    m=v.read(dest/"manifest.json")
    if m.get("compiler_sha256")!=v.digest(Path(v.__file__)):raise ValueError("Compiler identity changed")
    for f in m["files"]+m["source_screens"]:
        q=inside(dest/f["path"],BASE)
        if v.digest(q)!=f["sha256"]:raise ValueError("Report hash mismatch: "+f["path"])
    d=v.read(dest/"03-结构化文案.json")
    for s in d["screens"]:
        a=[i for b in s["blocks"] for f in b["fields"] for i in f["ocr_line_ids"]]
        if len(a)!=len(set(a)) or set(a)!={r["id"] for r in s["raw_ocr_lines"]}:raise ValueError("Evidence coverage")
    return m
def prepare(old,out):
    j,images,frozen=v.verify_report(old)
    if old==out or out.is_relative_to(old) or old.is_relative_to(out):raise ValueError("Output must be separate from existing report")
    out.mkdir(parents=True,exist_ok=True)
    evidence=out/"evidence";evidence.mkdir(exist_ok=True)
    dc.ensure_json(evidence/"frozen-inputs.json",frozen)
    dc.ensure_text(evidence/"ocr-index.txt",prep.text_index(j))
    prep.montage(j["screens"],images,evidence)
    occurrences=defaultdict(list)
    for s in j["screens"]:
        for l in s["lines"]:
            k=v.normal(l["text"])
            if len(k)>=2:
                occurrences[k].append({"screen":s["screen_id"],"id":l["id"],"text":l["text"],"bbox":l["bbox"],"relative_height":round((l["bbox"][3]-l["bbox"][1])/s["width"],4)})
    repeat=[{"normalized":k,"occurrences":r} for k,r in occurrences.items() if len({x["screen"] for x in r})>=2]
    repeat.sort(key=lambda x:(-len({r["screen"] for r in x["occurrences"]}),x["normalized"]))
    dc.ensure_json(evidence/"repetition-candidates.json",repeat)
    template={"schema":2,"product_id":j["product_id"],"frozen_inputs":frozen,"provider":"","review_scope":"","screens":{s["screen_id"]:{"blocks":[],"corrections":{},"uncertain_line_ids":[],"supplements":[],"note":""} for s in j["screens"]}}
    dc.ensure_json(out/"proposal-template.json",template)
    guidance="""# 详情页文案语义提案协议 V2

读取每张实际分屏图片与 OCR 索引/标框图。图片证据是版式判断的依据，OCR 是转录候选。不要只看文字列表或直接沿用旧角色。
1. 按独立视觉区块从上到下，同一行独立卡片从左到右；每张卡片内部先标题后对应描述。不同字号不等于不同语义。标题允许多行，英文可以是大标题。说明/参数/步骤/脚注不强制塞进卖点。
2. blocks 顺序即视觉阅读顺序。每个原始行ID恰好归属一次；用数字部分，例如 T:1,3 表示 L001 L003；B:4|5,6 表示强调+描述；B:|5,6 表示只有描述；P:7|8 表示参数项与值；K:9|10,11|12 表示步骤及对应画面内嵌字。不要重复ID、漏ID、按类别集中排序。
3. T=主标题 S=副标题 H=分区标题 B=卖点组 P=参数 K=步骤 R=独立说明 A=辅助文案 F=备注提醒 D=装饰 L=品牌/系列 I=画面内嵌 U=待核 X=疑似重复框/图形误检。每屏不必包含所有类别。英文大标题、实质重复卖点和真实参数保留。只有实际作为装饰、系列标识、内嵌截图文字、疑似误检或待核的出现排除核心输出。不要按重复频次全局删除。
4. 跨屏重复候选见 evidence/repetition-candidates.json，检查每次出现的相对位置、字号和语义。按出现角色独立判断。
5. corrections 的键必须是某字段完整的数字ID串，如 "5,6"；值为 [实际读到的修正文案, 图像证据说明]。不能改写广告、推断参数、补造无法看清的字。明确漏字且能直接视读时可用 supplements，每项含 after(精确匹配一个blocks字符串)、role(编译器英文块类型)、text、bbox(原图像素坐标)、reason。无法确定则 uncertain_line_ids 使用 L001 等ID。
6. 保留所有实际文字与疑点，包括错误源模板、重复卖点、证书/截图小字；不修改源素材。标记实际复核范围，不宣称独立人工准确率。完整填好 provider/review_scope/screens，写入 semantic-proposals.json。不得修改 frozen_inputs。
"""
    dc.ensure_text(out/"PROVIDER-GUIDE.md",guidance)
    files=[p for p in sorted(evidence.iterdir()) if p.is_file()]+[out/"proposal-template.json",out/"PROVIDER-GUIDE.md"]
    request={"schema":1,"version":VERSION,"old_report":v.rel(old,out),"frozen_inputs":frozen,"provider_status":"required","files":[{"path":v.rel(p,out),"sha256":v.digest(p)} for p in files],"images":[{"screen":s["screen_id"],"path":v.rel(images/(s["screen_id"]+".png"),out),"sha256":s["screen_sha256"]} for s in j["screens"]],"expected_proposal":"semantic-proposals.json"}
    dc.ensure_json(out/"request.json",request)
    return request
def bind(out):
    r=v.read(out/"request.json")
    if r["version"]!=VERSION:raise ValueError("Request version")
    old=old_path(out/r["old_report"])
    j,_,frozen=v.verify_report(old)
    if r["frozen_inputs"]!=frozen:raise ValueError("Old input changed")
    for f in r["files"]+r["images"]:
        q=inside(out/f["path"],BASE)
        if v.digest(q)!=f["sha256"]:raise ValueError("Request artifact changed")
    return r,old
def run(args):
    out=work_path(args.out)
    with lock(out):
        if args.phase=="prepare":
            r=prepare(old_path(args.old),out)
            return {"status":"proposal_ready" if (out/"semantic-proposals.json").is_file() else "semantic_provider_required","product_id":r["frozen_inputs"]["product_id"],"screens":len(r["images"]),"request":str(out/"request.json"),"provider_guide":str(out/"PROVIDER-GUIDE.md"),"ocr_inferred_this_run":0}
        req,old=bind(out)
        proposal=out/"semantic-proposals.json";report=out/"report"
        if (report/"manifest.json").exists():
            m=output_verify(report)
            if not proposal.is_file() or m["proposal_sha256"]!=v.digest(proposal) or m["frozen_inputs"]!=req["frozen_inputs"]:raise ValueError("Completed artifact identity changed")
            return {"status":"already_complete","metrics":m["metrics"],"report":str(report/"index.html"),"ocr_inferred_this_run":0}
        if not proposal.is_file():
            return {"status":"semantic_provider_required","request":str(out/"request.json"),"ocr_inferred_this_run":0}
        if args.phase=="status":return {"status":"proposal_ready","proposal":str(proposal)}
        p=v.read(proposal)
        if not isinstance(p.get("provider"),str) or not p["provider"].strip() or not isinstance(p.get("review_scope"),str) or not p["review_scope"].strip():raise ValueError("Actual provider and review scope required")
        m=v.compile_report(old,report,proposal)
        output_verify(report)
        return {"status":"candidate_complete","metrics":m["metrics"],"report":str(report/"index.html"),"ocr_inferred_this_run":0,"human_verified":False}
def main():
    p=argparse.ArgumentParser()
    p.add_argument("phase",choices=["prepare","status","compile"])
    p.add_argument("--old")
    p.add_argument("--out",required=True)
    a=p.parse_args()
    if a.phase=="prepare" and not a.old:p.error("--old is required for prepare")
    t=time.perf_counter();result=run(a);result["elapsed_seconds"]=round(time.perf_counter()-t,3)
    print(json.dumps(result,ensure_ascii=False))
if __name__=="__main__":main()
