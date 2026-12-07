import pathlib,json,subprocess,hashlib,time
import numpy as np
out=pathlib.Path(__file__).parent
source=pathlib.Path('/path/to/solunaria-workspace/_WORKSPACE-DOCS/DJ-SQUIRCLE-SOLUNARIA/collection/keeper-usb/repairs/20261120T190159Z-b8fd4cc6/package/Contents/Solunaria/3d9cd7a7643f3887daa42020.wav')
rec=pathlib.Path('/path/to/solunaria-workspace/musicvideoshow-media-studio/.media-studio/artifacts/audio-sources/sha256/0b/0b96ab18e98db7be47e02c15d3a5e7a12da86246c1fde6e1a2ec9020e059fe17.wav')
def pcm(p):return np.frombuffer(subprocess.check_output(['/opt/homebrew/bin/ffmpeg','-v','error','-i',str(p),'-ac','1','-ar','4000','-f','f32le','-']),dtype='<f4')
def feat(x):
 frames=np.lib.stride_tricks.sliding_window_view(x,1024)[::400];s=np.abs(np.fft.rfft(frames*np.hanning(1024)))**2;freq=np.fft.rfftfreq(1024,1/4000);edges=np.geomspace(60,1900,25)
 f=np.stack([np.log1p(s[:,(freq>=a)&(freq<b)].sum(axis=1)*100) for a,b in zip(edges[:-1],edges[1:])],axis=1)
 # Remove absolute gain and spectral coloration; preserve changing time/frequency pattern.
 return f
s=feat(pcm(source));r=feat(pcm(rec));mean=s.mean(axis=0);std=np.maximum(s.std(axis=0),.05);s=(s-mean)/std;r=(r-r.mean(axis=0))/np.maximum(r.std(axis=0),.05)
results=[]
for pos in [10,30,50,70]:
 rows=[]
 for rate in np.arange(.85,1.151,.0025):
  ts=np.arange(0,15,.1)*rate+pos
  if ts[-1]>.1*(len(s)-1):continue
  template=np.stack([np.interp(ts,np.arange(len(s))*.1,s[:,k]) for k in range(s.shape[1])],axis=1);template-=template.mean(axis=0);n=len(template);N=1<<(len(r)+n-2).bit_length();dots=np.fft.irfft(np.sum(np.fft.rfft(r,N,axis=0)*np.fft.rfft(template[::-1],N,axis=0),axis=1),N)[n-1:len(r)]
  cs=np.vstack([np.zeros((1,r.shape[1])),np.cumsum(r,axis=0)]);cs2=np.r_[0,np.cumsum((r*r).sum(axis=1))];variance=cs2[n:]-cs2[:-n]-((cs[n:]-cs[:-n])**2).sum(axis=1)/n
  scores=dots/np.sqrt(np.maximum(variance,1e-10)*(template*template).sum());idx=int(scores.argmax());rows.append({'sourceAnchorSeconds':pos,'recordingAnchorSeconds':idx*.1,'sourceSecondsPerRecordingSecond':round(float(rate),5),'correlation':float(scores[idx]),'recordingOffsetAtSourceZeroSeconds':idx*.1-pos/rate})
 rows.sort(key=lambda x:x['correlation'],reverse=True);results.append({'sourceWindowStartSeconds':pos,'top':rows[:5]})
report={'method':'15-second 24 log-frequency-band spectrogram pattern correlation, 100ms hop, candidate rate0.85–1.15; spectral evidence only, no song/beat model.','sourcePath':str(source),'sourceSha256':hashlib.sha256(source.read_bytes()).hexdigest(),'recordingPath':str(rec),'recordingSha256':hashlib.sha256(rec.read_bytes()).hexdigest(),'windows':results}
(out/'candidate-3-focused-comparison.json').write_text(json.dumps(report,indent=2)+'\n');print(json.dumps(report,indent=2))
