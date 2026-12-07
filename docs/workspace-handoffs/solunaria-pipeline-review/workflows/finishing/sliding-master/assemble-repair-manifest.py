#!/usr/bin/env python3
"""Admit only frame-counted, SHA-bound pictures into the production render."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys


def read(path):
    return json.loads(path.read_text())


def sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def shape(path):
    args = ["ffprobe", "-v", "error", "-select_streams", "v:0", "-count_frames",
            "-show_entries", "stream=width,height,r_frame_rate,nb_read_frames", "-of", "json", str(path)]
    stream = json.loads(subprocess.check_output(args, text=True))["streams"][0]
    return (stream["width"], stream["height"], stream["r_frame_rate"], int(stream["nb_read_frames"]))


def main():
    work, prior = map(Path, sys.argv[1:])
    plan = read(work / "window-plan.json")
    job = read(work / "rife-job.json")
    assert job["status"] == "ready_for_review"
    video = Path(job["asset"]["filePath"])
    assert sha(video) == job["asset"]["sha256"]
    repairs = plan["candidates"]
    assert shape(video) == (1920, 1080, "30/1", 4*len(repairs)-1)
    patches = []
    for i, candidate in enumerate(repairs):
        frame = candidate["startFrame"]
        assert candidate["endFrame"] == frame+1
        index = 4*i+1  # Odd positions between the actual left/right anchors.
        out = work / f"RIFE-{frame:06d}-2160p.mp4"
        if not out.exists():
            temporary = out.with_suffix(".pending.mp4")
            subprocess.run(["ffmpeg", "-v", "error", "-nostdin", "-y", "-threads", "2", "-i", str(video),
                            "-vf", f"select=eq(n\\,{index}),setpts=N/(30*TB),scale=3840:2160:flags=lanczos",
                            "-frames:v", "1", "-r", "30", "-an", "-c:v", "libx264", "-preset", "fast",
                            "-threads", "3", "-crf", "8", "-bf", "0", str(temporary)], check=True)
            temporary.rename(out)
        assert shape(out) == (3840, 2160, "30/1", 1)
        patches.append(dict(candidate, file=str(out), sha256=sha(out), method="comfy-rife-v4.26-heavy",
                            providerJobId=job["providerJobId"], outputFrame=index))
    for directory in (prior, prior / "map"):
        request = read(directory / "solunaria-request.json")
        assert request["source"]["sha256"] == plan["sourceSha256"]
        assert request["projectId"] == plan["project"]["projectId"]
        assert request["expectedRevision"] == plan["project"]["revision"]
        assert request["expectedSha256"] == plan["project"]["sha256"]
        old_job = read(directory / "solunaria-job-status.json")["job"]
        assert old_job["status"] == "ready_for_review"
        proof = read(directory / "solunaria-restored-proof.json")["result"]
        file = Path(proof["output"]["filePath"])
        window = request["window"]
        assert sha(file) == proof["output"]["sha256"]
        assert shape(file) == (3840, 2160, "30/1", window["endFrame"] - window["startFrame"])
        patches.append(dict(startFrame=window["startFrame"], endFrame=window["endFrame"], file=str(file),
                            sha256=proof["output"]["sha256"], method="comfy-seedvr2-handle-blended",
                            providerJobId=old_job["providerJobId"], direction=window["direction"]))
    patches.sort(key=lambda p: p["startFrame"])
    (work / "repairs.json").write_text(json.dumps({
        "project": plan["project"], "sourceSha256": plan["sourceSha256"],
        "patches": patches
    }, indent=2) + "\n")
    print(f"Admitted {len(patches)} exact picture replacements")


if __name__ == "__main__":
    main()
