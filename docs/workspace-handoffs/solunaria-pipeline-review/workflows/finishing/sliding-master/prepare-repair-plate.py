#!/usr/bin/env python3
"""Collect ordered interpolation anchor pairs and edit witness frames."""
import json
from pathlib import Path
import subprocess
import sys

source, work = map(Path, sys.argv[1:])
plan = json.loads((work / "window-plan.json").read_text())
rows = plan["candidates"]
if not rows:
    raise SystemExit("The plan has no confirmed interpolation candidates")
if len(rows) > 24:
    raise SystemExit("Partition the anchor pairs into sets of no more than 24")

for index, row in enumerate(rows):
    frames = (row["leftAnchor"], row["rightAnchor"])
    minute, _ = divmod(frames[0], 30)
    begin = max(0, minute-1)
    offsets = [frame-begin*30 for frame in frames]
    select = "+".join(f"eq(n,{offset})" for offset in offsets)
    out = work / f"anchor-pair-{index:02d}.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-nostdin", "-n", "-ss", str(begin),
                    "-i", str(source), "-map", "0:v:0", "-an", "-sn", "-dn",
                    "-vf", f"select='{select}',setpts=N/(15*TB)", "-r", "15",
                    "-frames:v", "2", "-c:v", "libx264", "-threads", "2",
                    "-preset", "fast", "-crf", "8", "-bf", "0", str(out)], check=True)
playlist = work / "anchor-pairs.ffconcat"
playlist.write_text("ffconcat version 1.0\n" + "".join(
    f"file 'anchor-pair-{index:02d}.mp4'\n" for index in range(len(rows))))
plate = work / "interpolation-anchors.mp4"
subprocess.run(["ffmpeg", "-v", "error", "-nostdin", "-n", "-safe", "1", "-f", "concat",
                "-i", str(playlist), "-map", "0:v:0", "-c", "copy", "-bsf:v",
                "setts=pts=N/(15*TB):dts=N/(15*TB):duration=1/(15*TB)",
                "-video_track_timescale", "30000", str(plate)], check=True)
print(f"{len(rows)} independent repair pairs")
