"""Assemble audited LTX patches and the independently verified targeted audio finish."""
from bisect import bisect_left, bisect_right
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import hashlib,json,subprocess,sys,re,wave
import numpy as np

work=Path(sys.argv[1])
plan=json.loads((work/"ltx-plan.json").read_text())
admission=json.loads((work/"admission.json").read_text())
all_patches=json.loads((work/"conformed-selected.json").read_text())
approved={r["id"]:r for r in admission["accepted"]}
patches=sorted((r for r in all_patches if r["id"] in approved),key=lambda p:p["startFrame"])
assert len(patches)==len(approved)
base=Path(plan["source"])
target=base.parent/"Solunaria-The-Little-Glow-Master-Review-Candidate-1080p.mp4"
pending=target.with_suffix(".pending.mp4")
finished_audio=work/"final-audio.m4a"
notes=json.loads((work/"final-audio-notes.json").read_text())
full_loudness=(work/"final-audio-loudness.txt").read_text()
integrated=float(re.search(r"^\s+I:\s+(-?\d+\.\d+) LUFS",full_loudness,re.M)[1])
peak=float(re.search(r"^\s+Peak:\s+(-?\d+\.\d+) dBFS",full_loudness,re.M)[1])
assert abs(integrated+16)<=.2 and peak<=-1.0
parent=json.loads(base.with_suffix(".json").read_text())
FOOT=116915
assert parent["sha256"]==plan["sourceSha256"] and parent["frames"]==FOOT

def sha(path):
    with open(path,"rb") as f:
        return hashlib.file_digest(f,"sha256").hexdigest()
assert sha(base)==plan["sourceSha256"]
ff=["ffmpeg","-v","error","-xerror","-nostdin"]
for i,p in enumerate(patches):
    assert sha(p["file"])==p["sha256"]
    assert i==0 or patches[i-1]["endFrame"]<=p["startFrame"]

def probe(path):
    return json.loads(subprocess.check_output(["ffprobe","-v","error","-show_streams",
       "-show_format","-show_chapters","-of","json",str(path)]))
def video(path):
    return next(s for s in probe(path)["streams"] if s["codec_type"]=="video")
def picture_check(path,count):
    pic=video(path)
    assert (int(pic["nb_frames"]),pic["width"],pic["height"],pic["start_pts"],pic["duration_ts"],
        pic["time_base"],pic["color_primaries"],pic["color_transfer"],pic["color_space"],pic["color_range"])==(
        count,1920,1080,0,count*1000,"1/30000","bt709","bt709","bt709","tv"),(path,pic)

def key_frames(path):
    raw=subprocess.check_output(["ffprobe","-v","error","-select_streams","v:0","-show_packets",
        "-show_entries","packet=pts,flags","-of","compact=p=0:nk=1",str(path)],text=True)
    return [int(pts)//1000 for pts,flags in (row.split("|") for row in raw.splitlines()) if "K" in flags]
def audio_hash(path):
    argv=["ffprobe","-v","error","-select_streams","a:0","-show_packets",
          "-show_entries","packet=pts,dts,duration,data_hash","-show_data_hash","sha256",
          "-of","compact=p=0:nk=1",str(path)]
    with subprocess.Popen(argv,stdout=subprocess.PIPE) as proc:
        digest=hashlib.file_digest(proc.stdout,"sha256").hexdigest()
        assert proc.wait()==0
    return digest
def luma(path,fr,count=1):
    sec,off=divmod(fr,30)
    data=subprocess.check_output(ff+["-threads","2","-ss",str(sec),"-i",str(path),"-map","0:v:0",
       "-vf",f"trim=start_frame={off},scale=144:80:flags=area,format=gray",
       "-fps_mode","passthrough","-frames:v",str(count),"-f","rawvideo","-"])
    return np.frombuffer(data,dtype=np.uint8).reshape(count,11520).astype(np.int16)

def process(start):
    stop=FOOT
    src=base
    entries=[p for p in patches if start<=p["startFrame"]<stop]
    if not entries:
        return [src]
    n=stop-start
    keys=[*key_frames(src),n]
    assert keys[0]==0 and keys==sorted(set(keys))
    windows=[]
    for p in entries:
        a,b=p["startFrame"]-start,p["endFrame"]-start
        l=keys[bisect_right(keys,max(0,a-2))-1]
        r=keys[bisect_left(keys,min(n,b+2))]
        if windows and l<=windows[-1][1]:
            windows[-1][1]=max(r,windows[-1][1])
            windows[-1][2].append(p)
        else:
            windows.append([l,r,[p]])
    boundaries=sorted({0,n,*(x for a,b,_ in windows for x in (a,b))})
    directory=work/"recode"/f"{start:06d}"
    directory.mkdir(parents=True,exist_ok=True)
    pattern=directory/"base-%03d.mp4"
    cut_times=",".join(f"{f/30:.8f}" for f in boundaries[1:-1])
    if cut_times:
        subprocess.run(ff+["-y","-i",str(src),"-map","0:v:0","-map_chapters","-1","-map_metadata","-1","-c","copy","-f","segment",
            "-segment_times",cut_times,"-segment_time_delta","0.000020","-reset_timestamps","1",
            "-segment_format_options","video_track_timescale=30000:movflags=+write_colr",str(pattern)],check=True)
    outs=[]
    for i,(l,r) in enumerate(zip(boundaries,boundaries[1:])):
        source=directory/f"base-{i:03d}.mp4" if cut_times else src
        count=r-l
        picture_check(source,count)
        # The split boundaries are codec keyframes. Confirm no frame moved inside
        # the original stream copy before feeding it to the encoder.
        if cut_times:
            delta=np.abs(luma(src,l)-luma(source,0)).mean()
            assert delta<.17,(source,delta)
        related=next((e for a,b,e in windows if a==l and b==r),[])
        if not related:
            outs.append(source);continue
        g=["[0:v]settb=1/30000,setpts=N*1000[base0]"]
        args=[*ff,"-y","-threads","3","-i",str(source)]
        for ix,item in enumerate(related,1):
            a=item["startFrame"]-start-l
            b=item["endFrame"]-start-l
            args+=["-threads","2","-i",item["file"]]
            g.append(f"[{ix}:v]settb=1/30000,setpts=(N+{a})*1000[replace{ix}]")
            g.append(f"[base{ix-1}][replace{ix}]overlay=eof_action=pass:repeatlast=0:"
                f"enable='between(n,{a},{b-1})'[base{ix}]")
        raw=directory/f"graded-{i:03d}.mp4"
        dest=directory/f"applied-{i:03d}.mp4"
        args+=["-filter_complex_threads","3","-filter_complex",";".join(g),"-map",f"[base{len(related)}]",
            "-an","-frames:v",str(count),"-r","30","-c:v","h264_videotoolbox","-profile:v","high","-level:v","4.2",
            "-prio_speed","0","-b:v","24M","-maxrate","38M","-bufsize","48M","-g","60","-bf","0",
            "-video_track_timescale","30000","-color_primaries","bt709","-color_trc","bt709","-colorspace","bt709",
            "-color_range","tv",str(raw)]
        subprocess.run(args,check=True)
        subprocess.run(ff+["-y","-i",str(raw),"-map","0:v:0","-c","copy",
            "-bsf:v","h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag=0",
            "-color_primaries","bt709","-color_trc","bt709","-colorspace","bt709","-color_range","tv",
            "-video_track_timescale","30000","-movflags","+write_colr",str(dest)],check=True)
        picture_check(dest,count)
        outs.append(dest)
    print("Conformed sections",start,stop,len(entries),flush=True)
    return outs

with ThreadPoolExecutor(max_workers=3) as workers:
    fragments=process(0)
listing=work/"master.ffconcat"
listing.write_text("ffconcat version 1.0\n"+"".join(f"file '{p}'\n" for p in fragments))
subprocess.run(ff+["-n","-f","concat","-safe","0","-i",str(listing),"-i",str(base),
     "-i",str(finished_audio),"-map","0:v:0","-map","2:a:0","-map_metadata","1","-map_chapters","1","-c","copy",
    "-bsf:v","setts=pts=N/(30*TB):dts=N/(30*TB):duration=1/(30*TB)",
    "-color_primaries","bt709","-color_trc","bt709","-colorspace","bt709","-color_range","tv",
    "-video_track_timescale","30000","-movflags","+faststart+write_colr",str(pending)],check=True)
picture_check(pending,FOOT)
old_result,new_result=probe(base),probe(pending)
chapter=lambda p:[(c["start_time"],c["end_time"],c.get("tags")) for c in p["chapters"]]
assert chapter(old_result)==chapter(new_result)
before_audio=next(x for x in old_result["streams"] if x["codec_type"]=="audio")
after_audio=next(x for x in new_result["streams"] if x["codec_type"]=="audio")
assert all(before_audio[k]==after_audio[k] for k in ("start_pts","duration_ts","time_base","sample_rate","channels","nb_frames"))
assert int(after_audio["duration_ts"])==187064000

def pcm_match():
    a_path=Path(notes["sourcePcm"]["file"])
    b_path=Path(notes["pcmOutput"]["file"])
    assert sha(a_path)==notes["sourcePcm"]["sha256"] and sha(b_path)==notes["pcmOutput"]["sha256"]
    with wave.open(str(a_path),"rb") as a,wave.open(str(b_path),"rb") as b:
        assert a.getparams()==b.getparams()
        total=a.getnframes(); cursor=0; verified=0
        for window in [*notes["voiceTweaks"],{"startSample":total,"endSampleExclusive":total}]:
            x,y=window["startSample"],window["endSampleExclusive"]
            for i in range(cursor,x,480000):
                count=min(480000,x-i)
                assert a.readframes(count)==b.readframes(count),i
                verified+=count
            if y>x:
                assert a.readframes(y-x)!=b.readframes(y-x)
            cursor=y
    return verified
def cadence():
    arguments=["ffprobe","-v","error","-select_streams","v:0","-show_packets",
          "-show_entries","packet=pts,dts,duration","-of","compact=p=0:nk=1",str(pending)]
    n=0
    with subprocess.Popen(arguments,stdout=subprocess.PIPE,text=True) as p:
        for line in p.stdout:
            t,d,span=map(int,line.split("|"))
            assert t==d==n*1000 and span==1000,(n,t,d,span)
            n+=1
        assert p.wait()==0
    assert n==FOOT

def decode():
    subprocess.run(ff+["-threads","5","-i",str(pending),"-map","0:v:0","-map","0:a:0","-f","null","-"],check=True)

def fingerprint(p):
    a,b=p["startFrame"],p["endFrame"]
    middle=(b-a)//2
    change=float(np.abs(luma(base,a+middle)-luma(pending,a+middle)).mean())
    fitted=float(np.abs(luma(p["file"],middle)-luma(pending,a+middle)).mean())
    assert change>1.0 and fitted<1.5,(p["id"],change,fitted)
    def untouched(frame):
        return not any(q["startFrame"]<=frame<q["endFrame"] for q in patches)
    outside={}
    for f in (a-1,b):
        if untouched(f):
            delta=float(np.abs(luma(base,f)-luma(pending,f)).mean())
            assert delta<2.2,(p["id"],f,delta)
            outside[str(f)]=round(delta,3)
    return {"id":p["id"],"programmeFrame":a+middle,"differenceFromPriorPicture":round(change,3),
        "placementMeanLumaError":round(fitted,3),"originalHandleMeanLumaError":outside}


with ThreadPoolExecutor(max_workers=6) as ex:
    hashes=[ex.submit(audio_hash,x) for x in (finished_audio,pending)]
    pcm_check=ex.submit(pcm_match)
    framecheck=ex.submit(cadence)
    decode_check=ex.submit(decode)
    fitted=list(ex.map(fingerprint,patches))
    assert hashes[0].result()==hashes[1].result()
    print("Verified",len(fitted),"placed picture mids, exact final AAC, and",len(new_result["chapters"]),"chapters",flush=True)
    pcm_untouched=pcm_check.result()
    print("Verified",pcm_untouched,"unchanged PCM samples/channel outside two whisper windows",flush=True)
    framecheck.result()
    print("Verified exact 30 fps cadence on all video packets",flush=True)
    decode_check.result()
    print("Verified full decode",flush=True)
assert not target.exists()
digest=sha(pending)
pending.rename(target)
receipt={"movie":str(target),"sha256":digest,"parentSha256":plan["sourceSha256"],"frameCount":FOOT,
    "durationSeconds":float(new_result["format"]["duration"]),"finalAudioPacketTimelineAndPayloadSha256":hashes[0].result(),
    "pcmSamplesPerChannelUnchanged":pcm_untouched,"voiceTweaks":notes["voiceTweaks"],
    "environmentalCuesRetained":notes["environmentalCuesRetained"],"integratedLufs":integrated,"truePeakDbtp":peak,
    "chaptersVerified":len(new_result["chapters"]),"resolution":[1920,1080],"color":"BT.709 limited","fullDecode":"passed",
    "accepted":[{**p,"admission":approved[p["id"]]} for p in patches],"placementChecks":fitted,
    "audit":str(work/"pre-render-review.json")}
target.with_suffix(".json").write_text(json.dumps(receipt,indent=2)+"\n")
print(target,flush=True)
