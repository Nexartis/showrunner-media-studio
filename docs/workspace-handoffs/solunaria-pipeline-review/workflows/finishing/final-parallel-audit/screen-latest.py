"""Screen every delivered picture frame and rank mapped and previously unmapped discontinuities."""
import json, sys
from pathlib import Path
import numpy as np

root, work=map(Path,sys.argv[1:])
decision=json.loads((root/"iteration-workflow/final-ltx/final-join-decisions.json").read_text())
proof=json.loads((root/"Solunaria-The-Little-Glow-Final-LTX-Master-1080p.json").read_text())
master=json.loads((root/"Solunaria-The-Little-Glow-Environmental-Master-1080p.json").read_text())
n=master["frames"]; w,h=144,80
raw=work/"latest-luma.gray"
assert raw.stat().st_size==n*w*h
y=np.memmap(raw,dtype=np.uint8,mode="r",shape=(n,w*h))
delta=np.zeros(n); luma=np.zeros(n)
for a in range(0,n,256):
    b=min(n,a+256); k=max(a-1,0)
    v=y[k:b].astype(np.int16)
    luma[a:b]=v[a-k:].mean(axis=1)
    delta[max(1,a):b]=np.abs(v[1:]-v[:-1]).mean(axis=1)
joins=decision["joins"]
known=[j["frame"] for j in joins]
accepted=proof["accepted"]
internal={x for j in accepted for x in (j["startFrame"], j["endFrame"])}
def ranked(j):
    i=j["frame"]
    low=max(1,i-12);high=min(n,i+13)
    peak=low+int(np.argmax(delta[low:high]))
    prev=delta[max(1,i-44):i-14]
    after=delta[i+14:min(n,i+45)]
    motion=float(np.median(np.r_[prev,after]))
    return {"frame":i,"cueSeconds":round(i/30,4),"peakFrame":peak,
       "peakStep":round(float(delta[peak]),3),"localMedianStep":round(motion,3),
       "atJoinStep":round(float(delta[i]),3),"ratio":round(float(delta[peak])/(1.4+motion),3),
       "decision":j["currentDecision"]["action"],"from":j["from"],"to":j["to"],
       "method":j["method"]}
mapped=[ranked(j) for j in joins]
outside=[]
protected=np.zeros(n,dtype=bool)
for mark in sorted({0,n,*known,*internal}):
    protected[max(0,mark-14):min(n,mark+15)]=True
for i in np.flatnonzero((delta>12)&~protected):
    nearby=np.r_[delta[max(1,i-25):max(1,i-2)],delta[i+3:min(n,i+26)]]
    baseline=max(.1,float(np.median(nearby))) if len(nearby) else 1.
    if delta[i] > 3 * baseline:
        outside.append({"frame":int(i),"seconds":round(i/30,4),"peakStep":round(delta[i],3),
                        "localMedianStep":round(baseline,3),"score":round(delta[i]/(1.4+baseline),3)})
clusters=[]
for row in sorted(outside,key=lambda r:-r["peakStep"]):
    if all(abs(row["frame"]-r["frame"])>30 for r in clusters):
        clusters.append(row)
legacy=[r for r in sorted(mapped,key=lambda r:-r["peakStep"]) if r["decision"]=="retain-reviewed-source"]
raw_result={"sourceSha256":master["sha256"],"frames":n,"mapped":mapped,
            "highPriorityMapped":legacy[:30],"unmappedSpikes":clusters[:75],
            "nearWhiteFrames":int((luma>242).sum()),"frameAnalysis":"144x80 adjacent absolute luma difference"}
(work/"whole-picture-screen.json").write_text(json.dumps(raw_result,indent=2)+"\n")
print(len(mapped),"mapped,",len(clusters),"unmapped high-change clusters")
for row in clusters[:25]:print(row)
