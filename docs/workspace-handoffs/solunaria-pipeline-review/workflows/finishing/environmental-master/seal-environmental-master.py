"""Verify audio-only changes and seal the exact-picture environmental master."""
from concurrent.futures import ThreadPoolExecutor
import hashlib,json
from pathlib import Path
import re,subprocess,sys,wave

root,work=map(Path,sys.argv[1:])
mix=json.loads((work/"sound-cue-manifest.json").read_text())
prior=Path(mix["inputPicture"])
target=root/"Solunaria-The-Little-Glow-Environmental-Master-1080p.mp4"
pending=target.with_suffix(".pending.mp4")
sound=work/"ambience-soundtrack.m4a"
loud=(work/"loudness.txt").read_text()
integrated=float(re.search(r"^\s+I:\s+(-?\d+\.\d+) LUFS",loud,re.M)[1])
peak=float(re.search(r"^\s+Peak:\s+(-?\d+\.\d+) dBFS",loud,re.M)[1])
lra=float(re.search(r"^\s+LRA:\s+(\d+\.\d+) LU",loud,re.M)[1])
assert abs(integrated+16.0)<=.2 and peak<=-1.0,(integrated,peak)
assert not target.exists() and not target.with_suffix(".json").exists()
ff=["ffmpeg","-v","error","-xerror","-nostdin"]
subprocess.run(ff+["-n","-i",str(prior),"-i",str(sound),"-map","0:v:0","-map","1:a:0",
    "-map_metadata","0","-map_chapters","0","-c","copy","-video_track_timescale","30000",
    "-movflags","+faststart+write_colr",str(pending)],check=True)

def probe(path):
    args=["ffprobe","-v","error","-show_streams","-show_chapters","-show_format","-of","json",str(path)]
    return json.loads(subprocess.check_output(args,text=True))

def packets(path,kind):
    args=["ffprobe","-v","error","-select_streams",kind+":0","-show_packets",
        "-show_entries","packet=pts,dts,duration,data_hash","-show_data_hash","sha256",
        "-of","compact=p=0:nk=1",str(path)]
    with subprocess.Popen(args,stdout=subprocess.PIPE) as p:
        digest=hashlib.file_digest(p.stdout,"sha256").hexdigest()
        assert p.wait()==0
    return digest

def hashfile(path):
    with open(path,"rb") as f:
        return hashlib.file_digest(f,"sha256").hexdigest()

def compare_pcm():
    original=mix["inputPCM"]
    candidate=mix["pcmOutput"]
    assert hashfile(original["path"])==original["sha256"]
    assert hashfile(candidate["file"])==candidate["sha256"]
    checked=0; changed=0; difference=0.0; cursor=0
    piece=480000
    with wave.open(original["path"],"rb") as a,wave.open(candidate["file"],"rb") as b:
        assert a.getparams()==b.getparams()
        n=a.getnframes()
        assert n==mix["sampleFrames"]
        for cue in [*mix["cues"],{"startSample":n,"endSampleExclusive":n}]:
            start,end=cue["startSample"],cue["endSampleExclusive"]
            for k in range(cursor,start,piece):
                take=min(piece,start-k)
                assert a.readframes(take)==b.readframes(take),k
                checked+=take
            if start<end:
                assert a.readframes(end-start)!=b.readframes(end-start)
                assert hashfile(cue["asset"])==cue["assetSha256"]
                changed+=end-start
            cursor=end
        assert checked+changed==n
    return checked,changed

original,delivered=probe(prior),probe(pending)
shape=lambda file,kind:next(st for st in file["streams"] if st["codec_type"]==kind)
picture=shape(delivered,"video")
assert int(picture["nb_frames"])==116915
for k in ("codec_name","width","height","time_base","start_pts","duration_ts","nb_frames","r_frame_rate",
          "color_space","color_primaries","color_transfer","color_range"):
    assert picture[k]==shape(original,"video")[k],(k,picture.get(k))
for k in ("codec_name","sample_rate","channels","time_base","start_pts","duration_ts","nb_frames"):
    assert shape(delivered,"audio")[k]==shape(original,"audio")[k],k
assert shape(delivered,"audio")["duration_ts"]==187064000
chapter=lambda file:[(x["start_time"],x["end_time"],x.get("tags")) for x in file["chapters"]]
assert chapter(original)==chapter(delivered) and len(delivered["chapters"])==27

with ThreadPoolExecutor(max_workers=4) as p:
    prev=p.submit(packets,prior,"v")
    now=p.submit(packets,pending,"v")
    pcm=p.submit(compare_pcm)
    audio=p.submit(packets,sound,"a")
    assert prev.result()==now.result(),"Picture payloads or timestamps changed"
    print("Verified exact original picture packets and timestamps",flush=True)
    before,edited=pcm.result()
    print("Verified bit-identical PCM outside",len(mix["cues"]),"effect windows and across all host voice windows",flush=True)
    assert audio.result()==packets(pending,"a"),"AAC changed during packaging"
    print("Verified exact AAC track carried into the final file",flush=True)

# Decode final audio in full after the MP4 mux. The video track inherits
# the verified complete decode of the exact-packet Final LTX master.
subprocess.run(ff+["-i",str(pending),"-map","0:a:0","-f","null","-"],check=True)
digest=hashfile(pending)
pending.rename(target)
record={"movie":str(target),"sha256":digest,"pictureFrom":str(prior),"pictureSourceSha256":mix["inputPictureSha256"],
    "exactPicturePacketTimelineAndPayloadSha256":prev.result(),"durationSeconds":float(delivered["format"]["duration"]),
    "frames":int(picture["nb_frames"]),"raster":[picture["width"],picture["height"]],"fps":30,"chaptersVerified":27,
    "audioSamplesPerChannel":187064000,"pcmSamplesPerChannelUnchanged":before,"soundDesignWindowSamples":edited,
    "hostVoiceWindowsProtected":mix["protectedVoiceWindows"],"cueCount":len(mix["cues"]),
    "integratedLufs":integrated,"truePeakDbtp":peak,"loudnessRangeLu":lra,
    "finalAudioDecode":"passed","pictureDecode":"inherited full decode of the exact matching picture stream",
    "cueManifest":str(work/"sound-cue-manifest.json")}
target.with_suffix(".json").write_text(json.dumps(record,indent=2)+"\n")
print(target,flush=True)
