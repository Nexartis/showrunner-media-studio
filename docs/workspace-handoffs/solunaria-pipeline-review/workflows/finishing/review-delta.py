"""Compare Solunaria review renders and schedule bounded picture checks."""

import argparse
from bisect import bisect_right
from concurrent.futures import ThreadPoolExecutor
from fractions import Fraction
import hashlib
import json
import math
from pathlib import Path
import subprocess
from tempfile import NamedTemporaryFile
import time


SCHEMA = "solunaria-iteration-review/v1"
ENTRIES = (
    "stream=index,codec_type,codec_name,extradata_hash,width,height,pix_fmt,has_b_frames,"
    "r_frame_rate,avg_frame_rate,time_base,start_pts,duration_ts,color_space,color_range,"
    "color_transfer,color_primaries,field_order,sample_aspect_ratio,sample_rate,channels,"
    "channel_layout:stream_side_data:stream_disposition:"
    "packet=stream_index,pts,dts,duration,flags,data_hash:packet_side_data:chapter:format=duration"
)


def stamp(path):
    stat = path.stat()
    return stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns


def digest(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def inspect(path, cache, version):
    started = time.monotonic()
    before = stamp(path)
    sha = digest(path)
    key = hashlib.sha256(f"{SCHEMA}:{version}:{ENTRIES}:{sha}".encode()).hexdigest()
    target = cache / f"{key}.json"
    hit = target.is_file()
    if hit:
        saved = json.loads(target.read_text())
        if saved["key"] != key or saved["sourceSha256"] != sha:
            raise ValueError(f"Probe cache binding mismatch: {target}")
        data = saved["probe"]
    else:
        data = json.loads(subprocess.check_output([
            "ffprobe", "-v", "error", "-show_streams", "-show_format", "-show_chapters",
            "-show_packets", "-show_data_hash", "sha256", "-show_entries", ENTRIES,
            "-of", "json", str(path)
        ], timeout=300))
    if stamp(path) != before:
        raise ValueError(f"Media changed during inspection: {path}")
    if not hit:
        with NamedTemporaryFile(mode="w", dir=cache, suffix=".pending", delete=False) as pending:
            json.dump({"key": key, "sourceSha256": sha, "probe": data}, pending, separators=(",", ":"))
        Path(pending.name).replace(target)
    return data, {"path": str(path), "sha256": sha, "bytes": before[2], "cacheHit": hit,
                  "inspectionSeconds": round(time.monotonic() - started, 3)}


def lane(probe, kind):
    streams = [row for row in probe["streams"] if row["codec_type"] == kind]
    if len(streams) != 1:
        raise ValueError(f"Expected one {kind} stream, found {len(streams)}")
    stream = {**streams[0]}
    index = stream.pop("index")
    packets = [{key: value for key, value in row.items() if key != "stream_index"}
               for row in probe["packets"] if row["stream_index"] == index]
    if not packets or any("data_hash" not in row for row in packets):
        raise ValueError(f"Incomplete {kind} packet inventory")
    return stream, packets


def tick_map(stream, packets):
    if stream["codec_name"] != "h264" or stream.get("has_b_frames") != 0:
        return None
    rate = Fraction(stream["r_frame_rate"])
    if rate <= 0:
        return None
    tick = 1 / (rate * Fraction(stream["time_base"]))
    if tick.denominator != 1 or any(
        row.get("pts") != i * tick or row.get("dts") != i * tick or row.get("duration") != tick
        for i, row in enumerate(packets)
    ):
        return None
    return rate, tick


def merge(ranges, gap=0):
    merged = []
    for start, end in sorted(ranges):
        if merged and start <= merged[-1][1] + gap:
            merged[-1][1] = max(merged[-1][1], end)
        else:
            merged.append([start, end])
    return merged


def picture_delta(old, new, handles, maximum):
    if old == new:
        return {"mode": "reuse-packet-identical-picture-evidence", "dirtyPackets": 0, "windows": []}
    old_stream, old_packets = old
    stream, packets = new
    grid = tick_map(stream, packets)
    if (old_stream != stream or grid is None or tick_map(old_stream, old_packets) != grid
            or len(old_packets) != len(packets)):
        return {"mode": "full-picture-review", "reason": "Stream configuration or frame clock changed, or picture format is outside the supported grid."}
    rate, _ = grid
    boundaries = [index for index, (a, b) in enumerate(zip(old_packets, packets))
                  if a.get("flags", "").startswith("K") and b.get("flags", "").startswith("K")]
    if not boundaries or boundaries[0] != 0:
        return {"mode": "full-picture-review", "reason": "No shared starting keyframe."}
    boundaries.append(len(packets))
    dirty = [index for index, (a, b) in enumerate(zip(old_packets, packets)) if a != b]
    islands = set()
    for index in dirty:
        edge = bisect_right(boundaries, index) - 1
        islands.add((boundaries[edge], boundaries[edge + 1]))
    context = math.ceil(handles * rate)
    intervals = merge((max(0, start - context), min(len(packets), end + context))
                      for start, end in islands)
    chunk = math.floor(maximum * rate)
    if chunk <= 2 * context:
        raise ValueError("Maximum proof window is too short for the requested handles")
    windows = []
    for start, end in intervals:
        for left in range(start, end, chunk - context):
            right = min(end, left + chunk)
            windows.append({"frames": [left, right], "seconds": [float(left / rate), float(right / rate)]})
            if right == end:
                break
    return {"mode": "bounded-picture-review", "dirtyPackets": len(dirty),
            "programmeFrames": len(packets), "fps": str(rate),
            "sharedKeyframeIntervals": merge(islands), "windows": windows,
            "coveredFramesWithHandles": sum(end - start for start, end in intervals)}


def chapter_signature(probe):
    return [(Fraction(row["time_base"]) * row["start"], Fraction(row["time_base"]) * row["end"],
             row.get("tags", {})) for row in probe.get("chapters", [])]


def other_streams(probe):
    streams = [row for row in probe["streams"] if row["codec_type"] not in {"video", "audio"}]
    indexes = {row["index"] for row in streams}
    return streams, [packet for packet in probe["packets"] if packet["stream_index"] in indexes]


def release_gate(receipt, media, candidate):
    if receipt is None:
        return {"mode": "strict-decode-required"}
    saved = json.loads(receipt.read_text())
    stream, frames = lane(media, "video")
    if (saved.get("schema") != "aimvs-dj-mix-assembly-verification/v1"
            or saved.get("outputSha256") != candidate["sha256"] or saved.get("strictDecode") is not True
            or saved.get("frameCount") != len(frames)
            or saved.get("fps") != Fraction(stream["r_frame_rate"])):
        raise ValueError("Native strict-decode receipt does not bind this candidate and frame clock")
    return {"mode": "reuse-native-strict-decode", "receipt": str(receipt.resolve()),
            "receiptSha256": digest(receipt)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline", type=Path)
    parser.add_argument("candidate", type=Path)
    parser.add_argument("--receipt", type=Path)
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument("--handles", type=float, default=2)
    parser.add_argument("--max-window", type=int, default=120)
    parser.add_argument("--workers", type=int, default=2, choices=(1, 2))
    args = parser.parse_args()
    if not math.isfinite(args.handles) or args.handles < 0 or not 1 <= args.max_window <= 120:
        parser.error("Handles must be nonnegative and windows must be between 1 and 120 seconds")
    started = time.monotonic()
    args.cache.mkdir(parents=True, exist_ok=True)
    version = subprocess.check_output(["ffprobe", "-version"], text=True).splitlines()[0]
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        (old, baseline), (new, candidate) = pool.map(
            lambda path: inspect(path.resolve(strict=True), args.cache, version),
            (args.baseline, args.candidate)
        )
    picture = picture_delta(lane(old, "video"), lane(new, "video"), args.handles, args.max_window)
    audio_equal = lane(old, "audio") == lane(new, "audio")
    decode = release_gate(args.receipt, new, candidate)
    with args.report.open("x") as target:
        json.dump({
            "schema": SCHEMA, "baseline": baseline, "candidate": candidate, "probeVersion": version,
            "elapsedSeconds": round(time.monotonic() - started, 3),
            "picture": picture,
            "sound": {"mode": "reuse-packet-identical-sound-evidence" if audio_equal else "audio-review",
                      "note": "A full AAC re-encode needs separate PCM edit evidence to narrow listening windows."},
            "chaptersIdentical": chapter_signature(old) == chapter_signature(new),
            "otherStreamsIdentical": other_streams(old) == other_streams(new),
            "releaseDecode": decode,
            "editorialReview": "Review changed windows with picture, audio and overlays together. Packet comparison is evidence for review scope, not creative approval."
        }, target, ensure_ascii=False, indent=2)
        target.write("\n")
    print(f"{picture['mode']}; {len(picture.get('windows', []))} picture windows; "
          f"audio packets {'identical' if audio_equal else 'changed'}; {time.monotonic() - started:.2f}s")


if __name__ == "__main__":
    main()
