#!/usr/bin/env python3
"""Join the polished picture and sample-locked sound, then verify the delivery."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
import wave
import numpy as np

root, work = map(Path,sys.argv[1:3])
parent = root/"Solunaria-The-Little-Glow-Sliding-Master-1080p.mp4"
target = root/"Solunaria-The-Little-Glow-Color-Voice-Coda-1080p.mp4"
current = target.with_suffix(".pending.mp4")
sound = work/"audio-v3/soundtrack.m4a"
edits = json.loads((work/"audio-v3/voice-edits.json").read_text())
grades = json.loads((work/"grade-plan.json").read_text())
coda = json.loads((work/"map-memory.json").read_text())
assert len(edits["changes"]) == 8
assert all(e["monoSpeechToBedDbAfter"]>e["monoSpeechToBedDbBefore"] for e in edits["changes"])
match = (work/"audio-v3/loudness.txt").read_text()
integrated = float(re.search(r"^\s+I:\s+(-?\d+\.\d+) LUFS",match,re.M)[1])
peak = float(re.search(r"^\s+Peak:\s+(-?\d+\.\d+) dBFS",match,re.M)[1])
assert abs(integrated+16.0) <= .3 and peak<=-1.0,(integrated,peak)
assert not target.exists() and not target.with_suffix(".json").exists()
subprocess.run(["ffmpeg","-v","error","-nostdin","-n","-safe","1","-f","concat",
    "-i",str(work/"grade.ffconcat"),"-i",str(sound),"-i",str(parent),
    "-map","0:v:0","-map","1:a:0","-map_metadata","2","-map_chapters","2",
    "-metadata","title=Solunaria — The Little Glow",
    "-c","copy","-bsf:v","setts=pts=N/(30*TB):dts=N/(30*TB):duration=1/(30*TB)",
    "-color_primaries","bt709","-color_trc","bt709","-colorspace","bt709","-color_range","tv",
    "-video_track_timescale","30000","-movflags","+faststart+write_colr",str(current)],check=True)

def probe(path):
    return json.loads(subprocess.check_output(["ffprobe","-v","error","-show_streams",
          "-show_chapters","-show_format","-of","json",str(path)]))
source,out=probe(parent),probe(current)
chapters=lambda r:[(c["start_time"],c["end_time"],c["tags"]) for c in r["chapters"]]
assert chapters(source)==chapters(out)
pic=next(s for s in out["streams"] if s["codec_type"]=="video")
old=next(s for s in source["streams"] if s["codec_type"]=="video")
snd=next(s for s in out["streams"] if s["codec_type"]=="audio")
snd_old=next(s for s in source["streams"] if s["codec_type"]=="audio")
assert (int(pic["nb_frames"]),pic["r_frame_rate"],pic["width"],pic["height"],
        pic["start_pts"],pic["duration_ts"],pic["color_primaries"],pic["color_transfer"],
        pic["color_space"],pic["color_range"])==(int(old["nb_frames"]),"30/1",1920,1080,0,
        old["duration_ts"],"bt709","bt709","bt709","tv")
assert snd["sample_rate"]==snd_old["sample_rate"]
assert snd["start_pts"]==snd_old["start_pts"] and snd["duration_ts"]==snd_old["duration_ts"]==187064000

def pcm_check():
    parent_path=Path(edits["source"]["filePath"])
    master_path=Path(edits["output"]["path"])
    count=0
    with wave.open(str(parent_path),"rb") as a,wave.open(str(master_path),"rb") as b:
        assert a.getparams()==b.getparams()
        current=0
        for edit in [*edits["changes"],{"startSample":a.getnframes(),"endSampleExclusive":a.getnframes()}]:
            start,end=edit["startSample"],edit["endSampleExclusive"]
            for n in range(current,start,480_000):
                length=min(start-n,480_000)
                assert a.readframes(length)==b.readframes(length),n
                count+=length
            if end>start:
                assert a.readframes(end-start)!=b.readframes(end-start),start
            current=end
    return count

def stream_hash(path):
    return subprocess.check_output(["ffmpeg","-v","error","-nostdin","-i",str(path),
        "-map","0:a:0","-c","copy","-f","streamhash","-"],text=True).strip()

def picture_clock():
    ffprobe=["ffprobe","-v","error","-select_streams","v:0","-show_packets",
        "-show_entries","packet=pts,dts,duration","-of","compact=p=0:nk=1",str(current)]
    n=0
    with subprocess.Popen(ffprobe,stdout=subprocess.PIPE,text=True) as process:
        for line in process.stdout:
            p,d,len_=map(int,line.split("|"))
            assert p==d==n*1000 and len_==1000,(n,p,d,len_)
            n+=1
        assert process.wait()==0
    assert n==int(pic["nb_frames"])
    return n

def decode():
    subprocess.run(["ffmpeg","-v","error","-xerror","-nostdin","-threads","5","-i",str(current),
        "-map","0:v:0","-map","0:a:0","-f","null","-"],check=True)
    return True

def gray(path,frame):
    sec,offset=divmod(frame,30)
    raw=subprocess.check_output(["ffmpeg","-v","error","-nostdin","-threads","2","-ss",str(sec),
        "-i",str(path),"-map","0:v:0","-vf",
        f"trim=start_frame={offset},scale=144:80:flags=area,format=gray","-fps_mode","passthrough",
        "-frames:v","1","-f","rawvideo","-"])
    return np.frombuffer(raw,dtype=np.uint8).astype(np.int16)

left,right,invite=[coda[k] for k in ("destinationFirstFrame","destinationEndFrameExclusive","invitationFirstFrame")]
checks={str(t):round(float(np.mean(np.abs(gray(parent,t)-gray(current,t)))),3)
        for t in [left-1,left,(left+right)//2,right-1,right,invite+3,116914]}
assert checks[str((left+right)//2)]>6
assert max(v for k,v in checks.items() if k!=str((left+right)//2))<6,checks
print("Verified the changed map centre, its entry and exit, invitation and last frame.",flush=True)
with ThreadPoolExecutor(max_workers=5) as ex:
    untouched=ex.submit(pcm_check)
    origin_hash=ex.submit(stream_hash,sound)
    delivered_hash=ex.submit(stream_hash,current)
    cadence=ex.submit(picture_clock)
    dec=ex.submit(decode)
    untouched_frames=untouched.result()
    assert origin_hash.result()==delivered_hash.result()
    print(f"Verified {untouched_frames:,} unchanged PCM samples per channel and exact delivery AAC packets.",flush=True)
    assert cadence.result()==int(pic["nb_frames"])
    print(f"Verified {pic['nb_frames']} frame positions and {len(out['chapters'])} chapters.",flush=True)
    assert dec.result()
    print("Full picture and audio decode passed.",flush=True)

with current.open("rb") as f:
    digest=hashlib.file_digest(f,"sha256").hexdigest()
current.rename(target)
record={"movie":str(target),"sha256":digest,"parentSha256":grades["sourceSha256"],
        "frames":int(pic["nb_frames"]),"durationSeconds":float(out["format"]["duration"]),
        "raster":[pic["width"],pic["height"]],"fps":30,
        "grade":{"ranges":len(grades["slices"]),"primaries":"bt709","transfer":"bt709","matrix":"bt709","range":"limited"},
        "coda":coda,"codaLumaComparison":checks,"voiceEdits":edits["changes"],"integratedLufs":integrated,
        "truePeakDbtp":peak,"unchangedPcmSampleFrames":untouched_frames,
        "chaptersVerified":len(out["chapters"]),"fullDecode":"passed"}
target.with_suffix(".json").write_text(json.dumps(record,indent=2)+"\n")
print(target,flush=True)
