#!/usr/bin/env python3
"""Create an auditable forward-only tail-to-head crossfade loop derivative.

Usage: python3 polish-loop.py source.webm loops/C01-loop.mp4 --fade-seconds 0.625
Only local derivative files are written. Nothing is imported or submitted.
"""
import argparse
import hashlib
import json
import math
import subprocess
from datetime import datetime, timezone
from fractions import Fraction
from pathlib import Path


def run(args):
    return subprocess.run(args, check=True, capture_output=True).stdout


def sha(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def probe(path):
    result = json.loads(run(['ffprobe', '-v', 'error', '-count_frames',
        '-show_streams', '-show_format', '-of', 'json', str(path)]))
    videos = [s for s in result['streams'] if s['codec_type'] == 'video']
    if len(videos) != 1:
        raise ValueError('Exactly one video stream is required.')
    return result, videos[0]


def boundary_metrics(path, frames):
    # Small grayscale decode: descriptive seam evidence, not an aesthetic verdict.
    pixels = run(['ffmpeg', '-v', 'error', '-i', str(path), '-map', '0:v:0',
        '-vf', 'scale=96:54:flags=area,format=gray', '-f', 'rawvideo', '-'])
    size = 96 * 54
    if len(pixels) != frames * size:
        raise ValueError('Decoded frame count differs from ffprobe.')
    def delta(a, b):
        return sum(abs(x - y) for x, y in zip(a, b)) / size / 255
    chunks = [pixels[i:i + size] for i in range(0, len(pixels), size)]
    adjacent = sorted(delta(a, b) for a, b in zip(chunks, chunks[1:]))
    return {'normalizedLumaMAE': delta(chunks[-1], chunks[0]),
        'adjacentMedian': adjacent[len(adjacent) // 2],
        'adjacentP95': adjacent[min(len(adjacent) - 1, math.floor(len(adjacent) * .95))],
        'method': '96x54 grayscale mean absolute difference; descriptive only'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--fade-seconds', type=float, default=.625)
    parser.add_argument('--source-job', type=Path, help='Optional local source job evidence; hash/reference only.')
    args = parser.parse_args()
    source, output = args.source.resolve(strict=True), args.output.resolve()
    manifest = output.with_suffix(output.suffix + '.provenance.json')
    if source == output or output.exists() or manifest.exists():
        parser.error('Use a new derivative path; source/existing outputs are never overwritten.')
    if not math.isfinite(args.fade_seconds) or not .5 <= args.fade_seconds <= .75:
        parser.error('Fade must be between 0.5 and 0.75 seconds.')
    before = sha(source)
    source_info, stream = probe(source)
    fps = Fraction(stream['avg_frame_rate'])
    if fps <= 0 or fps != Fraction(stream['r_frame_rate']):
        parser.error('A constant frame rate source is required.')
    frames = int(stream['nb_read_frames'])
    fade_frames = math.floor(args.fade_seconds * float(fps) + .5)
    if fade_frames < 1 or frames <= 2 * fade_frames:
        parser.error('Source is too short for this fade.')
    duration = fade_frames / float(fps)
    # The F samples span F-1 intervals. Reach full head weight on the LAST
    # encoded frame, so the next loop frame is its natural source successor.
    transition_duration = (fade_frames - 1) / float(fps)
    offset = (frames - 2 * fade_frames) / float(fps)
    result_frames = frames - fade_frames
    # Start at source frame F; end with the head sequence approaching frame F.
    # The tail/head overlap consumes F frames, so the loop is N-F frames long.
    graph = (f'[0:v:0]split=2[a][b];'
        f'[a]trim=start_frame={fade_frames}:end_frame={frames},setpts=PTS-STARTPTS,'
        f'fps={fps},format=yuv420p[body];'
        f'[b]trim=start_frame=0:end_frame={fade_frames},setpts=PTS-STARTPTS,'
        f'fps={fps},format=yuv420p[head];'
        f'[body][head]xfade=transition=fade:duration={transition_duration:.12f}:offset={offset:.12f}[v]')
    output.parent.mkdir(parents=True, exist_ok=True)
    command = ['ffmpeg', '-nostdin', '-v', 'error', '-n', '-i', str(source),
        '-filter_complex', graph, '-map', '[v]', '-an', '-frames:v', str(result_frames),
        '-r', str(fps), '-fps_mode', 'cfr', '-c:v', 'libx264', '-preset', 'medium',
        '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', str(output)]
    run(command)
    result_info, result_stream = probe(output)
    if (int(result_stream['nb_read_frames']) != result_frames or
            Fraction(result_stream['avg_frame_rate']) != fps or
            result_stream['width'] != stream['width'] or result_stream['height'] != stream['height'] or
            any(s['codec_type'] == 'audio' for s in result_info['streams'])):
        raise ValueError('Derivative failed frame count/FPS/raster/silent-output verification.')
    if sha(source) != before:
        raise ValueError('Source changed during processing.')
    evidence = {'schema': 'solunaria-forward-loop-derivative/v1',
        'createdAt': datetime.now(timezone.utc).isoformat(),
        'source': {'path': str(source), 'sha256': before, 'frames': frames,
            'fps': str(fps), 'durationSeconds': frames / float(fps)},
        'derivative': {'path': str(output), 'sha256': sha(output), 'frames': result_frames,
            'fps': str(fps), 'durationSeconds': result_frames / float(fps),
            'width': stream['width'], 'height': stream['height'], 'audio': False},
        'transform': {'kind': 'forward_tail_to_head_crossfade', 'fadeFrames': fade_frames,
            'fadeSeconds': duration, 'blendCurveSeconds': transition_duration,
            'sourceStartFrame': fade_frames,
            'durationFormula': '(sourceFrames - fadeFrames) / fps',
            'sourceUnchanged': True, 'command': command,
            'ffmpegVersion': run(['ffmpeg', '-version']).decode().splitlines()[0]},
        'boundary': {'source': boundary_metrics(source, frames),
            'derivative': boundary_metrics(output, result_frames)},
        'review': 'Review the repeated derivative visually: dissolves can ghost moving people or dissimilar compositions.'}
    if args.source_job:
        job = args.source_job.resolve(strict=True)
        evidence['sourceJobEvidence'] = {'path': str(job), 'sha256': sha(job)}
    manifest.write_text(json.dumps(evidence, indent=2) + '\n')
    print(json.dumps({'output': str(output), 'manifest': str(manifest),
        'frames': result_frames, 'durationSeconds': result_frames / float(fps),
        'fadeFrames': fade_frames, 'boundary': evidence['boundary']}, indent=2))


if __name__ == '__main__':
    main()
