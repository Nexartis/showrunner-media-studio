#!/usr/bin/env python3
"""Read-only video QA extraction. Writes only to a new directory under this qa folder.
Usage: python3 sample-final-transitions.py /absolute/output.mp4 --name proof-r14
No rendering, media generation, audio processing or app mutation.
"""
import argparse, pathlib, json, subprocess, hashlib, datetime
import numpy as np
parser=argparse.ArgumentParser()
parser.add_argument('video',type=pathlib.Path)
parser.add_argument('--name',required=True)
args=parser.parse_args()
qa=pathlib.Path(__file__).resolve().parent
if not args.video.is_absolute() or not args.video.is_file():raise SystemExit('Existing absolute video path required')
if not args.name or any(c not in 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_' for c in args.name):raise SystemExit('Simple QA directory name required')
out=qa/args.name
if out.exists():raise SystemExit('QA output exists; choose a new name to preserve earlier evidence')
check=json.loads((qa.parent/'QA-checklist.json').read_text())
probe=json.loads(subprocess.run(['ffprobe','-v','error','-show_streams','-show_format','-of','json',str(args.video)],capture_output=True,check=True,text=True).stdout)
duration=float(probe['format']['duration']);fps=check['outputExpected']['fps'];out.mkdir()
(probe_path:=out/'probe.json').write_text(json.dumps(probe,indent=2)+'\n')
rows=[]
def sheet(label,times,kind):
    times=sorted(set(t for t in times if 0<=t<duration-1/fps))
    if not times:return
    frames=[]
    for t in times:
        proc=subprocess.run(['ffmpeg','-v','error','-xerror','-ss',f'{t:.6f}','-i',str(args.video),'-frames:v','1','-vf','scale=480:270','-f','rawvideo','-pix_fmt','rgb24','-'],capture_output=True,check=True)
        im=np.frombuffer(proc.stdout,dtype=np.uint8).reshape(270,480,3);frames.append((t,im))
    cols=min(3,len(frames));height=((len(frames)+cols-1)//cols)*270
    canvas=np.full((height,cols*480,3),21,dtype=np.uint8)
    for i,(t,im) in enumerate(frames):
        xx=(i%cols)*480;yy=(i//cols)*270;canvas[yy:yy+270,xx:xx+480]=im
    path=out/(label+'.jpg')
    subprocess.run(['ffmpeg','-v','error','-f','rawvideo','-pixel_format','rgb24','-video_size',f'{cols*480}x{height}','-i','-','-frames:v','1','-q:v','2',str(path)],input=canvas.tobytes(),capture_output=True,check=True)
    rows.append({'id':label,'kind':kind,'timesSeconds':times,'sheetPath':str(path)})
for row in check['boundaryChecks']:
    if row['boundarySeconds']<duration:sheet('boundary-'+row['regionId'],row['sampleSeconds'],'region/fade')
for i,row in enumerate(check['loopChecks']['resets']):
    if row['timeSeconds']<duration:sheet(f'loop-{i+1:02}-{row["regionId"]}',row['sampleSeconds'],'loop reset')
for i,row in enumerate(check['highEnergyPassages']):
    t=row['timeSeconds']
    if t<duration:sheet(f'energy-{i+1:02}',[t,min(t+1,duration-1/fps)],'measured high energy')
for i,row in enumerate(check['strongOnsets']):
    t=row['timeSeconds']
    if t<duration:sheet(f'onset-{i+1:02}',[t-1/fps,t,t+1/fps],'measured onset, not verified beat')
sheet('ending',[max(0,duration-1),max(0,duration-.2),max(0,duration-2/fps)],'actual delivered end')
manifest={'createdAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'videoPath':str(args.video),'videoByteLength':args.video.stat().st_size,'durationSeconds':duration,'savedProject':check['savedProject'],'checklistPath':str(qa.parent/'QA-checklist.json'),'checklistSha256':hashlib.sha256((qa.parent/'QA-checklist.json').read_bytes()).hexdigest(),'probePath':str(probe_path),'samplingBasis':'Frame extraction around finalr14 regionstarts, fadephases,loopresets andmeasuredenergy/onsets. Samples are observations, not realtimeplayback or full-outputdecode.','sheets':rows}
(out/'sampling-manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
print(json.dumps({'directory':str(out),'sheets':len(rows),'durationSeconds':duration}))
