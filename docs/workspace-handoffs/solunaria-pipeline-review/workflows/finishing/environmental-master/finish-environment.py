"""Generate unique local Foley and mix it at frame-bound story cues onto sealed programme PCM."""
import hashlib,json,math
from pathlib import Path
import sys,wave
import numpy as np

root,work=map(Path,sys.argv[1:])
review=root/"Solunaria-The-Little-Glow-Color-Voice-Coda-1080p.json"
ltx=root/"Solunaria-The-Little-Glow-Final-LTX-Master-1080p.json"
voices=json.loads(review.read_text())["voiceEdits"]
music=json.loads((root/"iteration-workflow/color-voice-coda/audio-v3/voice-edits.json").read_text())["output"]
master=json.loads(ltx.read_text())
snapshot=json.loads((root/"iteration-workflow/sliding-master/project-revision.json").read_text())
cues=json.loads((work/"cues.json").read_text())
sr=48000
def sha(p):
    with open(p,"rb") as f:
        return hashlib.file_digest(f,"sha256").hexdigest()
assert sha(master["movie"])==master["sha256"]
assert sha(music["path"])==music["sha256"]
assert len(cues)==len({c["id"] for c in cues})
assets=work/"cue-assets"
assets.mkdir(exist_ok=True)

def db(x):
    return 20*math.log10(max(1e-12,float(x)))
def rms(a):
    return float(np.sqrt(np.mean(np.square(a))))
def ease(a):
    return np.sin(np.clip(a,0,1)*np.pi/2)**2
def unpack(data):
    u=np.frombuffer(data,dtype=np.uint8).reshape(-1,3).astype(np.int32)
    return (((u[:,0]+(u[:,1]<<8)+(u[:,2]<<16)+8388608)%16777216-8388608)/8388608).reshape(-1,2)
def pack(a):
    z=np.rint(a*8388608).astype("<i4")
    if np.max(np.abs(z))>=8388608:
        raise ValueError("Unexpected PCM overload")
    return z.reshape(-1).view(np.uint8).reshape(-1,4)[:,:3].tobytes()

def coloured(rng,n,lo,hi,slope):
    sig=rng.standard_normal(n)
    freq=np.fft.rfftfreq(n,1/sr)
    f=np.maximum(freq,1)
    feather=(1/(1+(lo/f)**8)**.5)*(1/(1+(f/hi)**8)**.5)*(f/250)**(-slope/2)
    feather[0]=0
    y=np.fft.irfft(np.fft.rfft(sig)*feather,n)
    return y/max(1e-10,rms(y))

def space(rng,n,lo,hi,slope,spread):
    x=coloured(rng,n,lo,hi,slope)
    y=coloured(rng,n,lo,hi,slope)
    z=coloured(rng,n,lo,hi,slope)
    return np.column_stack(((1-spread)*x+spread*y,(1-spread)*x+spread*z))

def envelope(rng,t,count,floor=0.25):
    control=rng.uniform(floor,1,size=count)
    control[0]=floor;control[-1]=floor
    pos=np.linspace(0,t[-1],count)
    ns=np.searchsorted(pos,t).clip(1,count-1)
    a=(t-pos[ns-1])/(pos[ns]-pos[ns-1])
    smooth=.5-.5*np.cos(np.pi*a)
    return control[ns-1]*(1-smooth)+control[ns]*smooth

def add_event(buffer, rng, when, duration, level, lo, hi, decay, pan, body=None):
    n=min(len(buffer)-int(when*sr),max(256,int(duration*sr)))
    if n<=0:return
    t=np.arange(n)/sr
    grit=coloured(rng,n,lo,hi,.9)
    wave=grit*.65
    if body:
        wave+=.18*np.sin(2*np.pi*(body*t-19*t*t))*np.exp(-t/(decay*.65))
    wave*=ease(t/min(.018,duration*.18))*np.exp(-t/decay)*ease((duration-t)/.025)
    lr=np.array([math.sqrt((1-pan)/2),math.sqrt((1+pan)/2)])
    first=int(when*sr)
    buffer[first:first+n]+=wave[:,None]*lr*level
    # A tiny early reflection extends the space without ringing or delay tails.
    early=int(rng.uniform(.012,.033)*sr)
    if first+n+early<len(buffer):
        buffer[first+early:first+n+early]+=wave[:,None]*lr[::-1]*level*.14

def synth(cue, n):
    ident=cue["id"]
    seed=int.from_bytes(hashlib.sha256(ident.encode()).digest()[:8],"big")
    rng=np.random.default_rng(seed)
    t=np.arange(n)/sr
    end=n/sr
    kind=cue["kind"]
    out=np.zeros((n,2))
    if kind in ("surf","lap","ripple"):
        spread=.41 if kind=="surf" else .31
        waves=envelope(rng,t,5 if kind=="surf" else 8,.10)
        out+=space(rng,n,83 if kind=="surf" else 160,690,1.25,spread)*waves[:,None]*.55
        wash=envelope(rng,t,7 if kind=="surf" else 11,.18)
        out+=space(rng,n,370,2410 if kind=="surf" else 3300,.86,spread+.04)*wash[:,None]*.41
        if kind=="ripple":
            for index in range(6):
                at=rng.uniform(.35,end-.3)
                add_event(out,rng,at,.15,rng.uniform(.04,.11),650,3300,.028,rng.uniform(-.37,.37),
                          rng.uniform(420,655))
    if kind in ("air","leaves","canvas","paper","memory","plaza","dock"):
        pressure=envelope(rng,t,7 if kind in ("air","memory","canvas") else 9,.22)
        lo,hi=(110,1850) if kind in ("air","memory","canvas") else (240,2550)
        gain={"air":.6,"memory":.19,"paper":.06,"canvas":.54,"leaves":.22,
              "plaza":.12,"dock":.06}[kind]
        out+=space(rng,n,lo,hi,1.3,.36)*pressure[:,None]*gain
        if kind in ("leaves","paper","memory","canvas"):
            events={"paper":5,"memory":4,"leaves":12,"canvas":7}[kind]
            lo,hi=(450,5100) if kind=="paper" else (230,3250 if kind=="leaves" else 2100)
            for i in range(events):
                at=rng.uniform(.30,end-.48)
                length=rng.uniform(.14,.38) if kind!="canvas" else rng.uniform(.28,.57)
                add_event(out,rng,at,length,rng.uniform(.11,.3) if kind!="leaves" else rng.uniform(.04,.14),
                          lo,hi,length*.32,rng.uniform(-.55,.55))
        if kind in ("plaza","dock"):
            if kind=="plaza":
                # Distant non-vocal movement, with no added speech or rhythm section.
                out+=space(rng,n,330,1600,1.5,.39)*envelope(rng,t,8,.14)[:,None]*.16
            for i,at in enumerate(np.linspace(.64,end*.82,4 if kind=="plaza" else 3)):
                add_event(out,rng,float(at+rng.uniform(-.14,.14)),.23,rng.uniform(.17,.37),
                          260,2400,.041,rng.uniform(-.52,.52),rng.uniform(115,185))
                if kind=="dock":
                    add_event(out,rng,float(at+.075),.28,.09,420,1450,.08,(-1)**i*.31)
    fade=min(end*.24,1.35 if kind in ("surf","lap","air","canvas") else .65)
    f=ease(t/fade)*ease((end-t)/min(end*.29,fade*1.24))
    f[0]=f[-1]=0
    out*=f[:,None]
    out=out/max(1e-10,rms(out))
    return out,seed

def local_follow(audio,n):
    hop=sr//8
    blocks=np.array([rms(audio[k:k+hop]) for k in range(0,n,hop)])
    extended=np.pad(blocks,3,mode="edge")
    smoothed=np.convolve(extended,[.04,.09,.19,.36,.19,.09,.04],mode="valid")
    return np.interp(np.arange(n),np.arange(len(blocks))*hop+hop/2,smoothed)

target=work/"Solunaria-contextual-sound-master-48k24.wav"
result=[]
with wave.open(music["path"],"rb") as base, wave.open(str(target),"wb") as out:
    fmt=base.getparams()
    assert (fmt.nchannels,fmt.sampwidth,fmt.framerate,fmt.nframes)==(2,3,sr,187064000)
    out.setparams(fmt)
    cursor=0; unchanged=hashlib.sha256()
    def passthrough(n):
        while n:
            block=base.readframes(min(n,sr*16))
            assert block
            out.writeframesraw(block)
            unchanged.update(block)
            n-=len(block)//6
    for cue in cues:
        a,b=round(cue["t"]*30),round((cue["t"]+cue["s"])*30)
        start,end=a*(sr//30),b*(sr//30)
        assert cursor<=start<end<=fmt.nframes
        assert not any(max(start,row["startSample"])<min(end,row["endSampleExclusive"]) for row in voices),cue
        passthrough(start-cursor)
        original=unpack(base.readframes(end-start))
        n=len(original)
        raw,seed=synth(cue,n)
        music_level=local_follow(original,n)
        cap=10**((cue["db"]+6)/20)
        # Use a soft ceiling against the local bed with a floor during quiet
        # scenic sequences. The original music is never compressed or ducked.
        gap=10**(-(cue["below"]-2)/20)
        gain=np.minimum(cap,np.maximum(cap*.28,music_level*gap))
        headroom=max(float(np.max(np.abs(original)))+.0025,10**(-1.45/20))
        fx=raw*gain[:,None]
        # Keep each Foley event present but below any obvious percussive peak.
        peak_cap=10**(-27/20) if cue["kind"] in ("paper","dock","plaza","ripple") else 10**(-30/20)
        fx=peak_cap*np.tanh(fx/peak_cap)
        if np.max(np.abs(original+fx))>headroom+1e-8:
            lo,hi=0.,1.
            for _ in range(23):
                mid=(lo+hi)/2
                if np.max(np.abs(original+mid*fx))<=headroom+1e-8:lo=mid
                else:hi=mid
            fx*=lo
        packed=pack(original+fx)
        assert packed!=pack(original)
        out.writeframesraw(packed)
        cursor=end
        stem=assets/f"{a:06d}-{cue['id']}.wav"
        with wave.open(str(stem),"wb") as fxfile:
            fxfile.setnchannels(2);fxfile.setsampwidth(3);fxfile.setframerate(sr)
            fxfile.writeframes(pack(fx))
        current_tracks=[t["title"] for t in snapshot["draft"]["tracks"]
                        if t["startSeconds"]<(b/30) and t["endSeconds"]>(a/30)]
        record={**cue,"startFrame":a,"endFrameExclusive":b,"startSample":start,"endSampleExclusive":end,
                "scoreRmsDbfs":round(db(rms(original)),2),"fxRmsDbfs":round(db(rms(fx)),2),
                "fxPeakDbfs":round(db(np.max(np.abs(fx))),2),"belowScoreRmsDb":round(db(rms(original))-db(rms(fx)),2),
                "tracks":current_tracks,"seed":seed,"asset":str(stem),"assetSha256":sha(stem)}
        result.append(record)
        print(cue["id"],record["fxRmsDbfs"],record["belowScoreRmsDb"],flush=True)
    passthrough(fmt.nframes-cursor)
receipt={"inputPicture":master["movie"],"inputPictureSha256":master["sha256"],"inputPCM":music,
         "tracks":"locked to saved source and verified Final LTX editorial derivative",
         "generatedMethod":"Deterministic layered stereo procedural ambience and Foley; distinct spectral/envelope design per cue.",
         "pcmOutput":{"file":str(target),"sha256":sha(target)},"sampleRate":sr,"sampleFrames":187064000,
         "unchangedPcmRegionDigest":unchanged.hexdigest(),"protectedVoiceWindows":len(voices),"cues":result}
(work/"sound-cue-manifest.json").write_text(json.dumps(receipt,indent=2)+"\n")
print("Finished",len(result),"unique sound cues",flush=True)
