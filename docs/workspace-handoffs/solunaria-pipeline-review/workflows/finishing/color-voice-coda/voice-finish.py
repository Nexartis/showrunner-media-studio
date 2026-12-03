#!/usr/bin/env python3
"""Make sample-local stem corrections against the sealed Solunaria PCM."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import wave
import numpy as np

root, work = map(Path, sys.argv[1:3])
si = root.parents[2]
rate = 48_000
read = lambda path: json.loads(path.read_text())

def sha(path):
    with open(path, "rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()

def decode(path):
    data=subprocess.check_output(["ffmpeg","-v","error","-nostdin","-i",str(path),
        "-map","0:a:0","-ar",str(rate),"-ac","2","-f","f32le","-"])
    return np.frombuffer(data,dtype="<f4").reshape(-1,2).astype(np.float64)

def unpack(data):
    a=np.frombuffer(data,dtype=np.uint8).reshape(-1,3).astype(np.int32)
    return (((a[:,0]+(a[:,1]<<8)+(a[:,2]<<16)+8388608)%16777216-8388608)/8388608).reshape(-1,2)

def pack(data):
    assert np.max(np.abs(data)) < 0.89
    i=np.rint(data*8388608).astype("<i4")
    return i.reshape(-1).view(np.uint8).reshape(-1,4)[:,:3].tobytes()

def power_db(data):
    return 20*np.log10(max(1e-10,float(np.sqrt(np.mean(np.square(data))))))

def voice_band(data):
    # Mono midrange proxy for small-speaker readability. We use the same filter
    # on voice and bed, under a mask estimated from the original isolated voice.
    mono=data.mean(axis=1).astype("<f4")
    band=subprocess.check_output(["ffmpeg","-v","error","-nostdin","-f","f32le",
        "-ar",str(rate),"-ac","1","-i","-","-af","highpass=f=350,lowpass=f=3600",
        "-f","f32le","-"],input=mono.tobytes())
    return np.frombuffer(band,dtype="<f4")

def process_voice(data,luna):
    boost=2.25 if luna else 1.8
    eq=1.8 if luna else 1.3
    expression=(f"highpass=f=85,equalizer=f=2200:t=q:w=0.7:g={eq},"
                "acompressor=threshold=0.16:ratio=1.32:attack=12:release=95,"
                f"volume={boost}dB")
    raw=subprocess.check_output(["ffmpeg","-v","error","-nostdin","-f","f32le","-ar",str(rate),
        "-ac","2","-i","-","-af",expression,"-f","f32le","-"],input=data.astype("<f4").tobytes())
    result=np.frombuffer(raw,dtype="<f4").reshape(-1,2)
    assert result.shape == data.shape
    return result, expression

def fades(n,attack,release,eased):
    life=np.minimum(np.clip(np.arange(n)/max(1,round(rate*attack)),0,1),
        np.clip(np.arange(n-1,-1,-1)/max(1,round(rate*release)),0,1))
    return (np.sin(life*np.pi/2)**2 if eased else life)[:,None]

parent=read(root/"next-polish/audio-master-v2/master-receipt.json")["pcmMaster"]
assert sha(parent["filePath"])==parent["sha256"]
receipts=si/"final-polish/voice"
timing=read(receipts/"independent-finishing-audio-qc.json")
voices={r["id"]:r for r in read(receipts/"ready-voice-manifest.json")["takes"]}
edits=[]
for row in timing["voicePlacements"]:
    stem=voices[row["id"]]
    edits.append(dict(id=row["id"],path=stem["filePath"],sha256=stem["sha256"],start=row["startSample"],
                      take=None,trim=0,originalGain=0,attack=.037,release=.090,eased=True,duck=0,
                      luna="luna" in row["id"]))
for row in read(root/"next-polish/voice-auditions-v2/placements.json")["placements"]:
    start,end=row["programmeSamples48k"]
    mix=row["mix"]
    edits.append(dict(id=row["id"],path=row["voice"]["path"],sha256=row["voice"]["sha256"],start=start,
                      take=end-start,trim=row["voice"]["inSample48k"],originalGain=mix["gainDb"],
                      attack=mix["fadeInSeconds"],release=mix["fadeOutSeconds"],eased=False,
                      duck=0.9 if "luna" in row["id"] else .65,luna="luna" in row["id"]))
# These two legacy callouts remained embedded in the centre after the intro
# moved from 38 to 64 seconds. Verify their actual stem match before changing them.
legacy=read(si/"next-candidate/voice/audio-timeline-bridged.json")["clips"]
for row in legacy:
    if row["id"] not in ("squircle-first","squircle-second"):
        continue
    edits.append(dict(id=row["id"],path=row["filePath"],sha256=row["sha256"],
                      start=round((row["startSeconds"]+26)*rate),take=None,trim=0,
                      originalGain=row["gainDb"],attack=row["fadeInSeconds"],release=row["fadeOutSeconds"],
                      eased=False,duck=.45,luna=False,confirmAlignment=True))
changes=[]
target=work/"Solunaria-voice-finish-48k24.wav"
with wave.open(parent["filePath"],"rb") as source, wave.open(str(target),"wb") as output:
    params=source.getparams()
    assert (params.nchannels,params.sampwidth,params.framerate,params.nframes)==(2,3,rate,187064000)
    output.setparams(params)
    cursor=0
    unchanged_hash=hashlib.sha256()
    def copy(n):
        while n:
            block=source.readframes(min(n,rate*12))
            assert len(block)>0
            output.writeframesraw(block)
            unchanged_hash.update(block)
            n-=len(block)//6
    for edit in sorted(edits,key=lambda row:row["start"]):
        assert sha(edit["path"])==edit["sha256"]
        dry=decode(edit["path"])[edit["trim"]:]
        dry=dry[:edit["take"]]
        start=edit["start"]
        assert start>=cursor
        n=len(dry)
        if edit.get("confirmAlignment"):
            # Frequency-weighted correlation in a 240 ms search window verifies
            # the embedded legacy voice's expected timeline position.
            source.setpos(start-5760)
            around=unpack(source.readframes(n+11520))
            x=voice_band(around)[::6].astype(np.float64)
            y=voice_band(dry)[::6].astype(np.float64)
            size=1<<(len(x)+len(y)-1).bit_length()
            result=np.fft.irfft(np.fft.rfft(x,size)*np.conj(np.fft.rfft(y,size)),size)[:len(x)-len(y)+1]
            lag=int(np.argmax(result))
            corr=float(result[lag]/(np.linalg.norm(y)*np.linalg.norm(x[lag:lag+len(y)])))
            source.setpos(cursor)
            if corr<.21 or abs(lag*6-5760)>48:
                print(f"Legacy {edit['id']} retained because the stem did not resolve at its expected sample ({corr:.3f})",flush=True)
                continue
            edit["alignmentCorrelation"]=round(corr,4)
        copy(start-cursor)
        base=unpack(source.readframes(n))
        prior=dry*10**(edit["originalGain"]/20)*fades(n,edit["attack"],edit["release"],edit["eased"])
        bed=base-prior
        edited,policy=process_voice(prior,edit["luna"])
        edge=fades(n,.055,.115,True)
        bed_gain=10**(-edit["duck"]*fades(n,.28,.34,True)/20)
        bed_adjusted=base+bed*(bed_gain-1)
        delta=(edited-prior)*edge
        # Reduce the stem gain for a peak-heavy callout as one coherent level
        # adjustment. This preserves transients without added limiting on the mix.
        peak_budget=min(.88,max(.838,float(np.max(np.abs(base)))))
        factor=1.
        if np.max(np.abs(bed_adjusted+delta))>peak_budget:
            left,right=0.,1.
            for _ in range(25):
                midpoint=(left+right)/2
                if np.max(np.abs(bed_adjusted+delta*midpoint)) <= peak_budget:
                    left=midpoint
                else:
                    right=midpoint
            factor=left
        result=bed_adjusted+delta*factor
        output.writeframesraw(pack(result))
        cursor=start+n
        speech=voice_band(prior)
        active=np.abs(speech)>max(.002, np.percentile(np.abs(speech),70))
        before=power_db(speech[active])-power_db(voice_band(bed)[active])
        after=power_db(voice_band(prior+delta*factor)[active])-power_db(voice_band(bed*bed_gain)[active])
        changes.append(dict(id=edit["id"],startSample=start,endSampleExclusive=cursor,
                            voiceSha256=edit["sha256"],voicePolicy=policy,bedDuckDb=edit["duck"],
                            monoSpeechToBedDbBefore=round(before,2),monoSpeechToBedDbAfter=round(after,2),
                            correlation=edit.get("alignmentCorrelation"),presenceAdjustmentScale=round(factor,4)))
        print(edit["id"],round(before,1),round(after,1),flush=True)
    copy(params.nframes-cursor)
report={"source":parent,"sampleRate":rate,"sampleFrames":params.nframes,"unchangedPcmSha256":unchanged_hash.hexdigest(),
        "output":{"path":str(target),"sha256":sha(target)},"changes":changes}
(work/"voice-edits.json").write_text(json.dumps(report,indent=2)+"\n")
