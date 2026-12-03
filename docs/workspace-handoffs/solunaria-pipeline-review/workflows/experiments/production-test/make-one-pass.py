#!/usr/bin/env python3
"""Artifact-only forward frame-hold slowdown for an existing generated clip."""
import argparse
import hashlib
import importlib.util
import json
import math
import subprocess
from datetime import datetime, timezone
from fractions import Fraction
from pathlib import Path

ROOT = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('loop_qa', ROOT / 'polish-loop.py')
qa = importlib.util.module_from_spec(spec)
spec.loader.exec_module(qa)
p = argparse.ArgumentParser()
p.add_argument('source', type=Path)
p.add_argument('output', type=Path)
p.add_argument('--speed', required=True, type=float)
a = p.parse_args()
if a.speed not in [.5, .45, .4]:
    p.error('Only the approved 0.5x, 0.45x and 0.4x production alternatives are supported.')
source, output = a.source.resolve(strict=True), a.output.resolve()
evidence = output.with_suffix('.mp4.provenance.json')
if output.exists() or evidence.exists() or output == source:
    p.error('Refusing to overwrite an existing source/output/evidence file.')
source_sha = qa.sha(source)
_, stream = qa.probe(source)
fps = Fraction(stream['avg_frame_rate'])
source_frames = int(stream['nb_read_frames'])
if fps != 24 or source_frames != 233:
    p.error('Expected the admitted 233-frame,24fps full source.')
frames = math.ceil(source_frames / a.speed)
output.parent.mkdir(parents=True, exist_ok=True)
filters = f'setpts=(PTS-STARTPTS)/{a.speed},fps=24,tpad=stop_mode=clone:stop_duration=0.1,trim=end_frame={frames}'
command = ['ffmpeg', '-nostdin', '-v', 'error', '-n', '-i', str(source), '-map', '0:v:0',
    '-vf', filters, '-an', '-frames:v', str(frames), '-fps_mode', 'cfr', '-c:v', 'libx264',
    '-crf', '18', '-preset', 'medium', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', str(output)]
qa.run(command)
info, result = qa.probe(output)
if int(result['nb_read_frames']) != frames or Fraction(result['avg_frame_rate']) != fps or any(s['codec_type'] == 'audio' for s in info['streams']):
    raise ValueError('One-pass derivative count/rate/audio validation failed.')
if qa.sha(source) != source_sha:
    raise ValueError('Original source changed.')
qa.run(['ffmpeg', '-nostdin', '-v', 'error', '-i', str(output), '-map', '0:v:0', '-f', 'null', '-'])
data = {'schema': 'solunaria-forward-one-pass/v1', 'createdAt': datetime.now(timezone.utc).isoformat(),
    'source': {'path': str(source), 'sha256': source_sha, 'frames': source_frames,
        'fps': 24, 'durationSeconds': source_frames / 24},
    'derivative': {'path': str(output), 'sha256': qa.sha(output), 'frames': frames, 'fps': 24,
        'durationSeconds': frames / 24, 'width': result['width'], 'height': result['height'], 'audio': False},
    'transform': {'kind': 'forward_frame_hold_slowdown', 'speed': a.speed, 'setptsFactor': 1 / a.speed,
        'interpolation': False, 'reverse': False, 'sourceUnchanged': True,
        'nominalDurationSeconds': source_frames / 24 / a.speed,
        'durationRounding': 'ceil(sourceFrames / speed) / fps; at most one output frame',
        'command': command, 'ffmpegVersion': qa.run(['ffmpeg', '-version']).decode().splitlines()[0]},
    'role': 'one-pass', 'loop': False, 'sourceOffsetSeconds': 0, 'fullDecode': 'passed'}
evidence.write_text(json.dumps(data, indent=2) + '\n')
print(json.dumps({'path': str(output), 'sha256': data['derivative']['sha256'],
    'frames': frames, 'durationSeconds': frames / 24, 'provenance': str(evidence)}))
