from pathlib import Path
import json,shutil,subprocess,hashlib
qa=Path('/path/to/solunaria-workspace/_WORKSPACE-DOCS/SOLUNARIA-VIDEO-MIX-01/production-test/qa')
reference=Path('/path/to/aimvs-runtime-reference.json')
old=json.loads(reference.read_text()); provenance=json.loads((qa/'timing-runtime-provenance.json').read_text())
release=Path(provenance['sourceRoot']).parent; oldrelease=Path(old['launcher']).parent
for name in ['package.json','pnpm-lock.yaml']:
 if (release/'source'/name).read_bytes() != (oldrelease/'source'/name).read_bytes():raise RuntimeError('runtime_dependency_change:'+name)
shutil.copy2(oldrelease/'launch.mjs',release/'launch.mjs')
config=json.loads((oldrelease/'runtime.json').read_text())
config.update(sourceRoot=provenance['sourceRoot'],sourceSha=provenance['sourceSha'],manifestPath=str(release/'source-manifest.json'),manifestSha256=provenance['manifestSha256'])
config['environment']['MEDIA_STUDIO_SOURCE_SHA']=provenance['sourceSha']
(release/'runtime.json').write_text(json.dumps(config,indent=2)+'\n');(release/'runtime.json').chmod(0o600)
subprocess.run(['cp','-cR',str(oldrelease/'source/node_modules'),str(release/'source/node_modules')],check=True)
subprocess.run(['node','node_modules/@sveltejs/kit/svelte-kit.js','sync'],cwd=release/'source',check=True)
new=dict(old,sourceSha=provenance['sourceSha'],sourceRoot=provenance['sourceRoot'],launcher=str(release/'launch.mjs'),manifestPath=str(release/'source-manifest.json'),provenancePath=str(release/'provenance.json'),priorSourceSha=old['sourceSha'],externalDataRoots=config['environment'],stdioVerified=False,appReloaded=False)
(qa/'timing-runtime-reference.json').write_text(json.dumps(new,indent=2)+'\n')
print(json.dumps({'candidate':str(qa/'timing-runtime-reference.json'),'sourceSha':new['sourceSha']}))
