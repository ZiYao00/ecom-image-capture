#!/usr/bin/env python3
"""V2 copy layout evidence pack. Read-only on previous reports/screens."""
from pathlib import Path
import json,sys,re,hashlib,html,math
from PIL import Image,ImageDraw,ImageFont
import detail_candidate as dc
import detail_analysis as da

ROOT=dc.ROOT
BASE=ROOT/"output"/"detail-analysis"

def text_index(j):
    lines=[]
    for s in j["screens"]:
        lines.append("### "+s["screen_id"]+" "+str(s["width"])+"x"+str(s["height"]))
        for l in s["lines"]:
            x0,y0,x1,y1=l["bbox"]
            lines.append(f'{l["id"][1:]} [{round(x0)},{round(y0)},{round(x1)},{round(y1)}] {l["confidence"]:.2f} {l["text"]}')
    return "\n".join(lines)+"\n"

def montage(screens,base,out):
    # Separate image panels and coordinate-labelled OCR evidence.
    # Native image content is never overwritten.
    try:font=ImageFont.truetype("consola.ttf",15)
    except OSError:font=ImageFont.load_default()
    for i in range(0,len(screens),3):
        grp=screens[i:i+3]
        w=500
        panels=[]
        for s in grp:
            sid=s["screen_id"]
            with Image.open(base/(sid+".png")) as im:
                h=round(im.height*w/im.width)
                im=im.convert("RGB").resize((w,h),Image.Resampling.LANCZOS)
            panel=Image.new("RGB",(w+48,h+34),"white")
            panel.paste(im,(48,34))
            d=ImageDraw.Draw(panel)
            d.text((4,4),sid+" "+str(s["height"])+"px",font=font,fill="#192c43")
            ratio=w/s["width"]
            # OCR tags placed at left/right of each box. Small unobtrusive lines.
            for l in s["lines"]:
                x0,y0,x1,y1=l["bbox"];yy=34+int((y0+y1)*ratio/2)
                xx=48+int(x0*ratio)
                color="#007d9a" if l["confidence"]>=.85 else "#ca4c17"
                d.rectangle((xx,34+int(y0*ratio),48+int(x1*ratio),34+int(y1*ratio)),outline=color,width=1)
                text=l["id"][1:]
                if xx>=82:
                    d.rectangle((xx-32,yy-8,xx-2,yy+8),fill="white")
                    d.text((xx-31,yy-8),text,font=font,fill=color)
                else:
                    d.text((2,yy-8),text,font=font,fill=color)
            panels.append(panel)
        canvas=Image.new("RGB",(sum(x.width for x in panels),max(x.height for x in panels)), "#e8edf2")
        left=0
        for x in panels:canvas.paste(x,(left,0));left+=x.width
        dst=out/f"review-{grp[0]['screen_id']}-{grp[-1]['screen_id']}.jpg"
        if not dst.exists():canvas.save(dst,quality=91)
    return
