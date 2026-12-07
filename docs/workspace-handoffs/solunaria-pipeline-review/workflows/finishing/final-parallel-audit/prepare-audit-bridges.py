from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import hashlib,json,subprocess,sys
d,work,intake,spec=map(Path,sys.argv[1:])
source=d/"Solunaria-The-Little-Glow-Environmental-Master-1080p.mp4"
parent=json.loads(source.with_suffix(".json").read_text())
saved=json.loads((d/"iteration-workflow/sliding-master/project-revision.json").read_text())
brief=json.loads(spec.read_text())
def seed(n):
    p=intake/f"master-audit-{n:06d}.png"
    if not p.exists():
        s,f=divmod(n,30)
        subprocess.run(["ffmpeg","-v","error","-nostdin","-n","-ss",str(s),"-i",str(source),"-map","0:v:0",
            "-vf",f"trim=start_frame={f},scale=1536:864:flags=lanczos",
            "-frames:v","1",str(p)],check=True)
    return p
with ThreadPoolExecutor(max_workers=5) as x:
    list(x.map(seed,[f for q in brief for f in (q["startFrame"],q["endFrame"]-1)]))
out=[]
for q in brief:
    a,b=q["startFrame"],q["endFrame"]
    s,e=seed(a),seed(b-1)
    track=next((t for t in saved["draft"]["tracks"]
        if t["startSeconds"]<=q["cueFrame"]/30<t["endSeconds"]),saved["draft"]["tracks"][-1])
    out.append({**q,"trackId":track["id"],"track":track["title"],"nativeFrames":121,
        "startSeed":str(s),"endSeed":str(e),
        "startSha256":hashlib.sha256(s.read_bytes()).hexdigest(),
        "endSha256":hashlib.sha256(e.read_bytes()).hexdigest()})
(work/"ltx-plan.json").write_text(json.dumps({"source":str(source),"sourceSha256":parent["sha256"],
    "project":saved["record"],"jobs":out,"puddleBoundaries":[]},indent=2)+"\n")
