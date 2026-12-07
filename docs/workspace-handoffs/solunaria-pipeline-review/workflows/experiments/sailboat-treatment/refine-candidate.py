import pathlib,json,subprocess,numpy as np
root=pathlib.Path(__file__).parent;r=json.loads((root/'candidate-audio-comparison.json').read_text())
def pcm(p):return np.frombuffer(subprocess.check_output(['/opt/homebrew/bin/ffmpeg','-v','error','-i',p,'-ac','1','-ar','4000','-f','f32le','-']),dtype='<f4').astype(float)
s=pcm(r['sourcePath']);a=pcm(r['recordingPath']);rows=[]
for pos in [5,30,75,125,175,210]:
 regionStart=pos+1.0; region=a[round(regionStart*4000):round((pos+1.6+8)*4000)];found=[]
 for rate in np.arange(.9995,1.000501,.000025):
  template=np.interp((pos+np.arange(32000)/4000*rate)*4000,np.arange(len(s)),s);template-=template.mean();n=len(template);N=1<<(len(region)+n-2).bit_length();dot=np.fft.irfft(np.fft.rfft(region,N)*np.fft.rfft(template[::-1],N),N)[n-1:len(region)];cs=np.r_[0,np.cumsum(region)];cs2=np.r_[0,np.cumsum(region*region)];norm=cs2[n:]-cs2[:-n]-(cs[n:]-cs[:-n])**2/n;scores=dot/np.sqrt(np.maximum(norm,1e-15)*np.dot(template,template));i=int(np.argmax(np.abs(scores)));found.append({'sourceAnchorSeconds':pos,'recordingAnchorSeconds':regionStart+i/4000,'localOffsetSeconds':regionStart+i/4000-pos,'sourceSecondsPerRecordingSecond':round(float(rate),8),'waveformCorrelation':float(scores[i])})
 rows.append(max(found,key=lambda x:abs(x['waveformCorrelation'])))
r['waveformRefinement']={'sampleRate':4000,'windowDurationSeconds':8,'rateSearch':[.9995,1.0005],'rateStep':.000025,'rows':rows,'note':'Waveform matches establish sampled presence/alignment; not confirmed musical start/end, beat grid or exclusivity across unsampled tail.'};(root/'candidate-audio-comparison.json').write_text(json.dumps(r,indent=2)+'\n');print(json.dumps(r['waveformRefinement'],indent=2))
