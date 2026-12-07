from pathlib import Path
import json,hashlib,re,datetime,shutil,subprocess,tomllib
p=Path('_WORKSPACE-DOCS/SOLUNARIA-VIDEO-MIX-01/audio-story-pipeline');ref=Path('/path/to/aimvs-runtime-reference.json');cfg=Path('/Users/tony/.codex/config.toml');repo=Path('musicvideoshow-media-studio').resolve();new=json.loads((p/'audio-story-runtime-reference.json').read_text());old=json.loads(ref.read_text());manifest=json.loads(Path(new['manifestPath']).read_text());digest=lambda f:hashlib.sha256(Path(f).read_bytes()).hexdigest()
for name,sha in manifest.items():
 assert digest(Path(new['sourceRoot'])/name)==sha,name
 assert digest(repo/name)==sha,name
runtime=Path(new['launcher']).parent/'runtime.json';rd=json.loads(runtime.read_text());assert rd['sourceSha']==new['sourceSha'];assert rd['manifestSha256']==digest(new['manifestPath']);assert {k:v for k,v in old['externalDataRoots'].items() if k!='MEDIA_STUDIO_SOURCE_SHA'}=={k:v for k,v in new['externalDataRoots'].items() if k!='MEDIA_STUDIO_SOURCE_SHA'}
head=subprocess.check_output(['git','rev-parse','HEAD'],cwd=repo).decode().strip();index=digest(repo/'.git/index');before=cfg.read_text();table=re.search(r'(?ms)^\[mcp_servers\.aimvs-dj-mix\]\n.*?(?=^\[|\Z)',before);assert table and table.group().count(old['launcher'])==1;after=before[:table.start()]+table.group().replace(old['launcher'],new['launcher'],1)+before[table.end():];assert after==before.replace(old['launcher'],new['launcher'],1)
stamp=datetime.datetime.now().strftime('%Y%m%d-%H%M%S');backup=Path(str(cfg)+'.aimvs-final-fixed-backup-'+stamp);shutil.copy2(cfg,backup);backup.chmod(0o600);refbackup=p/('installed-runtime-before-fixed-'+stamp+'.json');shutil.copy2(ref,refbackup);cfg.write_text(after);assert cfg.read_text()==after;assert tomllib.loads(after)['mcp_servers']['aimvs-dj-mix']['args']==[new['launcher']]
new.update(stdioVerified=True,toolCount=48,configBackup=str(backup),configSha256=digest(cfg),installedAt=datetime.datetime.now(datetime.timezone.utc).isoformat(),hostInventoryRefreshPending=True);ref.write_text(json.dumps(new,indent=2)+'\n');assert json.loads(ref.read_text())==new
for name in manifest:(Path(new['sourceRoot'])/name).chmod(0o444)
for name in ['launch.mjs','source-manifest.json','provenance.json','source.tar']:
 file=Path(new['launcher']).parent/name
 if file.exists():file.chmod(0o444)
runtime.chmod(0o400);assert digest(repo/'.git/index')==index;assert subprocess.check_output(['git','rev-parse','HEAD'],cwd=repo).decode().strip()==head
receipt={'sourceSha':new['sourceSha'],'filesVerified':len(manifest),'toolCount':48,'configBackup':str(backup),'runtimeReferenceBackup':str(refbackup),'onlyLauncherChanged':True,'sourceGuardPreserved':True,'tenantAndFilesystemRootsUnchanged':True,'realIndexUnchanged':True,'branchHeadUnchanged':True,'hostInventoryRefreshPending':True,'paidCalls':0};(p/'final-fixed-runtime-install.json').write_text(json.dumps(receipt,indent=2)+'\n');print(json.dumps(receipt))
