#!/usr/bin/env python3
"""Verify the picture clock, complete decode, chapters and exact audio packets."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import numpy as np
import subprocess
import sys


def probe(path):
    return json.loads(subprocess.check_output(["ffprobe", "-v", "error", "-show_streams",
        "-show_format", "-show_chapters", "-of", "json", str(path)]))


def audio_packets(path):
    command = ["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_packets",
               "-show_entries", "packet=pts,dts,duration,data_hash", "-show_data_hash", "sha256",
               "-of", "compact=p=0:nk=1", str(path)]
    with subprocess.Popen(command, stdout=subprocess.PIPE) as process:
        digest = hashlib.file_digest(process.stdout, "sha256").hexdigest()
        assert process.wait() == 0, "Audio packet probe failed"
    return digest


def picture_clock(path, expected):
    command = ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_packets",
               "-show_entries", "packet=pts,dts,duration", "-of", "compact=p=0:nk=1", str(path)]
    count = 0
    with subprocess.Popen(command, stdout=subprocess.PIPE, text=True) as process:
        for line in process.stdout:
            pts, dts, duration = map(int, line.split("|"))
            assert pts == dts == count*1000 and duration == 1000, (count, pts, dts, duration)
            count += 1
        assert process.wait() == 0, "Picture packet probe failed"
    assert count == expected
    return count


def complete_decode(path):
    subprocess.run(["ffmpeg", "-v", "error", "-xerror", "-nostdin", "-threads", "5",
                    "-i", str(path), "-map", "0:v:0", "-map", "0:a:0", "-f", "null", "-"], check=True)
    return True


def file_sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def read_picture(path, start, count):
    seconds, offset = divmod(start, 30)
    args = ["ffmpeg", "-v", "error", "-nostdin", "-threads", "2", "-ss", str(seconds), "-i", str(path),
            "-map", "0:v:0", "-vf", f"trim=start_frame={offset},scale=144:80:flags=area,format=gray",
            "-fps_mode", "passthrough", "-frames:v", str(count), "-f", "rawvideo", "-"]
    data = subprocess.check_output(args)
    return np.frombuffer(data, dtype=np.uint8).reshape(count, 11520).astype(np.int16)


def verify_replacements(source, final, manifest):
    records = []
    for patch in manifest["patches"]:
        left, right = patch["startFrame"], patch["endFrame"]
        from_source = []
        for start in (left-4, right):
            delta = np.abs(read_picture(source, start, 4)-read_picture(final, start, 4)).mean(axis=1)
            from_source.extend(float(v) for v in delta)
        assert max(from_source) < 2.2, f"Picture outside repair changed at frame {left}: {from_source}"
        middle = (right-left)//2
        placed = read_picture(final, left+middle, 1)
        made = read_picture(Path(patch["file"]), middle, 1)
        mae = float(np.abs(placed-made).mean())
        assert mae < 2.0, f"Replacement mismatch at frame {left}: {mae}"
        result = {"frame": left, "boundaryMeanLumaMaxError": round(max(from_source), 3),
                  "replacementMeanLumaError": round(mae, 3)}
        if patch["method"].startswith("comfy-rife"):
            trio = read_picture(final, left-1, 3)
            steps = np.abs(np.diff(trio, axis=0)).mean(axis=1)
            assert min(steps) > 0.5, f"Repair held in motion at frame {left}: {steps}"
            result["deliveredMotionLumaSteps"] = list(map(float, steps.round(3)))
        records.append(result)
    return records


source, candidate, work = map(Path, sys.argv[1:])
original, finished = probe(source), probe(candidate)
first = next(s for s in original["streams"] if s["codec_type"] == "video")
picture = next(s for s in finished["streams"] if s["codec_type"] == "video")
expect_frames = int(first["nb_frames"])
assert (picture["width"], picture["height"], picture["time_base"], picture["r_frame_rate"],
        int(picture["nb_frames"]), picture["start_pts"], picture["duration_ts"]) == (
        1920, 1080, "1/30000", "30/1", expect_frames, 0, expect_frames*1000)
chapter_fields = ("start_time", "end_time", "tags")
chapter_shape = lambda info: [[chapter[field] for field in chapter_fields] for chapter in info["chapters"]]
assert chapter_shape(original) == chapter_shape(finished), "Chapter clock or titles changed"
plan = json.loads((work / "window-plan.json").read_text())
manifest = json.loads((work / "repairs.json").read_text())
replacement_checks = verify_replacements(source, candidate, manifest)
print(f"Verified both unchanged edges and the picture at all {len(replacement_checks)} replacements.", flush=True)
with ThreadPoolExecutor(max_workers=4) as pool:
    audio_check = pool.submit(audio_packets, source)
    output_audio = pool.submit(audio_packets, candidate)
    frame_check = pool.submit(picture_clock, candidate, expect_frames)
    decode_check = pool.submit(complete_decode, candidate)
    assert audio_check.result() == output_audio.result(), "Audio packets or timestamps differ"
    print("Audio payloads, timestamps and durations match.", flush=True)
    assert frame_check.result() == expect_frames
    print(f"All {expect_frames} video packet positions match the programme clock.", flush=True)
    assert decode_check.result()
    print("Full picture and soundtrack decoded without errors.", flush=True)
receipt = {"movie": str(candidate), "sha256": file_sha(candidate),
           "parentSha256": plan["sourceSha256"], "sourceProject": plan["project"],
           "frames": expect_frames, "fps": 30, "w": 1920, "h": 1080, "workingRaster": [3840, 2160],
           "durationSeconds": float(finished["format"]["duration"]),
           "chaptersVerified": len(finished["chapters"]), "fullDecode": "passed",
           "audioPacketTimelineAndPayload": audio_check.result(), "windows": len(plan["windows"]),
           "replacementChecks": replacement_checks,
           "repairs": [{k: patch[k] for k in ("startFrame", "endFrame", "method", "providerJobId")}
                       for patch in manifest["patches"]]}
receipt_path = candidate.with_suffix(".json")
with receipt_path.open("x") as out:
    json.dump(receipt, out, indent=2)
    out.write("\n")
print(receipt_path, flush=True)
