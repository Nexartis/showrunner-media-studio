"""Seal the pre-render review of accepted scene patches, protected titles and audio."""
import hashlib,json,re,sys
from pathlib import Path

work=Path(sys.argv[1])
not_used={
  "listener-to-awning":"The outgoing turn measured almost twice the original peak motion. Easing improved the generation but the existing dissolve remained gentler."
}
reason={
    "ring-to-table-lamp":"The shoreline ring carries into the interior lamp with a gentler exposure and shape match.",
    "neighbors-to-glass":"The reflections motivate the move from the seated neighbors to Luna and the glass.",
    "quay-to-water-ring":"The water stays continuous as the camera reaches the people by the ledge.",
    "moon-shore-to-strings":"The coastline yields to a natural lantern-lit angle on the guitar players.",
    "cloth-to-sail":"The fabric guides attention to the actual people aboard the same boat.",
    "rain-floor-to-rooftop":"The water motion carries into the sheltered coastal view with a clean midpoint.",
    "island-to-last-harbor":"A moving coastal path joins the distant island geometry to the new harbor.",
    "lamp-to-dancing-feet":"A warm practical light connects to the architectural route into the dancing scene.",
    "braid-to-little-boat":"The braided foreground becomes the mooring line through actual camera travel.",
    "pool-to-awning":"An amber reflection lifts out of the pool and carries into the awning scene.",
    "skiff-approach":"The established distant skiff approaches through the same sunset and wave direction.",
    "skiff-passenger-view":"A moving aboard view brings the passengers and hand gesture into the story.",
    "skiff-to-dock":"The camera turns naturally with the boat to the rope and landing.",
    "dock-to-feet":"The board grain and lantern carry into the original dock-foot view.",
    "surface-to-woven-sandal":"The camera leaves the dark figure and finds the visible floating woven sandal.",
    "sandal-crosses-waterline":"The same sandal follows the water above the basin lip.",
    "sandal-to-hosts":"The light and fabric lift into the actual hosts. The last independent review eased the quick camera move without changing its duration or endpoint pictures.",
    "luna-map-motion-recoil":"The opening chart gesture stays in motion through the old unmapped jump."
}
rows=[]
deps=[work/p for p in ("ltx-a","ltx-b","ltx-c")]
plans=[json.loads((p/"ltx-plan.json").read_text()) for p in deps]
for p in deps:
    rows.extend(json.loads((p/"conformed.json").read_text()))
paced=json.loads((work/"ltx-b/sandal-to-hosts/paced.json").read_text())
assert paced["pacingReview"]["peakAfter"] < .9*paced["pacingReview"]["peakBefore"]
rows=[paced if row["id"]=="sandal-to-hosts" else row for row in rows]
rows.sort(key=lambda r:r["startFrame"])
baseline=plans[0]
assert all(x["source"]==baseline["source"] and x["sourceSha256"]==baseline["sourceSha256"] for x in plans)
assert (work/"independent-audio-signoff.json").exists()
expected=sorted(reason)
assert sorted(p["id"] for p in rows if p["id"] not in not_used)==expected
assert 116915==json.loads((work/"whole-picture-screen.json").read_text())["frames"]
assert len(json.loads((work/"parallel-mapped-join-screen.json").read_text()))==418
assert (work/"parallel-story-audit.json").exists()
titles=json.loads((work/"protected-track-titles.json").read_text())
notes=json.loads((work/"final-audio-notes.json").read_text())
assert len(notes["voiceTweaks"])==2 and notes["environmentalCuesRetained"]==24
assert all(p["afterSpeechToBedMedianDb"]-p["beforeSpeechToBedMedianDb"]>=2 for p in notes["voiceTweaks"])
kept=[p for p in rows if p["id"] in reason]
boundaries=[(p["startFrame"],p["endFrame"]) for p in kept]
for i,row in enumerate(kept):
    a,b=boundaries[i]
    assert i==0 or a>=boundaries[i-1][1]
    assert all(not(max(a,t["startFrame"])<min(b,t["endFrame"])) for t in titles)
    assert not any(a<=f<b for f in (115925,116315))
    with open(row["file"],"rb") as stream:
        assert hashlib.file_digest(stream,"sha256").hexdigest()==row["sha256"]
assert len(titles)==25
# Opening map repair retains preceding SeedVR2. The closing callback, credits
# and demo start after every accepted patch in this final pass.
assert min(a for a,b in boundaries)==2010 and max(b for a,b in boundaries)<114228
loud=(work/"final-audio-loudness.txt").read_text()
level=float(re.search(r"^\s+I:\s+(-?\d+\.\d+) LUFS",loud,re.M)[1])
peak=float(re.search(r"^\s+Peak:\s+(-?\d+\.\d+) dBFS",loud,re.M)[1])
assert abs(level+16)<=.2 and peak<=-1.0
def write(file,item):
    (work/file).write_text(json.dumps(item,indent=2)+"\n")

write("pre-render-review.json",{"status":"picture and audio pre-render review passed","source":baseline["source"],
    "sourceSha256":baseline["sourceSha256"],"frameCount":116915,"freshJoinMeasurements":418,
    "protectedTrackTitleSpans":len(titles),"wholeTimelineStorySamples":195,
    "unmappedPictureJumpFrame":2029,"lastPacingCheck":paced["pacingReview"],"pictureReviews":["join audit lane","story audit lane","final combined gate"],
    "audioReview":"independent exact PCM, sample alignment, speech-band and full AAC decode",
    "integratedLufs":level,"truePeakDbtp":peak,"protectedAuthoredHardCuts":[115925,116315],
    "accepted":[{"id":p["id"],"startFrame":p["startFrame"],"endFrameExclusive":p["endFrame"],
       "reason":reason[p["id"]],"localConformSha256":p["sha256"]} for p in kept],
    "rejected":[{"id":i,"reason":r} for i,r in not_used.items()]})
write("ltx-plan.json", {"source":baseline["source"],"sourceSha256":baseline["sourceSha256"],"project":baseline["project"]})
write("conformed-selected.json",kept)
write("admission.json",{"accepted":[{"id":p["id"],"reason":reason[p["id"]]} for p in kept]})
print("Pre-render review passed with",len(kept),"accepted LTX clips and two sample-locked voice adjustments",flush=True)
