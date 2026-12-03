#!/usr/bin/env python3
"""Read-only 120-second proof decode and locked-master audio comparison."""
import array
import hashlib
import json
import math
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from fractions import Fraction
from pathlib import Path

ROOT = Path(__file__).resolve().parent
QA = ROOT / 'qa'
QA.mkdir(exist_ok=True)
result = json.loads((ROOT / 'proof-render-result.json').read_text())
target = Path(result['artifact']['outputPath']).resolve(strict=True)
plan = json.loads(Path(result['artifact']['planPath']).read_text())
source = Path(plan['audio']['sources'][0]['filePath']).resolve(strict=True)


def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda: f.read(4 * 1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def probe(path):
    return json.loads(subprocess.check_output(['ffprobe', '-v', 'error', '-show_streams',
        '-show_format', '-of', 'json', str(path)]))


def audio(path, start):
    raw = subprocess.check_output(['ffmpeg', '-nostdin', '-v', 'error', '-ss', str(start),
        '-i', str(path), '-t', '8', '-map', '0:a:0', '-ac', '1', '-ar', '8000',
        '-f', 'f32le', '-'])
    samples = array.array('f')
    samples.frombytes(raw)
    return samples


def compare(start):
    x, y = audio(source, start), audio(target, start)
    source_count, output_count = len(x), len(y)
    n = min(len(x), len(y))
    if n < 63600:
        raise ValueError(f'Incomplete eight-second audio window at {start}')
    x, y = x[:n], y[:n]
    mx, my = sum(x) / n, sum(y) / n
    xx, yy = sum((v - mx) ** 2 for v in x), sum((v - my) ** 2 for v in y)
    xy = sum((a - mx) * (b - my) for a, b in zip(x, y))
    correlation = xy / math.sqrt(xx * yy) if xx * yy else None
    gain = xy / xx if xx else None
    gain_db = 20 * math.log10(abs(gain)) if gain else None
    best = (None, -2)
    for lag in range(-800, 801, 40):
        lo, hi = max(0, -lag), min(n, n - lag, 16000)
        pairs = range(lo, hi, 4)
        sxy = sum(x[i] * y[i + lag] for i in pairs)
        sx = sum(x[i] ** 2 for i in pairs)
        sy = sum(y[i + lag] ** 2 for i in pairs)
        c = sxy / math.sqrt(sx * sy) if sx * sy else -2
        if c > best[1]:
            best = (lag, c)
    return {'startSeconds': start, 'durationSeconds': n / 8000,
        'sourceSamples': source_count, 'outputSamples': output_count, 'comparedSamples': n,
        'zeroLagCorrelation': correlation, 'gainDb': gain_db,
        'coarseBestLagSeconds': best[0] / 8000 if best[0] is not None else None,
        'coarseBestCorrelation': best[1]}


def strict_decode():
    log = QA / 'proof-full-decode.log'
    command = ['ffmpeg', '-hide_banner', '-nostdin', '-v', 'error', '-xerror',
        '-err_detect', 'explode', '-i', str(target), '-map', '0:v:0', '-map', '0:a:0',
        '-f', 'null', '-']
    started = time.monotonic()
    with log.open('wb') as f:
        run = subprocess.run(command, stdout=subprocess.DEVNULL, stderr=f)
    return {'performed': True, 'exitCode': run.returncode, 'elapsedSeconds': time.monotonic() - started,
        'log': str(log), 'stderrBytes': log.stat().st_size, 'command': command}


with ThreadPoolExecutor(max_workers=2) as pool:
    decoding = pool.submit(strict_decode)
    windows = [compare(t) for t in [0, 30, 80, 110]]
    decode = decoding.result()
tp, sp = probe(target), probe(source)
video = [s for s in tp['streams'] if s['codec_type'] == 'video']
audio_streams = [s for s in tp['streams'] if s['codec_type'] == 'audio']
target_hash, source_hash = digest(target), digest(source)
duration = float(tp['format']['duration'])
checks = {'artifactSha256Matches': target_hash == result['artifact']['sha256'],
    'lockedMasterSha256Matches': source_hash == plan['audio']['sources'][0]['sha256'],
    'savedRevision14': plan['sourceRevision']['revision'] == 14,
    'expected120SecondProof': abs(duration - 120) <= 1 / 30 + .01,
    'single1080p30Video': len(video) == 1 and video[0]['width'] == 1920 and
        video[0]['height'] == 1080 and Fraction(video[0]['avg_frame_rate']) == 30,
    'singleStereo48kAudio': len(audio_streams) == 1 and audio_streams[0]['sample_rate'] == '48000'
        and audio_streams[0]['channels'] == 2,
    'normalizeDisabled': plan['audio']['normalize'] is False,
    'strictFullDecodePassed': decode['exitCode'] == 0,
    'sampledAudioCorrelationAbove099': all(w['zeroLagCorrelation'] is not None and
        w['zeroLagCorrelation'] > .99 for w in windows),
    'sampledGainWithin01dB': all(w['gainDb'] is not None and abs(w['gainDb']) < .1 for w in windows),
    'coarseBestLagZero': all(w['coarseBestLagSeconds'] == 0 for w in windows)}
report = {'checkedAt': datetime.now(timezone.utc).isoformat(), 'kind': '120-second-proof',
    'status': 'passed' if all(checks.values()) else 'failed', 'output': str(target),
    'sha256': target_hash, 'lockedMaster': str(source), 'lockedMasterSha256': source_hash,
    'sourceRevision': plan['sourceRevision'], 'expectedDurationSeconds': 120,
    'actualDurationSeconds': duration, 'durationDifferenceFromProofSeconds': duration - 120,
    'fullProjectDurationSeconds': plan['durationSeconds'],
    'fullProjectDifferenceIsIntentional': True, 'technicalChecks': checks,
    'fullDecode': decode, 'audioWindows': windows, 'outputProbe': tp, 'sourceProbe': sp,
    'limitations': ['Audio checks sample four eight-second windows at zero lag; no synchronization was corrected.',
        'Technical validation does not establish creative approval or full-length export validation.']}
path = QA / 'proof-technical.json'
path.write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps({'status': report['status'], 'technicalChecks': checks, 'audioWindows': windows,
    'fullDecode': decode, 'report': str(path)}, indent=2))
