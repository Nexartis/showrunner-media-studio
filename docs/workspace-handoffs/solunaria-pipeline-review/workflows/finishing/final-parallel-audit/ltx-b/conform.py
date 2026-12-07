"""Retain measured programme frames and review each generated transition."""
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import hashlib,json,subprocess,sys,fcntl

work=Path(sys.argv[1])
plan=json.loads((work/'ltx-plan.json').read_text())
film=Path(plan["source"])
ff=["ffmpeg","-v","error","-xerror","-nostdin"]
all_puddle = {x for x in plan["puddleBoundaries"]}

def stream(path):
    command=["ffprobe","-v","error","-select_streams","v:0","-count_frames",
             "-show_entries","stream=width,height,avg_frame_rate,nb_read_frames","-of","json",str(path)]
    return json.loads(subprocess.check_output(command,text=True))["streams"][0]
def sha(path):
    with open(path,"rb") as f:
        return hashlib.file_digest(f,"sha256").hexdigest()
def conform(item):
    ident=item["id"]
    folder=work/ident
    file=folder/"job.json"
    if not file.exists():
        return None
    job=json.loads(file.read_text())["job"]
    if job["status"]!="ready_for_review":
        return None
    asset=job["asset"]
    native=Path(asset["filePath"])
    assert sha(native)==asset["sha256"]
    orig=stream(native)
    assert (orig["width"],orig["height"],int(orig["nb_read_frames"]))==(960,544,item["nativeFrames"]),orig
    a,b=item["startFrame"],item["endFrame"]
    count=b-a
    out=folder/"conformed.mp4"
    receipt=folder/"conformed.json"
    if receipt.exists() and out.exists():
        row=json.loads(receipt.read_text())
        assert sha(out)==row["sha256"]
        return row
    sec,off=divmod(a,30)
    factor=(count-1)*24/((item["nativeFrames"]-1)*30)
    clock="settb=1/30,setpts=N,setsar=1,format=yuv420p"
    o=["-threads","2","-ss",str(sec),"-i",str(film),"-threads","2","-i",str(native)]
    g=[f"[0:v]trim=start_frame={off}:end_frame={off+count},{clock}[base]",
       f"[1:v]crop=960:540:0:2,settb=AVTB,setpts=(PTS-STARTPTS)*{factor:.9f},"
       f"framerate=fps=30:interp_start=0:interp_end=255:scene=100,tpad=stop_mode=clone:stop=3,"
       f"trim=end_frame={count},scale=1920:1080:flags=lanczos,"
       f"eq=gamma=1.010:saturation=0.987,limiter=min=16:max=235:planes=1,"
       f"limiter=min=16:max=240:planes=6,{clock}[clip]"]
    if item["cueFrame"] is None:
        # Hold the authored outer picture for the first and last programme frame.
        # Internal joins converge tightly to their shared still, at moving speed.
        used_base=False
        label="clip"
        for is_head, f, key in ((True,a,"startSeed"),(False,b,"endSeed")):
            outer=f in plan.get("outerBoundaries", (min(all_puddle),max(all_puddle)))
            if outer:
                reference="base"; used_base=True; ramp=13
            else:
                index=o.count("-i")
                o += ["-loop","1","-framerate","30","-i",item[key]]
                reference=f"seed{index}"; ramp=4
                g.append(f"[{index}:v]crop=iw:trunc(iw*9/16/2)*2,scale=1920:1080:flags=lanczos:"
                         f"out_color_matrix=bt709:out_range=tv,trim=end_frame={count},{clock}[{reference}]")
            n="(N-1)" if is_head else f"({count}-N)"
            weight=f"(0.5-0.5*cos(PI*clip({n}/{ramp},0,1)))"
            target="head" if is_head else "mapped"
            g.append(f"[{reference}][{label}]blend=all_expr='A+(B-A)*{weight}':shortest=1[{target}]")
            label=target
        if not used_base: g.pop(0)
    else:
        weight=f"(0.5-0.5*cos(PI*clip(min(N-1,{count}-N)/12,0,1)))"
        g += [f"[base][clip]blend=all_expr='A+(B-A)*{weight}':shortest=1[mapped]"]
    tmp=out.with_suffix(".part.mp4")
    with (folder/"conform.log").open("w") as log:
        subprocess.run(ff+["-y",*o,"-filter_complex_threads","3","-filter_complex",";".join(g),"-map","[mapped]",
            "-frames:v",str(count),"-r","30","-an","-c:v","libx264","-preset","fast","-threads","3","-crf","14","-bf","0",
            "-color_primaries","bt709","-color_trc","bt709","-colorspace","bt709","-color_range","tv",
            "-video_track_timescale","30000",str(tmp)],stdout=log,stderr=log,check=True)
    assert int(stream(tmp)["nb_read_frames"])==count
    tmp.rename(out)
    strip=folder/"review.jpg"
    subprocess.run(ff+["-y","-threads","2","-i",str(out),"-vf",
          f"select='eq(n,1)+eq(n,{count//4})+eq(n,{count//2})+eq(n,{3*count//4})+eq(n,{count-2})',"
          "scale=320:180,tile=5x1","-frames:v","1",str(strip)],check=True)
    result={**item,"file":str(out),"sha256":sha(out),"providerJobId":job["providerJobId"],
           "generatedSha256":asset["sha256"],"reviewStrip":str(strip)}
    receipt.write_text(json.dumps(result,indent=2)+"\n")
    print("Conformed",ident,flush=True)
    return result
def checked(item):
    try:
        folder=work/item["id"]
        folder.mkdir(exist_ok=True)
        with (folder/"local-conform.lock").open("w") as lock:
            fcntl.flock(lock,fcntl.LOCK_EX)
            return conform(item)
    except Exception as e:
        print("Conform failed",item["id"],str(e),flush=True)
        return None
with ThreadPoolExecutor(max_workers=4) as ex:
    rows=[x for x in ex.map(checked,plan["jobs"]) if x]
(work/"conformed.json").write_text(json.dumps(rows,indent=2)+"\n")
print(len(rows),"full-length local conform receipts")
