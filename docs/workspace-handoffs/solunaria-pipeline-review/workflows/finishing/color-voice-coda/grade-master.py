#!/usr/bin/env python3
"""Grade the exact Solunaria cut, preserving the 30 fps programme clock."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import time
import numpy as np

root, work = map(Path, sys.argv[1:3])
source = root / "Solunaria-The-Little-Glow-Sliding-Master-1080p.mp4"
analysis = root / "iteration-workflow/sliding-master"
parent = json.loads(source.with_suffix(".json").read_text())
with source.open("rb") as stream:
    assert hashlib.file_digest(stream, "sha256").hexdigest() == parent["sha256"]
count = parent["frames"]
fps = 30
joins = json.loads((root / "Solunaria-Final-Transition-Audit.json").read_text())["joins"]
shots = sorted({0, count, *(j["frame"] for j in joins), 115235, 116315})
luma = np.memmap(analysis / "luma.gray", mode="r", dtype=np.uint8, shape=(count, 80, 144))
grades = []
for start, stop in zip(shots, shots[1:]):
    sample = luma[start:stop:max(1, (stop-start)//12)]
    p25, p50, p90 = map(float, np.percentile(sample, [25, 50, 90]))
    if 115235 <= start < 116315:
        gamma, saturation, look = 1., 1., "workflow screens"
    elif p50 < 40 and p25 < 28:
        gamma, saturation, look = 1.063, 0.985, "deep dusk"
    elif p50 < 68:
        gamma, saturation, look = 1.036, 0.994, "blue hour and warm practicals"
    elif p90 > 205:
        gamma, saturation, look = 0.994, 0.990, "bright highlights"
    else:
        gamma, saturation, look = 1.012, 0.986, "warmer midtones"
    grades.append({"firstFrame": start, "endFrame": stop, "gamma": gamma, "saturation": saturation,
                   "look": look, "sourceLumaPercentiles": [p25,p50,p90]})
(work/"grade-plan.json").write_text(json.dumps({"sourceSha256":parent["sha256"],"fps":fps,"primaries":"bt709",
    "transfer":"bt709","matrix":"bt709","range":"limited", "slices":grades}, indent=2)+"\n")
callback_left, callback_right, memory_origin = 114228, 114440, 2031
assert callback_right < 114455
if not (work/"map-memory.mp4").exists():
    frames = callback_right - callback_left
    base_cut = callback_left // fps
    memory_cut = memory_origin // fps
    base_offset, memory_offset = callback_left % fps, memory_origin % fps
    # The opening recollection uses a closer moving crop, amber luminance, and a
    # soft central falloff. It pulls away into the actual shoreline before the invitation.
    factor = (f"0.64*pow(sin(PI*clip((N-1)/{frames-1},0,1)),1.4)*"
              "clip(1-0.56*pow(2*X/W-1,2)-0.67*pow(2*Y/H-1,2),0,1)")
    graph = (
        f"[0:v]trim=start_frame={base_offset}:end_frame={base_offset+frames},setpts=N/(30*TB)[shore];"
        f"[1:v]trim=start_frame={memory_offset}:end_frame={memory_offset+frames},setpts=N/(30*TB),"
        "crop=1696:954:112:82,scale=1920:1080:flags=lanczos,setsar=1,eq=saturation=0.76:gamma=1.03[memory];"
        f"[shore][memory]blend=all_expr='A+(B-A)*({factor})':shortest=1[out]"
    )
    subprocess.run(["ffmpeg","-v","error","-nostdin","-y","-ss",str(base_cut),"-threads","3","-i",str(source),
        "-ss",str(memory_cut),"-threads","3","-i",str(source),"-filter_complex_threads","3",
        "-filter_complex",graph,"-map","[out]","-an","-frames:v",str(frames),"-r","30","-c:v","libx264",
        "-preset","fast","-crf","13","-threads","5","-bf","0","-video_track_timescale","30000",
        str(work/"map-memory.mp4")],check=True)
(work/"map-memory.json").write_text(json.dumps({"sourceFirstFrame":memory_origin,
    "destinationFirstFrame":callback_left,"destinationEndFrameExclusive":callback_right,
    "invitationFirstFrame":114455,"method":"motion-reframed central double exposure, exact-frame handles"},indent=2)+"\n")
print(f"{len(grades)} shot ranges and the {callback_right-callback_left}-frame map callback are prepared",flush=True)

def stream_shape(path):
    raw = subprocess.check_output(["ffprobe","-v","error","-select_streams","v:0",
        "-show_entries","stream=width,height,nb_frames,avg_frame_rate,color_primaries,color_transfer,color_space,color_range",
        "-of","json",str(path)],text=True)
    return json.loads(raw)["streams"][0]

def encode(start):
    stop = min(count,start+5400)
    dest = work / f"grade-{start:06d}.mp4"
    if dest.exists() and int(stream_shape(dest)["nb_frames"]) == stop-start:
        return dest
    by_frame={}
    for grade in grades:
        if grade["firstFrame"] >= stop or grade["endFrame"] <= start:
            continue
        at = max(start,grade["firstFrame"])-start
        by_frame[at] = (grade["gamma"],grade["saturation"])
    commands = work / f"grade-{start:06d}.commands"
    commands.write_text("".join(
        f"{max(0,a-0.02)/fps:.8f} eq@shot gamma {g:.3f}, eq@shot saturation {s:.3f};\n"
        for a,(g,s) in sorted(by_frame.items())))
    first = by_frame[0]
    grade = (f"sendcmd=f={commands.name},eq@shot=gamma={first[0]:.3f}:saturation={first[1]:.3f}:gamma_weight=0.66,"
             "limiter=min=16:max=235:planes=1,limiter=min=16:max=240:planes=6")
    args = ["ffmpeg","-v","error","-nostdin","-y","-threads","3","-ss",str(start//fps),"-i",str(source)]
    if start <= callback_left < stop:
        assert callback_right <= stop
        args += ["-threads","2","-i","map-memory.mp4","-filter_complex_threads","3","-filter_complex",
            f"[0:v]settb=1/30000,setpts=N*1000[original];[1:v]settb=1/30000,"
            f"setpts=(N+{callback_left-start})*1000[memory];[original][memory]"
            f"overlay=eof_action=pass:repeatlast=0:enable='between(n,{callback_left-start},{callback_right-start-1})',"
            f"{grade}[out]","-map","[out]"]
    else:
        args += ["-filter_threads","3","-map","0:v:0","-vf",grade]
    pending = dest.with_suffix(".part.mp4")
    args += ["-an","-sn","-dn","-map_metadata","-1","-map_chapters","-1","-frames:v",str(stop-start),
        "-r","30","-c:v","h264_videotoolbox","-profile:v","high","-level:v","4.2","-prio_speed","0",
        "-b:v","24M","-maxrate","38M","-bufsize","48M","-g","60","-bf","0","-video_track_timescale","30000",
        "-colorspace","bt709","-color_primaries","bt709","-color_trc","bt709","-color_range","tv",str(pending)]
    expected=(1920,1080,stop-start,"30/1")
    def dimensions(path):
        result=stream_shape(path)
        return (result["width"],result["height"],int(result["nb_frames"]),result["avg_frame_rate"])
    ready=False
    if pending.exists():
        try:
            ready=dimensions(pending)==expected
        except subprocess.CalledProcessError:
            pass
    if not ready:
        with (work/f"grade-{start:06d}.log").open("w") as log:
            subprocess.run(args,cwd=work,stdout=log,stderr=log,check=True)
    assert dimensions(pending)==expected
    # VideoToolbox sets the matrix but may omit primaries and transfer in SPS.
    # Write the explicit SDR interpretation into both the bitstream and MP4.
    tagged=dest.with_suffix(".tagged.mp4")
    subprocess.run(["ffmpeg","-v","error","-nostdin","-y","-i",str(pending),"-map","0:v:0","-c","copy",
        "-bsf:v","h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag=0",
        "-color_primaries","bt709","-color_trc","bt709","-colorspace","bt709","-color_range","tv",
        "-movflags","+write_colr","-video_track_timescale","30000",str(tagged)],check=True)
    result=stream_shape(tagged)
    assert all(result[k] == v for k,v in {"color_space":"bt709","color_primaries":"bt709",
                    "color_transfer":"bt709","color_range":"tv"}.items()), result
    tagged.rename(dest)
    print(f"Graded {start:6d}–{stop:6d}",flush=True)
    return dest

begin=time.monotonic()
starts=list(range(0,count,5400))
# Produce the final sequence and the opening first for immediate in-context review.
order=[starts[-1],starts[0],*starts[1:-1]]
with ThreadPoolExecutor(max_workers=2) as pool:
    rendered=sorted(pool.map(encode,order))
(work/"grade.ffconcat").write_text("ffconcat version 1.0\n"+"".join(f"file '{p.name}'\n" for p in rendered))
print(f"Verified {len(rendered)} graded picture sections in {time.monotonic()-begin:.0f} seconds",flush=True)
