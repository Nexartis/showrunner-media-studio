"""Record visual editorial review and retain only clean verified takes."""
import json,sys
from pathlib import Path

work=Path(sys.argv[1]); root=work.parents[1]
audit=json.loads((root/"Solunaria-Final-Transition-Audit.json").read_text())
plan=json.loads((work/"ltx-plan.json").read_text())
measure=json.loads((work/"picture-motion-metrics.json").read_text())
brief={
    "puddle-to-confetti":"The reflection gets a short beat before the camera lifts to reveal the wet plaza and one paper fleck.",
    "confetti-to-brass":"Follow the fleck into a distinct brass detail. Eased the busiest camera movement while keeping the original programme duration.",
    "brass-to-neighbours":"Leave the metal detail and reveal three distinct neighbors moving together in the same physical plaza.",
    "neighbours-to-arch":"Follow the red shawl through the street. Eased the quick camera move while preserving the clip's length.",
    "arch-to-terrace":"Carry the same moon and lanterns into an open bay view with unbroken forward motion.",
    "terrace-to-tumbler":"Move along the sideboard into the actual glass reflection, keeping the bay and people in depth.",
    "tumbler-to-moon-song-clean":"Match the reflection into the next track's terrace from a clean endpoint. The authored title stays on its own original frames.",
    "pool-to-mallets":"An actual rising camera follows the stone coping to the instrument, replacing a jump between compositions.",
    "dj-close-to-terrace":"Widen from the DJ portrait to the two hosts. Preserve identity, clothing and spatial placement.",
    "bay-to-couple":"Follow the sunset horizon to the couple through a moving terrace reveal.",
    "leaf-to-dance":"Carry the shoreline foreground and ease into the courtyard with a brief moving optical blend.",
    "fret-to-bridge":"Connect two scales of guitar detail along the instrument axis. Both string shots remain recognizable.",
    "sunline-to-neighbour":"Bring the sunrise into the seated scene through a coherent moving atmospheric match.",
    "bay-to-ceramic":"Resolve bay reflections in the handmade ceramic bowl before the camera settles.",
    "music-to-watermelon":"Use a moving coast-to-table overlap with the hands and fruit visible at the destination.",
    "ridgeline-to-drum":"Move the dusk horizon into a grounded drum detail through an atmospheric overlap.",
    "guitar-to-hand-drum":"Separate the guitar and hand drum in the endpoints, with a moment of shared water and lantern light.",
    "water-to-shawl":"Move from tide to person with the same coastal palette and an optical overlap.",
    "sunset-to-lantern":"Transfer the warm line of the setting sun to the lamp with soft natural movement.",
    "canopy-to-kite":"Carry the fall of fabric and reveal the real kite as a separate object in the following scene."
}
rows=json.loads((work/"conformed.json").read_text())
rows=[p for p in rows if p["id"]!="tumbler-to-moon-song"]
clean=work/"clean-title-take/tumbler-to-moon-song-clean/conformed.json"
assert clean.exists()
rows.append(json.loads(clean.read_text()))
rows=[json.loads((work/r["id"]/"paced.json").read_text()) if (work/r["id"]/"paced.json").exists() else r for r in rows]
accepted=[{"id":p["id"],"reason":brief[p["id"]],"reviewStrip":p["reviewStrip"]}
          for p in rows if p["id"] in brief]
assert len(accepted)==len(brief)==20
(work/"conformed-selected.json").write_text(json.dumps(rows,indent=2)+"\n")
exclusions=[
  {"id":"tumbler-to-moon-song","reason":"Generated lettering appeared before the authored track title. Replaced with a clean-endpoint take."},
  {"id":"wave-to-guitar","reason":"The generated approach introduces a faster camera jump than the existing moving dissolve. Retained the better source join."}
]
low=json.loads((work/"whole-timeline-low-motion-screen.json").read_text())
puddle=[p for p in rows if p["id"] in brief and p["cueFrame"] is None]
cover=(min(p["startFrame"] for p in puddle),max(p["endFrame"] for p in puddle))
joined={p["cueFrame"]:p for p in rows if p["id"] in brief and p["cueFrame"] is not None}
metrics={p["id"]:p for p in measure}
records=[]
for row in audit["joins"]:
    frame=row["frame"]
    if frame in joined:
        p=joined[frame]
        decision={"action":"place-reviewed-ltx","shot":p["id"],"reason":brief[p["id"]],"motion":metrics.get(p["id"])}
    elif cover[0] <= frame < cover[1]:
        decision={"action":"replace-with-seven-shot-plaza-sequence","reason":"The reflection was visible for many bars without meaningful framing variety."}
    elif row["method"]=="intentional-cut":
        decision={"action":"preserve-intentional-cut","reason":row["priorRationale"]}
    elif frame==116585:
        decision={"action":"retain-credits-transition","reason":"The outgoing and incoming credit text are baked into this intentional dissolve."}
    elif frame==82170:
        decision={"action":"retain-reviewed-source","reason":exclusions[1]["reason"],"motion":metrics.get("wave-to-guitar")}
    else:
        decision={"action":"retain-reviewed-source","reason":row["finalDecision"]}
    records.append({**row,"currentDecision":decision})
(work/"final-join-decisions.json").write_text(json.dumps({
   "parentSha256":plan["sourceSha256"],"reviewedMappedJoins":len(records),"joins":records,
   "lowMotionScreen":low,"lowMotionDisposition":"The 18 slow windows were visually sampled. The puddle had the repeated composition that needed rebuilding. The other sampled passages showed progressing camera geography, live instrument movement or intentional shoreline breathing room.",
   "puddleReplacementFrames":cover,"accepted":accepted,"excluded":exclusions},indent=2)+"\n")
(work/"admission.json").write_text(json.dumps({"accepted":accepted,"excluded":exclusions},indent=2)+"\n")
print(f"Admitted {len(accepted)} exact picture changes and recorded {len(records)} join decisions")
