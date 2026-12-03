import json,subprocess,pathlib,numpy as np
root=pathlib.Path(__file__).parent
report=json.loads((root/'results.json').read_text())
def pcm(path):
 return np.frombuffer(subprocess.check_output(['/opt/homebrew/bin/ffmpeg','-v','error','-i',path,'-vn','-ac','1','-ar','48000','-f','f32le','-']),dtype='<f4').astype(np.float64)
master=pcm(report['masterPath'])
for row in report['results']:
 audio=pcm(row['outputPath']); count=min(len(audio),len(master)); a=audio[:count]; b=master[:count]
 lagScores=[]
 for lag in range(-48,49):
  x,y=(a[lag:],b[:count-lag]) if lag>0 else (a[:count+lag],b[-lag:]) if lag<0 else (a,b)
  lagScores.append((lag,float(np.dot(x,y)/np.sqrt(np.dot(x,x)*np.dot(y,y)))))
 lag,score=max(lagScores,key=lambda x:x[1]); zero=next(s for l,s in lagScores if l==0)
 row['audio']={'decodedSamples':len(audio),'masterSamples':len(master),'bestLagSamples48k':lag,'bestCorrelation':score,'zeroLagCorrelation':zero,'pass':lag==0 and zero>.99}
 row['pass']=row['pass'] and row['audio']['pass']
report['pass']=all(r['pass'] for r in report['results'])
(root/'results.json').write_text(json.dumps(report,indent=2)+'\n')
print(json.dumps({'pass':report['pass'],'results':[{k:r[k] for k in ['align','pass','expected','actual','audio']} for r in report['results']]},indent=2))
