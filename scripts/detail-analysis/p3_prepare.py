"""Source-only overview montage, promoted from the verified detail-analysis candidate."""
import math
from PIL import Image, ImageDraw
def montage(im,p):
    n=max(3,math.ceil(im.height/6500))
    w=236; margin=52
    panels=[]
    for i in range(n):
        a=round(im.height*i/n);b=round(im.height*(i+1)/n)
        panel=Image.new("RGB",(w+margin,round((b-a)*w/im.width)+24),"white")
        strip=im.crop((0,a,im.width,b)).resize((w,panel.height-24),Image.Resampling.LANCZOS)
        panel.paste(strip,(margin,24))
        d=ImageDraw.Draw(panel);d.text((2,4),f"{a}-{b}",fill="black")
        for y in range(((a+499)//500)*500,b,500):
            yy=24+round((y-a)*(panel.height-24)/(b-a))
            d.text((1,yy-6),str(y),fill="black")
            d.line((margin-8,yy,margin-1,yy),fill="black")
        panels.append(panel)
    canvas=Image.new("RGB",(sum(p.width for p in panels),max(p.height for p in panels)),"white")
    x=0
    for p0 in panels:canvas.paste(p0,(x,0));x+=p0.width
    canvas.save(p,"JPEG",quality=82)
