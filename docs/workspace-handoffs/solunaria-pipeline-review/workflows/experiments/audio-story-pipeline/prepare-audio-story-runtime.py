"""Prepare an isolated runtime candidate after snapshot capture; does not install config."""
from pathlib import Path
import json, subprocess, shutil, sys

if len(sys.argv) != 2:
    raise SystemExit('usage: prepare-audio-story-runtime.py SNAPSHOT_PROVENANCE_JSON')
provenance_path = Path(sys.argv[1]).resolve()
provenance = json.loads(provenance_path.read_text())
reference = Path('/path/to/aimvs-runtime-reference.json')
old = json.loads(reference.read_text())
release = Path(provenance['sourceRoot']).parent
oldrelease = Path(old['launcher']).parent
newmanifest = json.loads((release / 'source-manifest.json').read_text())
oldmanifest = json.loads((oldrelease / 'source-manifest.json').read_text())
if not provenance['realIndexUnchanged'] or not provenance['branchHeadUnchanged']:
    raise RuntimeError('snapshot_identity_guard_failed')
for name in ['package.json', 'pnpm-lock.yaml']:
    if (release / 'source' / name).read_bytes() != (oldrelease / 'source' / name).read_bytes():
        raise RuntimeError('runtime_dependency_change:' + name)
local_packages = set(p for p in newmanifest if p.startswith('packages/')) | set(p for p in oldmanifest if p.startswith('packages/'))
for name in local_packages:
    if newmanifest.get(name) != oldmanifest.get(name):
        raise RuntimeError('runtime_local_package_change:' + name)
connector = 'src/lib/server/library-connector.ts'
if connector not in newmanifest:
    raise RuntimeError('connector_missing_from_snapshot')
if (release / 'source/node_modules').exists():
    raise RuntimeError('candidate_dependencies_already_exist_inspect_before_reuse')
shutil.copy2(oldrelease / 'launch.mjs', release / 'launch.mjs')
config = json.loads((oldrelease / 'runtime.json').read_text())
config.update(sourceRoot=provenance['sourceRoot'], sourceSha=provenance['sourceSha'], manifestPath=str(release / 'source-manifest.json'), manifestSha256=provenance['manifestSha256'])
config['environment']['MEDIA_STUDIO_SOURCE_SHA'] = provenance['sourceSha']
(release / 'runtime.json').write_text(json.dumps(config, indent=2) + '\n')
(release / 'runtime.json').chmod(0o600)
subprocess.run(['cp', '-cR', str(oldrelease / 'source/node_modules'), str(release / 'source/node_modules')], check=True)
subprocess.run(['node', 'node_modules/@sveltejs/kit/svelte-kit.js', 'sync'], cwd=release / 'source', check=True)
new = dict(old, sourceSha=provenance['sourceSha'], sourceRoot=provenance['sourceRoot'], launcher=str(release / 'launch.mjs'), manifestPath=str(release / 'source-manifest.json'), provenancePath=str(release / 'provenance.json'), priorSourceSha=old['sourceSha'], externalDataRoots=config['environment'], stdioVerified=False, appReloaded=False)
output = provenance_path.with_name('audio-story-runtime-reference.json')
output.write_text(json.dumps(new, indent=2) + '\n')
print(json.dumps({'candidate': str(output), 'sourceSha': new['sourceSha'], 'connectorSha256': newmanifest[connector], 'installed': False}))
