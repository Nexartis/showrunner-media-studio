"""Make speech-driven stem and music adjustments in two time-locked Luna windows."""
import hashlib,json,math
from pathlib import Path
import subprocess,sys,wave
import numpy as np

root,work,routes=map(Path,sys.argv[1:])
source=root/"iteration-workflow/environmental-master/tuned/sound-cue-manifest.json"
sound=json.loads(source.read_text())
reference=Path(sound["pcmOutput"]["file"])
verify=lambda p:hashlib.file_digest(open(p,"rb"),"sha256").hexdigest()
assert verify(reference)==sound["pcmOutput"]["sha256"]
prior=root/"iteration-workflow/color-voice-coda"
source_code=(prior/"voice-finish.py").read_text()
original=sys.argv
ns={}
sys.argv=["refine",str(routes),str(prior/"audio-v3")]
exec(compile(source_code[:source_code.index("changes=[]")],str(prior/"voice-finish.py"),"exec"),ns)
sys.argv=original
edits={p["id"]:p for p in ns["edits"]}
v3=json.loads((prior/"audio-v3/voice-edits.json").read_text())
finished={p["id"]:p for p in v3["changes"]}
target=work/"Solunaria-review-final-audio-48k24.wav"
speech_ids=("luna-only-you","luna-rhythm-create")
n_edits=[]
sr=48000

def meter(x,n=9600):
    return np.array([np.sqrt(np.mean(x[a:a+n]**2)) for a in range(0,len(x),n)])

def scoped_mid(x):
    raw=subprocess.check_output(["ffmpeg","-v","error","-nostdin","-f","f32le","-ar",str(sr),"-ac","2",
        "-i","-","-af","highpass=f=315:p=2,lowpass=f=3800:p=2","-f","f32le","-"],
        input=x.astype("<f4").tobytes())
    return np.frombuffer(raw,dtype="<f4").reshape(-1,2).astype(np.float64)

def ratio(voice,bed):
    v,b=meter(ns["voice_band"](voice)),meter(ns["voice_band"](bed))
    mask=v>max(10**(-45/20),np.percentile(v,75)*.18)
    return 20*np.log10(np.maximum(v,1e-10)/np.maximum(b,1e-10)),mask

def activity(speech):
    hop=sr//80
    v=meter(ns["voice_band"](speech),hop)
    base=max(10**(-48/20),np.percentile(v,75)*.17)
    desired=np.clip((v-base)/max(1e-10,np.percentile(v,87)*.40),0,1)
    out=np.zeros_like(desired)
    attack=.10;release=.285
    for i in range(1,len(out)):
        tau=attack if desired[i]>out[i-1] else release
        h=math.exp(-(hop/sr)/tau)
        out[i]=h*out[i-1]+(1-h)*desired[i]
    f=np.interp(np.arange(len(speech)),np.arange(len(out))*hop+hop/2,out)
    return f[:,None]*ns["fades"](len(speech),.10,.26,True)

with wave.open(str(reference),"rb") as a,wave.open(str(target),"wb") as out:
    fmt=a.getparams()
    assert (fmt.nchannels,fmt.sampwidth,fmt.framerate,fmt.nframes)==(2,3,sr,187064000)
    out.setparams(fmt)
    cursor=0
    clean=hashlib.sha256()
    def pas(n):
        while n:
            p=a.readframes(min(n,960000))
            assert p
            out.writeframesraw(p);clean.update(p);n-=len(p)//6
    for label in speech_ids:
        row=edits[label]
        assert verify(row["path"])==row["sha256"]
        dry=ns["decode"](row["path"])[row["trim"]:][:row["take"]]
        start=row["start"];end=start+len(dry)
        assert start==finished[label]["startSample"] and end==finished[label]["endSampleExclusive"]
        assert all(end<=cue["startSample"] or start>=cue["endSampleExclusive"] for cue in sound["cues"])
        pas(start-cursor)
        mixed=ns["unpack"](a.readframes(len(dry)))
        prior=dry*10**(row["originalGain"]/20)*ns["fades"](len(dry),row["attack"],row["release"],row["eased"])
        altered,_=ns["process_voice"](prior,row["luna"])
        voice=prior+(altered-prior)*ns["fades"](len(dry),.055,.115,True)*finished[label]["presenceAdjustmentScale"]
        bed=mixed-voice
        duck=activity(voice)
        enhanced=voice*(1+(10**(1.18/20)-1)*ns["fades"](len(dry),.09,.17,True))
        new_bed=bed+(10**(-.35/20)-1)*bed*duck+(10**(-2.25/20)-1)*scoped_mid(bed)*duck
        result=enhanced+new_bed
        before,mask=ratio(voice,bed)
        after,_=ratio(enhanced,new_bed)
        before_m=float(np.median(before[mask]));after_m=float(np.median(after[mask]))
        assert after_m-before_m>=1.5
        out.writeframesraw(ns["pack"](result))
        cursor=end
        n_edits.append({"id":label,"startSample":start,"endSampleExclusive":end,
                       "beforeSpeechToBedMedianDb":round(before_m,2),"afterSpeechToBedMedianDb":round(after_m,2),
                       "beforeFractionBelowBed":round(float((before[mask]<0).mean()),4),
                       "afterFractionBelowBed":round(float((after[mask]<0).mean()),4),
                       "voiceLiftDb":1.18,"duck":".35 dB wideband and 2.25 dB speech band, under active speech",
                       "localPcmPeakDbfs":round(20*math.log10(float(np.max(np.abs(result)))),2)})
        print(label,round(before_m,2),round(after_m,2),flush=True)
    pas(fmt.nframes-cursor)
receipt={"sourcePcm":{"file":str(reference),"sha256":sound["pcmOutput"]["sha256"]},
 "pcmOutput":{"file":str(target),"sha256":verify(target)},"sampleFrames":187064000,
 "unchangedComplementDigest":clean.hexdigest(),"environmentalCuesRetained":len(sound["cues"]),"voiceTweaks":n_edits}
(work/"final-audio-notes.json").write_text(json.dumps(receipt,indent=2)+"\n")
