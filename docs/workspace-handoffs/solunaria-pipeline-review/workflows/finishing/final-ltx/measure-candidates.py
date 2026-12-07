"""Measure exact picture handles and sustained motion for the visually reviewed jobs."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import json,sys,subprocess
import numpy as np
w=Path(sys.argv[1]); plan=json.loads((w/'ltx-plan.json').read_text()); film=plan['source']
def read(path,start,count):
    sec,off=divmod(start,30)
    raw=subprocess.check_output(['ffmpeg','-v','error','-nostdin','-threads','2','-ss',str(sec),'-i',str(path),
        '-map','0:v:0','-vf',f'trim=start_frame={off},scale=144:80:flags=area,format=gray',
        '-fps_mode','passthrough','-frames:v',str(count),'-f','rawvideo','-'])
    return np.frombuffer(raw,dtype=np.uint8).reshape(count,11520).astype(np.int16)
def longest(x):
    values=np.flatnonzero(np.diff(np.r_[False,x,False]))
    return max([0,*[int(b-a) for a,b in zip(values[::2],values[1::2])]])
def measure(item):
    receipt=w/item['id']/'conformed.json'
    if not receipt.exists():return None
    approved=json.loads(receipt.read_text())
    a,b=item['startFrame'],item['endFrame']
    clip=read(approved['file'],0,b-a)
    orig=read(film,a,b-a)
    new=np.abs(np.diff(clip,axis=0)).mean(axis=1)
    old=np.abs(np.diff(orig,axis=0)).mean(axis=1)
    mid=(b-a)//2
    return {'id':item['id'],'sourcePeakStep':round(float(old.max()),3),'newPeakStep':round(float(new.max()),3),
       'newMedianStep':round(float(np.median(new)),3),'nearHoldLongestFrames':longest(new<.05),
       'midpointDifference':round(float(np.abs(orig[mid]-clip[mid]).mean()),3),
       'entryDifference':round(float(np.abs(orig[0]-clip[0]).mean()),3),
       'exitDifference':round(float(np.abs(orig[-1]-clip[-1]).mean()),3)}
with ThreadPoolExecutor(max_workers=5) as ex: rows=[r for r in ex.map(measure,plan['jobs']) if r]
(w/'picture-motion-metrics.json').write_text(json.dumps(rows,indent=2)+'\n')
for row in rows:print(row['id'],row['sourcePeakStep'],row['newPeakStep'],row['newMedianStep'],row['midpointDifference'],row['nearHoldLongestFrames'])
