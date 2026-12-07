#!/opt/homebrew/opt/python@3.15/bin/python3.15
"""Validate an existing render; never renders, seeks audio inputs, or edits projects.

/opt/homebrew/opt/python@3.15/bin/python3.15 validate-delivery.py --result ../full-render-result.json \
  --expected-duration 481.674739 --expected-revision 14 \
  --locked-master-sha256 SHA --report-prefix full
"""
import argparse
import hashlib
import json
import math
import re
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from fractions import Fraction
from pathlib import Path

import numpy as np

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--result', type=Path, required=True)
parser.add_argument('--expected-duration', type=float, required=True)
parser.add_argument('--expected-revision', type=int, required=True)
parser.add_argument('--locked-master-sha256', required=True)
parser.add_argument('--report-prefix', type=Path, default=Path('full'))
parser.add_argument('--window-starts', type=float, nargs='+', help='Override automatic eight-window coverage.')
args = parser.parse_args()
if not args.expected_duration > 8 or not re.fullmatch('[a-f0-9]{64}', args.locked_master_sha256):
    parser.error('A duration above eight seconds and exact locked master SHA256 are required.')
result = json.loads(args.result.resolve(strict=True).read_text())
target = Path(result['artifact']['outputPath']).resolve(strict=True)
plan_path = Path(result['artifact']['planPath']).resolve(strict=True)
plan = json.loads(plan_path.read_text())
sources = plan['audio']['sources']
if len(sources) != 1 or sources[0]['startOffsetSeconds'] != 0:
    raise ValueError('This validator requires one continuous locked recording from offset zero.')
source = Path(sources[0]['filePath']).resolve(strict=True)
prefix = args.report_prefix.resolve()
prefix.parent.mkdir(parents=True, exist_ok=True)


def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda: f.read(4 * 1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def probe(path):
    return json.loads(subprocess.check_output(['ffprobe', '-v', 'error', '-show_streams',
        '-show_format', '-of', 'json', str(path)]))


def continuous_pcm(path):
    command = ['ffmpeg', '-nostdin', '-v', 'error', '-i', str(path), '-map', '0:a:0',
        '-ac', '1', '-ar', '48000', '-f', 'f32le', '-']
    samples = np.frombuffer(subprocess.check_output(command), dtype='<f4')
    return samples, command


def correlation(a, b):
    a, b = a - a.mean(), b - b.mean()
    power = float(np.dot(a, a) * np.dot(b, b))
    return float(np.dot(a, b) / math.sqrt(power)) if power else None


def compare_windows():
    x, x_command = continuous_pcm(source)
    y, y_command = continuous_pcm(target)
    available = min(len(x), len(y), round(args.expected_duration * 48000))
    if available < 8 * 48000:
        raise ValueError('Render has insufficient audio samples.')
    end_start = (available - 8 * 48000) / 48000
    requested = args.window_starts or [0, 30, 80, 110,
        args.expected_duration * .35, args.expected_duration * .55,
        args.expected_duration * .75, end_start]
    starts = sorted(set(min(max(0, round(t * 48000)), available - 8 * 48000) for t in requested))
    rows = []
    for start in starts:
        a = x[start:start + 8 * 48000].astype(np.float64)
        b = y[start:start + 8 * 48000].astype(np.float64)
        n = len(a)
        rms_a, rms_b = float(np.sqrt(np.mean(a * a))), float(np.sqrt(np.mean(b * b)))
        zero_corr = correlation(a, b)
        gain = float(np.dot(a, b) / np.dot(a, a)) if np.dot(a, a) else None
        gain_db = 20 * math.log10(abs(gain)) if gain else None
        silent = rms_a < 1e-7 and rms_b < 1e-7
        best_lag, best_corr = None, None
        if not silent:
            fft_size = 1 << ((2 * n - 1).bit_length())
            cross = np.fft.irfft(np.fft.rfft(b, fft_size) *
                np.conj(np.fft.rfft(a, fft_size)), fft_size)
            lags = np.arange(-4800, 4801)
            best_lag = int(lags[np.argmax(cross[lags % fft_size])])
            aa = a[max(0, -best_lag):min(n, n - best_lag)]
            bb = b[max(0, best_lag):min(n, n + best_lag)]
            best_corr = correlation(aa, bb)
        rows.append({'startSeconds': start / 48000, 'durationSeconds': n / 48000,
            'startSample48k': start, 'comparedSamples48k': n,
            'sourceRms': rms_a, 'outputRms': rms_b,
            'status': 'silent_comparable' if silent else 'waveform_compared',
            'zeroLagCorrelation': zero_corr, 'zeroLagGainDb': gain_db,
            'maxAbsoluteSampleDifference': float(np.max(np.abs(a - b))),
            'bestLagSamples48k': best_lag,
            'bestLagSeconds': best_lag / 48000 if best_lag is not None else None,
            'bestLagCorrelation': best_corr})
    return {'method': 'Decode both complete audio streams continuously to48k mono float32, then slice identical sample indices. No input-ss, independent seeking, or alignment correction.',
        'commands': [x_command, y_command], 'sampleCounts': {'master': len(x), 'output': len(y)},
        'diagnosticLagRangeSamples': [-4800, 4800], 'windows': rows}


def strict_decode():
    log = prefix.with_name(prefix.name + '-decode.log')
    command = ['ffmpeg', '-hide_banner', '-nostdin', '-nostats', '-v', 'info', '-xerror',
        '-err_detect', 'explode', '-i', str(target), '-map', '0:v:0', '-map', '0:a:0',
        '-vf', 'blackdetect=d=0.25:pix_th=0.10,freezedetect=n=-50dB:d=2', '-f', 'null', '-']
    started = time.monotonic()
    with log.open('wb') as f:
        completed = subprocess.run(command, stdout=subprocess.DEVNULL, stderr=f)
    text = log.read_text(errors='replace')
    return {'performed': True, 'exitCode': completed.returncode,
        'elapsedSeconds': time.monotonic() - started, 'command': command, 'log': str(log),
        'blackEvents': re.findall(r'black_start:[^\n]+', text),
        'freezeEvents': re.findall(r'[^\n]*lavfi\.freezedetect[^\n]*', text),
        'interpretation': 'Black/freeze events are review findings, not automatic failures: intentional darkness, frame holds and near-locked scenes require visual interpretation.'}


with ThreadPoolExecutor(max_workers=2) as pool:
    decode_future = pool.submit(strict_decode)
    audio = compare_windows()
    decode = decode_future.result()
tp, sp = probe(target), probe(source)
v = [s for s in tp['streams'] if s['codec_type'] == 'video']
au = [s for s in tp['streams'] if s['codec_type'] == 'audio']
duration = float(tp['format']['duration'])
target_sha, source_sha = digest(target), digest(source)
windows = audio['windows']
checks = {'artifactSha256Matches': target_sha == result['artifact']['sha256'],
    'lockedMasterSha256Matches': source_sha == args.locked_master_sha256 == sources[0]['sha256'],
    'savedRevisionMatches': plan['sourceRevision']['revision'] == args.expected_revision,
    'durationWithinOne30fpsFrame': abs(duration - args.expected_duration) <= 1 / 30 + .01,
    'single1080p30Video': len(v) == 1 and v[0]['width'] == 1920 and v[0]['height'] == 1080
        and Fraction(v[0]['avg_frame_rate']) == 30,
    'singleStereo48kAudio': len(au) == 1 and au[0]['sample_rate'] == '48000' and au[0]['channels'] == 2,
    'normalizeDisabled': plan['audio']['normalize'] is False,
    'strictFullDecodePassed': decode['exitCode'] == 0,
    'allComparedWindowsEightSeconds': all(w['comparedSamples48k'] == 384000 for w in windows),
    'zeroLagCorrelationAbove099': all(w['status'] == 'silent_comparable' or
        (w['zeroLagCorrelation'] is not None and w['zeroLagCorrelation'] > .99) for w in windows),
    'zeroLagGainWithin01dB': all(w['status'] == 'silent_comparable' or
        (w['zeroLagGainDb'] is not None and abs(w['zeroLagGainDb']) < .1) for w in windows),
    'sampleResolutionBestLagZero': all(w['status'] == 'silent_comparable' or
        w['bestLagSamples48k'] == 0 for w in windows)}
report = {'checkedAt': datetime.now(timezone.utc).isoformat(),
    'status': 'passed' if all(checks.values()) else 'failed', 'technicalChecks': checks,
    'resultPath': str(args.result.resolve()), 'output': str(target), 'outputSha256': target_sha,
    'source': str(source), 'sourceSha256': source_sha, 'renderPlanPath': str(plan_path),
    'sourceRevision': plan['sourceRevision'], 'expectedDurationSeconds': args.expected_duration,
    'actualDurationSeconds': duration, 'durationDifferenceSeconds': duration - args.expected_duration,
    'audio': audio, 'fullDecode': decode, 'outputProbe': tp, 'sourceProbe': sp,
    'limitations': ['Sampled waveform checks do not replace perceptual listening approval.',
        'Black/freeze detection requires creative review and does not establish broadcast ingest.']}
report_path = prefix.with_name(prefix.name + '-technical.json')
report_path.write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps({'status': report['status'], 'report': str(report_path), 'checks': checks,
    'audioWindows': windows, 'blackEvents': decode['blackEvents'], 'freezeEvents': decode['freezeEvents']}, indent=2))
