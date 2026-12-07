#!/usr/bin/env python3
"""Classify a full programme in configurable windows without moving the timeline."""
import argparse
import json
from pathlib import Path
import numpy as np

FPS = 30
W, H = 144, 80


def clock(frame):
    seconds = frame / FPS
    minutes, rest = divmod(seconds, 60)
    return f"{int(minutes):02}:{rest:06.3f}"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("programme", type=Path)
    parser.add_argument("work", type=Path)
    parser.add_argument("--seconds", type=int, default=20)
    parser.add_argument("--handles", type=int, default=12)
    args = parser.parse_args()
    assert 2 <= args.seconds <= 120 and 2 <= args.handles <= FPS
    project = json.loads((args.work / "project-revision.json").read_text())
    handoff = json.loads((args.programme / "Solunaria-The-Little-Glow-Final-Cut-Candidate.json").read_text())
    for key in ("projectId", "revision", "sha256"):
        assert project["record"][key] == handoff["studioProject"][key]
    video = project["draft"]["encodedAssembly"]
    count = video["frameCount"]
    assert video["fps"] == FPS
    assert (args.work / "luma.gray").stat().st_size == count * W * H, "Full analysis input not ready"
    rows = np.memmap(args.work / "luma.gray", mode="r", dtype=np.uint8, shape=(count, W * H))
    adjacent = np.zeros(count)
    skip = np.zeros(count)
    luma = np.empty(count)
    for start in range(0, count, 320):
        stop = min(count, start + 320)
        previous = max(0, start - 2)
        data = rows[previous:stop].astype(np.int16)
        luma[start:stop] = data[start-previous:].mean(axis=1)
        delta = abs(data[1:] - data[:-1]).mean(axis=1)
        adjacent[max(1, start):stop] = delta[max(1, start)-previous-1:]
        delta = abs(data[2:] - data[:-2]).mean(axis=1)
        skip[max(2, start):stop] = delta[max(2, start)-previous-2:]

    audit = json.loads((args.programme / "Solunaria-Final-Transition-Audit.json").read_text())
    joins = audit["joins"]
    graphics = project["draft"]["production"]
    overlap = args.handles
    excluded = np.zeros(count, dtype=bool)
    excluded[:FPS * 25] = True
    excluded[-FPS * 95:] = True
    beats = project["draft"].get("musicalTiming", {}).get("markers", [])
    for frame in [j["frame"] for j in joins] + [
            round(m["timeSeconds"] * FPS) for m in beats if m.get("review") == "confirmed"]:
        excluded[max(0, frame-overlap):min(count, frame+overlap+1)] = True
    # The admitted source already has some baked graphics. Protect documented
    # spans and the terminal software walkthrough in addition to tracked overlays.
    for overlay in [*graphics.get("textOverlays", []), *graphics.get("annotations", [])]:
        if overlay.get("kind") not in (None, "title", "lyric", "credit", "workflow", "text"):
            continue
        offset = graphics["program"]["prerollSeconds"] if overlay.get("clock") == "recording" else 0
        if "endSeconds" in overlay:
            left = round((overlay["startSeconds"] + offset) * FPS)
            right = round((overlay["endSeconds"] + offset) * FPS)
            excluded[max(0, left-overlap):min(count, right+overlap)] = True
    accepted = []
    for frame in range(2, count-2):
        if excluded[frame]:
            continue
        a, b, motion = adjacent[frame], adjacent[frame+1], skip[frame+1]
        if min(a, b) > 6.5 and motion < min(a, b) * 0.3 and min(a, b) < max(a, b) * 0.88 + 2:
            accepted.append({"startFrame": frame, "endFrame": frame+1, "leftAnchor": frame-1,
                             "rightAnchor": frame+1, "observation": "isolated-picture-spike",
                             "metrics": [round(a, 3), round(b, 3), round(motion, 3)]})
        elif adjacent[frame] < 0.018 and adjacent[frame-1] > 1.4 and adjacent[frame+1] > 2.0:
            if adjacent[frame+1] / adjacent[frame-1] > 1.5 and adjacent[frame+1] < 11:
                accepted.append({"startFrame": frame, "endFrame": frame+1, "leftAnchor": frame-1,
                                 "rightAnchor": frame+1, "observation": "single-frame-hold",
                                 "metrics": [round(adjacent[frame-1], 3), round(a, 3), round(b, 3)]})

    windows = []
    stride = args.seconds * FPS
    for left in range(0, count, stride):
        right = min(count, left+stride)
        windows.append({"startFrame": left, "endFrame": right,
                        "analysisStartFrame": max(0, left-overlap),
                        "analysisEndFrame": min(count, right+overlap),
                        "joinFrames": [j["frame"] for j in joins if left <= j["frame"] < right],
                        "protectedFrames": int(excluded[left:right].sum()),
                        "candidateFrames": [r["startFrame"] for r in accepted
                                            if left <= r["startFrame"] < right],
                        "maxAdjacentLumaDifference": round(float(adjacent[left:right].max()), 3),
                        "minMeanLuma": round(float(luma[left:right].min()), 3)})
    (args.work / "window-plan.json").write_text(json.dumps({
        "project": handoff["studioProject"], "sourceSha256": handoff["sha256"],
        "fps": FPS, "frameCount": count, "windowSeconds": args.seconds, "handleFrames": overlap,
        "windows": windows,
        "candidates": [dict(item, time=clock(item["startFrame"])) for item in accepted],
    }, indent=2) + "\n")
    print(f"{len(windows)} windows, {count} frames, {len(accepted)} interpolation candidates")
    print(" ".join(f"{r['startFrame']}:{r['observation']}" for r in accepted))


if __name__ == "__main__":
    main()
