#!/usr/bin/env python3
"""Read controller artifacts only; polish completed clips, verify, and stage intake copies."""
import hashlib
import json
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
INTAKE = Path('/path/to/solunaria-workspace/musicvideoshow-media-studio/.media-studio/artifacts/production-inputs/rec003-v1/loops')
REVIEW = Path('/path/to/solunaria-workspace/_WORKSPACE-DOCS/AIMVS-DJ-EDITOR-IMPLEMENTATION-2026-11-20/production-test/review-clip.py')
MANIFEST = ROOT / 'loop-manifest.json'


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def now():
    return datetime.now(timezone.utc).isoformat()


def event(kind, **values):
    print(json.dumps({'event': kind, 'at': now(), **values}), flush=True)


def command(args):
    result = subprocess.run(args, capture_output=True, text=True)
    if result.returncode:
        raise RuntimeError(f'Command failed ({result.returncode}): {args[0]}\n{result.stderr[-4000:]}')
    return result.stdout


def process(family, state, state_path):
    job, asset = state['job'], state['job']['asset']
    source = Path(asset['filePath']).resolve(strict=True)
    if sha(source) != asset['sha256']:
        raise ValueError(f'{family}: admitted source SHA mismatch')
    if state.get('settings') != {'frames': 233, 'fps': 24, 'width': 960, 'height': 544}:
        raise ValueError(f'{family}: unexpected generation settings')
    output = ROOT / 'loops' / f'{family}-forward-loop.mp4'
    snapshot = ROOT / 'loops' / f'{family}-source-state.json'
    review_dir = ROOT / 'loops' / 'qa' / family
    if output.exists() or snapshot.exists() or review_dir.exists():
        raise ValueError(f'{family}: unmanifested existing output; refusing overwrite')
    snapshot.parent.mkdir(parents=True, exist_ok=True)
    snapshot.write_text(json.dumps(state, indent=2) + '\n')
    command([sys.executable, str(ROOT / 'polish-loop.py'), str(source), str(output),
        '--fade-seconds', '0.625', '--source-job', str(snapshot)])
    provenance_path = output.with_suffix('.mp4.provenance.json')
    provenance = json.loads(provenance_path.read_text())
    if provenance['source']['frames'] != 233 or provenance['derivative']['frames'] != 218:
        raise ValueError(f'{family}: unexpected decoded frame counts')
    command(['ffmpeg', '-nostdin', '-v', 'error', '-stream_loop', '1', '-i', str(output),
        '-frames:v', '436', '-an', '-f', 'null', '-'])
    command([sys.executable, str(REVIEW), str(output), '--out', str(review_dir)])
    review_path = review_dir / 'clip-review.json'
    review = json.loads(review_path.read_text())
    INTAKE.mkdir(parents=True, exist_ok=True)
    dest = INTAKE / output.name
    if dest.exists():
        if sha(dest) != provenance['derivative']['sha256']:
            raise ValueError(f'{family}: intake destination has different bytes')
    else:
        with dest.open('xb') as target, output.open('rb') as origin:
            for chunk in iter(lambda: origin.read(1024 * 1024), b''):
                target.write(chunk)
    if sha(dest) != provenance['derivative']['sha256']:
        raise ValueError(f'{family}: intake copy SHA mismatch')
    return {'family': family, 'createdAt': now(), 'projectId': state['projectId'],
        'operationId': job['operationId'], 'jobId': job['id'], 'providerJobId': job.get('providerJobId'),
        'savedRevision': state.get('savedRevision'), 'savedSha256': state.get('savedSha256'),
        'compiledDigest': job.get('compiledDigest'),
        'workflowId': state['compiled']['workflowId'], 'workflowSha256': state['compiled']['workflowSha256'],
        'seedAssetId': state['seedAsset']['id'], 'seedSha256': state['seedAsset']['sha256'],
        'sourceAssetId': asset['id'], 'sourceClipSha256': asset['sha256'], 'sourcePath': str(source),
        'sourceStatePath': str(state_path), 'sourceStateSnapshot': str(snapshot),
        'sourceStateSnapshotSha256': sha(snapshot), 'sourceUnchanged': True,
        'derivativePath': str(output), 'derivativeSha256': provenance['derivative']['sha256'],
        'intakePath': str(dest), 'intakeSha256Verified': True,
        'frameCount': provenance['derivative']['frames'], 'durationSeconds': provenance['derivative']['durationSeconds'],
        'fps': 24, 'width': 960, 'height': 544, 'audio': False, 'fadeFrames': 15, 'fadeSeconds': .625,
        'sourceDurationSeconds': provenance['source']['durationSeconds'],
        'provenancePath': str(provenance_path), 'reviewPath': str(review_path),
        'contactSheet': review['contactSheet'], 'boundary': provenance['boundary'],
        'measurements': review['measurements'], 'twoCycleDecode': 'passed',
        'creativeReview': 'pending root review'}


def main():
    families = [x['assetId'] for x in json.loads((ROOT / 'motion-prompts.json').read_text())['prompts']]
    if len(families) != 12 or len(set(families)) != 12:
        raise ValueError('Expected twelve unique approved production families')
    manifest = json.loads(MANIFEST.read_text()) if MANIFEST.exists() else {
        'schema': 'solunaria-loop-manifest/v1', 'families': {}}
    for family, row in manifest['families'].items():
        if sha(Path(row['derivativePath'])) != row['derivativeSha256'] or sha(Path(row['intakePath'])) != row['derivativeSha256']:
            raise ValueError(f'{family}: existing manifest derivative/copy changed')
    deadline = time.monotonic() + 25 * 60
    while True:
        for family in families:
            if family in manifest['families']:
                continue
            state_path = ROOT / 'controller-state' / (family + '.json')
            if not state_path.exists():
                continue
            state = json.loads(state_path.read_text())
            job = state.get('job', {})
            if job.get('status') in ['failed', 'expired', 'canceled']:
                raise ValueError(f'{family}: source generation terminal status {job["status"]}')
            if job.get('status') != 'ready_for_review' or not job.get('asset'):
                continue
            row = process(family, state, state_path)
            # Alternate one-pass derivatives may be added by the same artifact lane
            # while this watcher waits. Preserve them across future family updates.
            if MANIFEST.exists():
                manifest = json.loads(MANIFEST.read_text())
            manifest['families'][family] = row
            manifest['updatedAt'] = now()
            temporary = MANIFEST.with_suffix('.json.tmp')
            temporary.write_text(json.dumps(manifest, indent=2) + '\n')
            temporary.replace(MANIFEST)
            event('ready', family=family, completed=len(manifest['families']), total=len(families),
                intakePath=row['intakePath'], contactSheet=row['contactSheet'],
                durationSeconds=row['durationSeconds'], seamRatio=row['measurements']['seamToAdjacentMedianRatio'])
        if len(manifest['families']) == len(families):
            event('complete', count=len(families), manifest=str(MANIFEST))
            return
        if time.monotonic() >= deadline:
            event('timeout', completed=len(manifest['families']), pending=[f for f in families if f not in manifest['families']])
            return
        time.sleep(30)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        event('technical_error', message=str(error))
        raise
