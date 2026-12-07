#!/usr/bin/env python3
"""Render a frame-addressed programme with resumable shards and exact soundtrack custody."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import subprocess
import threading
import time

FPS = 30
DELIVERY = (1920, 1080)
WORKING = (3840, 2160)
SHARD_FRAMES = 120 * FPS
SHA = "423792e9fd3781506bfd5491e39a3f882a115487b8ffc77bba8da53002512b7c"
PRINT = threading.Lock()


def call(*argv):
    return subprocess.check_output(argv, text=True)


def payload_sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def probe(path):
    return json.loads(call("ffprobe", "-v", "error", "-show_streams", "-show_chapters",
                           "-show_format", "-of", "json", str(path)))


def report(message):
    with PRINT:
        print(message, flush=True)


def input_args(source, start):
    return ["-hwaccel", "videotoolbox", "-hwaccel_output_format", "videotoolbox_vld",
            "-ss", str(start // FPS), "-i", str(source)]


def encode_span(source, target, start, count, video, speed):
    tmp = target.with_suffix(".part.mp4")
    log = target.with_suffix(".log")
    clock_trim = f"trim=start_frame={start % FPS},setpts=PTS-STARTPTS," if start % FPS else ""
    command = ["ffmpeg", "-v", "error", "-nostdin", "-y", "-filter_threads", "2",
               *input_args(source, start), "-map", "0:v:0", "-vf",
               clock_trim + "scale_vt=w=3840:h=2160,scale_vt=w=1920:h=1080"]
    command += ["-an", "-sn", "-dn", "-map_metadata", "-1", "-map_chapters", "-1",
                "-frames:v", str(count), "-r", str(FPS), "-fps_mode", "cfr",
                "-c:v", "h264_videotoolbox", "-profile:v", "high", "-level:v", "4.2",
                "-prio_speed", str(speed), "-b:v", "22M", "-maxrate", "36M",
                "-bufsize", "44M", "-g", "60", "-bf", "0", "-video_track_timescale", "30000"]
    for key, flag in (("color_space", "-colorspace"), ("color_transfer", "-color_trc"),
                      ("color_primaries", "-color_primaries"), ("color_range", "-color_range")):
        if video.get(key) not in (None, "unknown", "unspecified"):
            command += [flag, video[key]]
    with log.open("w") as output:
        subprocess.run([*command, str(tmp)], stdout=output, stderr=output, check=True)
    result = probe(tmp)["streams"][0]
    if (int(result["nb_frames"]), result["width"], result["height"], result["r_frame_rate"]) != (
            count, *DELIVERY, f"{FPS}/1"):
        raise RuntimeError(f"Wrong shard shape {start}+{count}: {result}")
    tmp.rename(target)
    return target


def encode(source, target, start, stop, repairs, video, speed):
    if not repairs:
        return encode_span(source, target, start, stop-start, video, speed)
    # The base shard has already passed the complete UHD-to-HD picture path.
    # Feed full, uninterrupted spans to one encoder so at no point are adjacent
    # shot frames recovered by seeking across interior native decoder boundaries.
    base = target.parent / f"{start:06d}-{stop:06d}-{shard_digest([])}.mp4"
    assert base.exists()
    tmp = target.with_suffix(".part.mp4")
    log = target.with_suffix(".log")
    cmd = ["ffmpeg", "-v", "error", "-nostdin", "-y", "-filter_complex_threads", "2",
           "-threads", "4", "-i", str(base)]
    filters = ["[0:v]settb=1/30000,setpts=N*1000[base0]"]
    for index, patch in enumerate(repairs, 1):
        cmd += ["-threads", "2", "-i", patch["file"]]
        left = patch["startFrame"] - start
        right = patch["endFrame"] - start
        filters.append(f"[{index}:v]zscale=w=1920:h=1080:filter=spline36,setsar=1,format=yuv420p,"
                       f"settb=1/30000,setpts=(N+{left})*1000[patch{index}]")
        filters.append(f"[base{index-1}][patch{index}]overlay=0:0:eof_action=pass:repeatlast=0:"
                       f"enable='between(n,{left},{right-1})'[base{index}]")
    cmd += ["-filter_complex", ";".join(filters), "-map", f"[base{len(repairs)}]", "-an",
            "-frames:v", str(stop-start), "-r", "30", "-fps_mode", "cfr",
            "-c:v", "h264_videotoolbox", "-profile:v", "high", "-level:v", "4.2",
            "-prio_speed", "0", "-b:v", "24M", "-maxrate", "39M", "-bufsize", "48M",
            "-g", "60", "-bf", "0", "-video_track_timescale", "30000"]
    for key, flag in (("color_space", "-colorspace"), ("color_transfer", "-color_trc"),
                      ("color_primaries", "-color_primaries"), ("color_range", "-color_range")):
        if video.get(key) not in (None, "unknown", "unspecified"):
            cmd += [flag, video[key]]
    with log.open("w") as output:
        subprocess.run([*cmd, str(tmp)], stdout=output, stderr=output, check=True)
    picture = probe(tmp)["streams"][0]
    assert (int(picture["nb_frames"]), picture["duration_ts"]) == (stop-start, (stop-start)*1000)
    tmp.rename(target)
    return target


def shard_digest(repairs):
    scope = {"encoder": "single-span-overlay-v2", "repairs": repairs} if repairs else repairs
    return hashlib.sha256(json.dumps(scope, sort_keys=True).encode()).hexdigest()[:12]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("work", type=Path)
    parser.add_argument("--repairs", type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--only-repairs", action="store_true")
    parser.add_argument("--workers", type=int, default=2)
    parsed = parser.parse_args()
    source = parsed.source.resolve()
    work = parsed.work.resolve()
    work.mkdir(parents=True, exist_ok=True)
    assert payload_sha(source) == SHA, "Wrong source payload"
    info = probe(source)
    video = next(s for s in info["streams"] if s["codec_type"] == "video")
    assert video["r_frame_rate"] == f"{FPS}/1"
    frames = int(video["nb_frames"])
    patches = json.loads(parsed.repairs.read_text())["patches"] if parsed.repairs else []
    patches.sort(key=lambda patch: patch["startFrame"])
    previous_end = 0
    for patch in patches:
        a, b = patch["startFrame"], patch["endFrame"]
        assert previous_end <= a < b <= frames
        assert a // SHARD_FRAMES == (b - 1) // SHARD_FRAMES, f"Patch crosses shard {a}–{b}"
        assert payload_sha(Path(patch["file"])) == patch["sha256"], f"Patch changed {a}–{b}"
        witness = probe(Path(patch["file"]))["streams"][0]
        assert (witness["width"], witness["height"], int(witness["nb_frames"]),
                witness["r_frame_rate"]) == (*WORKING, b - a, f"{FPS}/1")
        previous_end = b

    def process(start):
        stop = min(frames, start + SHARD_FRAMES)
        selected = [p for p in patches if start <= p["startFrame"] < stop]
        file = work / f"{start:06d}-{stop:06d}-{shard_digest(selected)}.mp4"
        if file.exists():
            assert int(probe(file)["streams"][0]["nb_frames"]) == stop - start
            return file
        result = encode(source, file, start, stop, selected, video, 0)
        report(f"Rendered {start:6d}–{stop:6d}" + (f" ({len(selected)} repairs)" if selected else ""))
        return result

    begin = time.monotonic()
    with ThreadPoolExecutor(max_workers=parsed.workers) as pool:
        starts = range(0, frames, SHARD_FRAMES)
        if parsed.only_repairs:
            if not patches or parsed.output:
                parser.error("--only-repairs needs a repair manifest and does not join an export")
            starts = sorted({patch["startFrame"] // SHARD_FRAMES * SHARD_FRAMES for patch in patches})
        shards = list(pool.map(process, starts))
    report(f"Verified {len(shards)} shards in {time.monotonic()-begin:.0f} seconds")
    if parsed.output is None:
        return
    output = parsed.output.resolve()
    if output.exists():
        raise FileExistsError(output)
    playlist = work / "master.ffconcat"
    playlist.write_text("ffconcat version 1.0\n" + "".join(f"file '{p.name}'\n" for p in shards))
    pending = output.with_suffix(".pending.mp4")
    subprocess.run(["ffmpeg", "-v", "error", "-nostdin", "-y", "-f", "concat", "-safe", "1",
                    "-i", str(playlist), "-i", str(source), "-map", "0:v:0", "-map", "1:a",
                    "-map_metadata", "1", "-map_chapters", "1", "-c", "copy",
                    "-bsf:v", "setts=pts=N/(30*TB):dts=N/(30*TB):duration=1/(30*TB)",
                    "-video_track_timescale", "30000", "-movflags", "+faststart", str(pending)], check=True)
    candidate = probe(pending)
    source_audio = next(s for s in info["streams"] if s["codec_type"] == "audio")
    candidate_audio = next(s for s in candidate["streams"] if s["codec_type"] == "audio")
    assert next(s for s in candidate["streams"] if s["codec_type"] == "video")["nb_frames"] == str(frames)
    assert len(candidate["chapters"]) == len(info["chapters"])
    for key in ("start_pts", "duration_ts", "time_base", "nb_frames", "sample_rate"):
        assert source_audio.get(key) == candidate_audio.get(key), f"Soundtrack timeline mismatch: {key}"
    pending.rename(output)
    report(f"Joined {frames} frames: {output}")


if __name__ == "__main__":
    main()
