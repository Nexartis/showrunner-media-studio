from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import hashlib,json,subprocess,sys
root,work=map(Path,sys.argv[1:])
src=root/"Solunaria-The-Little-Glow-Color-Voice-Coda-1080p.mp4"
record=json.loads(src.with_suffix(".json").read_text())
project=json.loads((root/"iteration-workflow/sliding-master/project-revision.json").read_text())
track_rows=project["draft"]["tracks"]
plans=[]
anchors=[]
def frame(n):
    p=work/f"source-{n:06d}.png"
    if not p.exists():
        sec,offset=divmod(n,30)
        subprocess.run(["ffmpeg","-v","error","-nostdin","-n","-threads","2","-ss",str(sec),"-i",str(src),
            "-map","0:v:0","-vf",f"trim=start_frame={offset},scale=1536:864:flags=lanczos",
            "-frames:v","1",str(p)],check=True)
    return p
for art in ["plaza","terrace"]:
    image=work/f"storyboard-{art}.png"
    size=subprocess.check_output(["magick","identify","-format","%w %h",str(image)],text=True)
    width,height=map(int,size.split())
    for i in range(3):
        y=round(i*height/3)+4
        h=round((i+1)*height/3)-y-4
        p=work/f"anchor-{art}-{i+1}.png"
        if not p.exists():
            subprocess.run(["magick",str(image),"-crop",f"{width-8}x{h}+4+{y}","+repage",
                "-resize","960x544^","-gravity","center","-extent","960x544",str(p)],check=True)
        anchors.append(p)
puddle=[72930,73104,73281,73458,73635,73812,73989,74166]
ends=[frame(puddle[0]),*anchors,frame(puddle[-1]-1)]
movements=[
("puddle-to-confetti","A point of reflected moonlight sits in the puddle for a breath. A small amber paper square sails low toward the edge. Rise and pull back gently with the square, allowing the amber lamps and wet cobbles to come into view, then reach the low wide endpoint."),
("confetti-to-brass","Track the same fleck sideways above the wet stones toward the nearest seated musician. Rise smoothly beside the woven sash and reveal the solid brass bell and one resting hand. Settle beside the bell without staging a strike."),
("brass-to-neighbours","Linger for a moment beside the bell and then dolly away from the musician. Tilt and raise the camera to reveal the three neighbors at the other side of the lane. Let their eyes and shoulders react naturally to the drifting paper, while each person keeps a distinct face and intact anatomy."),
("neighbours-to-arch","Walk alongside the trio for a moment. The camera naturally arcs behind the person in the rust shawl, who turns and walks toward the coast. Preserve the same plaza lighting and paving. Follow her towards the naturally opening stone arch, keeping the sea in the distance."),
("arch-to-terrace","Follow the slow forward movement under the stone arch, let the person move away toward the terrace while the camera slightly pans toward the bay at night. Gradually reveal the sideboard and its practical lantern and glass in the right foreground. Keep the horizon and architecture steady."),
("terrace-to-tumbler","Glide diagonally along the terrace sideboard following the water glint. Occlusion should be limited to natural foreground parallax. The same real glass becomes the foreground center of attention and the square of paper lands next to it. Show one glint travelling on the curved glass and a ripple at the endpoint."),
("tumbler-to-moon-song","Use the moon reflection on the clear tumbler as a soft optical match to the same reflection in the supplied stemless glass. Open the frame toward the sunset-colored terrace and the specific woman with red hood and specific DJ seated as a pair. Keep the exact supplied clothing and blue sunglasses near the end. A continuous gliding camera reaches the given endpoint before the track title."),
]
def add(ident,a,b,first,last,direction,cue=None,native=121):
    location=(a if cue is None else cue)/30
    rec=next((t for t in track_rows if t["startSeconds"]<=location<t["endSeconds"]),track_rows[-1])
    plans.append({"id":ident,"startFrame":a,"endFrame":b,"trackId":rec["id"],"track":rec["title"],
        "cueFrame":cue,"nativeFrames":native,"startSeed":str(first),"endSeed":str(last),
        "startSha256":hashlib.sha256(first.read_bytes()).hexdigest(),"endSha256":hashlib.sha256(last.read_bytes()).hexdigest(),
        "prompt":"A single continuous silent cinematic shot in Solunaria. "+direction+
            " Match the supplied start and end compositions, subject scale and camera direction; avoid graphic overlays. Preserve existing lighting, physical material and natural human behavior."})
for i,(name,direction) in enumerate(movements):
    add(name,puddle[i],puddle[i+1],ends[i],ends[i+1],direction,native=145)

joins={
106503:("pool-to-mallets","The warm pool's rippling stripes become aligned on the terrace. Move the camera forward and rise over the stone coping, passing through natural lantern light before settling along the wooden marimba keys and resting mallets. Preserve the nearby people as background."),
32702:("dj-close-to-terrace","Dolly gently back from DJ Squircle's existing sunglasses and headphones to reveal Luna in her original red hood seated beside him in the stone terrace. Hold skin tone, glasses, clothes and chair positions. Neither face changes identity."),
43780:("bay-to-couple","Sail in a low camera glide along the coastline at blue hour. Let the same sunset horizon persist as we swing alongside the lit terrace. Reveal the couple in an intimate over-the-shoulder view matching the endpoint."),
41007:("leaf-to-dance","Follow the leaf foreground past the sea rocks. Rise along the shoreline approach and continue into the open dance courtyard with a glancing warm lantern in frame. Travel into the empty floor and give the couple room."),
83112:("fret-to-bridge","Travel continuously from the existing guitar fretting hand down the intact strings to the bridge and plucking position. Track along the axis of the instrument. The horizon remains level; six coherent strings and human fingers stay anatomically stable."),
102174:("sunline-to-neighbour","Drift just above a sunrise reflection. Lift from the water and track past a terrace lantern, gently reveal the seated woman with her shawl as she turns toward her neighbors. Keep the direction of the moving sunshine and natural body geometry."),
105810:("bay-to-ceramic","Carry the sky and water reflection in one continuous visual path from the bay surface up across the rail and into the shallow handmade ceramic bowl. Keep the real bowl rim circular in perspective and stop moving forward before the water dominates the view."),
87732:("music-to-watermelon","Move sideways away from the musician and travel with the waterline toward the hands sharing pieces of watermelon. The instrument stays behind and exits frame early. Reveal the bustling table from a high gentle parallax move; keep hands anatomically stable."),
39553:("ridgeline-to-drum","Glide past a branch along the dark foreground at dusk and settle low by the resting hand and rim of the drum under the lit tree. The mountain horizon remains physically separated in depth and the drum retains its shape."),
83563:("guitar-to-hand-drum","Slide along the intact guitar and then away from it along the shoreline to reveal the separate drum and hands at the other end of the sitting group. The natural travel reveals both distinct instruments in their own space. Avoid stating a synchronized strike."),
82170:("wave-to-guitar","Follow foam along a slow wave toward the shoreline and move beside the guitar player. The instrument is already present in their arms. Solid strings and wood remain clear as the camera settles into the supplied angle."),
38098:("water-to-shawl","Follow a slight wake to shore, then rise to eye level and follow warm practical lights until the shawled listener is visible at the edge of the terrace. Match the head position, fabric and distinct shoreline."),
35330:("sunset-to-lantern","Carry the thin orange sunset glow into one lantern under the wooden table by traveling over the shore and settling into the low final framing. Maintain gentle parallax, a dusk horizon, and moving light without a full-frame flash."),
56406:("canopy-to-kite","Carry the cloth canopy's flowing edge as the camera travels out over the dry stone and enters the breezy hillside terrace. Reveal the kite as a separate object already above the two seated visitors. Keep fabric physical and the faces and hillside stable at the endpoint."),
}
bounds=[(j,j-63,j+72) for j in joins]
with ThreadPoolExecutor(max_workers=6) as ex:
    list(ex.map(frame,[n for _,a,b in bounds for n in (a,b-1)]))
for j,a,b in bounds:
    name,direction=joins[j]
    add(name,a,b,frame(a),frame(b-1),direction,cue=j)
(work/"ltx-plan.json").write_text(json.dumps({"source":str(src),"sourceSha256":record["sha256"],
 "project":project["record"],"jobs":plans,"puddleBoundaries":puddle},indent=2)+"\n")
print(f"Prepared {len(plans)} LTX compositions")
