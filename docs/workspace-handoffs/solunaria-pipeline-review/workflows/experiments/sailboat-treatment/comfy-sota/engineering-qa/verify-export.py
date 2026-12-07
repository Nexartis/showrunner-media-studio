#!/opt/homebrew/opt/python@3.15/bin/python3.15
"""Read-only media QA: continuous PCM comparison, strict decode, join-frame evidence."""
import argparse,hashlib,json,math,subprocess
from pathlib import Path
import numpy as np
p=argparse.ArgumentParser();p.add_argument('--output',type=Path,required=True);p.add_argument('--report',type=Path,required=True);p.add_argument('--plan',type=Path);p.add_argument('--duration',type=float,default=242/24);a=p.parse_args()
if a.report.exists(): raise SystemExit('Report already exists; choose a new evidence filename.')
ff='/opt/homebrew/bin/ffmpeg';fp='/opt/homebrew/bin/ffprobe'
master=Path('/path/to/solunaria-workspace/musicvideoshow-media-studio/.media-studio/artifacts/audio-sources/sha256/0b/0b96ab18e98db7be47e02c15d3a5e7a12da86246c1fde6e1a2ec9020e059fe17.wav');locked=master.stem
h=lambda f:hashlib.sha256(f.read_bytes()).hexdigest()
probe=json.loads(subprocess.check_output([fp,'-v','error','-count_frames','-show_streams','-show_format','-of','json',str(a.output)]))
decode=subprocess.run([ff,'-nostdin','-v','error','-xerror','-err_detect','explode','-i',str(a.output),'-f','null','-'],capture_output=True)
def pcm(f):return np.frombuffer(subprocess.check_output([ff,'-nostdin','-v','error','-i',str(f),'-map','0:a:0','-ac','1','-ar','48000','-f','f32le','-']),dtype='<f4')
x,y=pcm(master),pcm(a.output);rows=[]
for t in [0,2,4,6,8]:
 n=96000;i=round(t*48000);u=x[i:i+n].astype(float);v=y[i:i+n].astype(float);assert len(u)==len(v)==n
 u-=u.mean();v-=v.mean();corr=float(np.dot(u,v)/np.sqrt(np.dot(u,u)*np.dot(v,v)));gain=float(20*np.log10(abs(np.dot(u,v)/np.dot(u,u))));N=1<<((2*n-1).bit_length());cross=np.fft.irfft(np.fft.rfft(v,N)*np.conj(np.fft.rfft(u,N)),N);lags=np.arange(-4800,4801);lag=int(lags[np.argmax(cross[lags%N])]);rows.append({'startSeconds':t,'durationSeconds':2,'zeroLagCorrelation':corr,'gainDb':gain,'bestLagSamples48k':lag})
v=[s for s in probe['streams'] if s['codec_type']=='video'];au=[s for s in probe['streams'] if s['codec_type']=='audio'];checks={'sourceSHA':h(master)==locked,'strictDecode':decode.returncode==0,'durationWithinOne30fpsFrame':abs(float(probe['format']['duration'])-a.duration)<=1/30+.01,'video30fps':len(v)==1 and v[0]['avg_frame_rate']=='30/1','stereo48k':len(au)==1 and au[0]['sample_rate']=='48000' and au[0]['channels']==2,'audioCorrelation':all(r['zeroLagCorrelation']>.99 for r in rows),'gainWithin01dB':all(abs(r['gainDb'])<.1 for r in rows),'zeroSampleLag':all(r['bestLagSamples48k']==0 for r in rows)}
if a.plan:
 plan=json.loads(a.plan.read_text());checks['normalizationOff']=plan['audio']['normalize'] is False;checks['singleLockedSource']=len(plan['audio']['sources'])==1 and plan['audio']['sources'][0]['sha256']==locked and plan['audio']['sources'][0]['startOffsetSeconds']==0
sheet=a.report.with_name(a.report.stem+'-join-frames148-154.jpg');subprocess.run([ff,'-v','error','-i',str(a.output),'-vf','select=between(n\\,148\\,154),scale=384:216,tile=7x1','-frames:v','1','-y',str(sheet)],check=True)
r={'status':'passed' if all(checks.values()) else 'failed','checks':checks,'output':str(a.output.resolve()),'outputSha256':h(a.output),'sourceSha256':locked,'expectedDurationSeconds':a.duration,'probe':probe,'decodeStderr':decode.stderr.decode(),'audioMethod':'Both full streams decoded continuously to48k mono float32, identical sample-index windows; no independent seek or alignment correction. AAC differences expected.','audioWindows':rows,'join':{'sourceClockSeconds':121/24,'exportFrame':151,'exportFrameSeconds':151/30,'quantizationSeconds':151/30-121/24,'sampleFrames':list(range(148,155)),'contactsheet':str(sheet),'limitation':'Timing/provenance verified separately; contact sheet needs visual review and does not prove motion-state continuity.'}}
def pixels(path, fps=None):
 cmd=[ff,'-v','error','-i',str(path),'-map','0:v:0','-vf',('fps='+str(fps)+',' if fps else '')+'scale=64:36','-f','rawvideo','-pix_fmt','rgb24','-']
 return np.frombuffer(subprocess.check_output(cmd),np.uint8).reshape(-1,36,64,3)
out=pixels(a.output);std=out.std(axis=(1,2));flat=np.flatnonzero(np.max(std,axis=1)<2);checks['noFlatBackgroundFrames']=len(flat)==0
expected_b=Path(__file__).parent/'B-poll-latest.json';basset=json.loads(expected_b.read_text())['job']['asset'];bpath=Path(basset['filePath']);checks['expectedBSourceSHA']=h(bpath)==basset['sha256'];bp=pixels(bpath,30);comparison=[];start=round(121/24*30)
for index in range(start,min(len(out),round(a.duration*30))):
 expected=index-start;candidate=[]
 for delta in [-1,0,1]:
  j=min(max(expected+delta,0),len(bp)-1);candidate.append((float(np.mean(np.abs(out[index].astype(float)-bp[j].astype(float)))),j))
 mae,j=min(candidate);comparison.append({'outputFrame':index,'expectedBFrame':expected,'bestBFrameWithinOne':j,'meanAbsoluteRGBError255':mae})
checks['allBFramesMatchAdmittedSource']=bool(comparison) and all(x['meanAbsoluteRGBError255']<15 for x in comparison)
r['visualChecks']={'method':'Decode every output frame to64x36 RGB. Flag spatiallyflat frames; compare each B-region frame against independently decoded admitted B at30fps with ±1frame tolerance and mean RGB error<15/255. Reactivity/resize/AAC do not authorize missing video.','flatBackgroundFrames':flat.tolist(),'frameCount':len(out),'BSourceSha256':basset['sha256'],'BExpectedStartFrame':start,'BComparison':comparison,'maxBMeanAbsoluteRGBError255':max((x['meanAbsoluteRGBError255'] for x in comparison),default=None),'limitations':'Referenceart-specific flat-frame threshold; matching near-static B does not prove continuous velocity or perceptual quality.'};r['status']='passed' if all(checks.values()) else 'failed';r['checks']=checks
a.report.write_text(json.dumps(r,indent=2)+'\n');print(json.dumps({'status':r['status'],'checks':checks,'audioWindows':rows,'report':str(a.report)},indent=2))
