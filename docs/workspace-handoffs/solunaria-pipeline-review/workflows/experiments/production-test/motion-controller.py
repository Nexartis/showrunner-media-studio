#!/usr/bin/env python3
"""Explicit one-operation controller. No mode runs unless invoked; never retries a submission."""
import argparse, copy, datetime, fcntl, hashlib, json, os, re, subprocess, sys, uuid
from pathlib import Path
HERE = Path(__file__).resolve().parent
RUNNER = HERE.parents[1] / 'AIMVS-DJ-EDITOR-IMPLEMENTATION-2026-11-20/production-test/mcp-client.mjs'
NODE = 'node'
PROJECT = 'solunaria-rec003-community-production-v1'
TRACK = 'track-1'
WORKFLOW = 'ltx25-seed-i2v-distilled-v1'
GRAPH = '5757e555d08cf2a1a3a9b0308d87e8f2ee5732e0c5f05c4e3ef87b597c7cede3'
TEST_OPERATION = 'rec003-c01-ltx25-motion-test-v1'
STATE_DIR = HERE / 'controller-state'
TERMINAL = {'ready_for_review','failed','canceled','expired'}
def stamp(): return datetime.datetime.now(datetime.timezone.utc).isoformat()
def read(path): return json.loads(Path(path).read_text())
def write(path,value):
    path=Path(path);path.parent.mkdir(parents=True,exist_ok=True)
    temp=path.with_name(path.name+'.'+uuid.uuid4().hex+'.tmp')
    with temp.open('x') as f:
        json.dump(value,f,indent=2);f.write('\n');f.flush();os.fsync(f.fileno())
    os.chmod(temp,0o600);os.replace(temp,path)
def require(condition,message):
    if not condition: raise RuntimeError(message)
def statefile(family): return STATE_DIR/(family+'.json')
def loadstate(family):
    p=statefile(family);return read(p) if p.exists() else {'family':family,'projectId':PROJECT}
def store(s): s['updatedAt']=stamp();write(statefile(s['family']),s)
def call(tool,args,mutating=False):
    req=STATE_DIR/'calls'/(str(uuid.uuid4())+'-arguments.json');write(req,args)
    env=dict(os.environ,AIMVS_EVIDENCE_DIR=str(STATE_DIR/'mcp-evidence'))
    command=[NODE,str(RUNNER),'call',tool,str(req)]
    if mutating: command.append('--execute')
    result=subprocess.run(command,env=env,capture_output=True,text=True)
    try:
        summary=json.loads(result.stdout.strip().splitlines()[-1])
        raw=read(Path(summary['outputDirectory'])/(summary['evidence']+'-result.json'))
        payload=raw.get('structuredContent')
        if payload is None: payload=json.loads(next(x['text'] for x in raw['content'] if x['type']=='text'))
    except Exception as error:
        raise RuntimeError('MCP transport outcome unresolved; inspect call journal before any retry: '+str(req)) from error
    if result.returncode or raw.get('isError') or payload.get('ok') is False:
        raise RuntimeError('MCP operation failed: '+str(payload.get('error',{}))+'; evidence='+str(req))
    return payload

def jobs(): return call('media_dj_mix_comfy_jobs',{'projectId':PROJECT})['jobs']
def operation(family): return 'rec003-'+family.lower()+'-ltx25-full-v1'
def match(joblist,family):
    found=[j for j in joblist if j['operationId']==operation(family)]
    require(len(found)<=1,'Ambiguous durable operation: '+operation(family))
    return found[0] if found else None

def reconcile(s,joblist):
    j=match(joblist,s['family'])
    if j:
        s.update(job=j,phase='submitted',operationId=operation(s['family']));store(s)
    return j

def precondition(joblist):
    test=next((j for j in joblist if j['operationId']==TEST_OPERATION),None)
    require(test and test['status']=='ready_for_review' and test.get('asset'),
            'First121-frame C01 test must reach ready_for_review with an admitted asset before full jobs.')
    # This is technical completion only; root separately judges creative result and chooses invocation.

def prepare(family,prompts,assets):
    existing=jobs();precondition(existing);s=loadstate(family)
    if reconcile(s,existing):
        print(json.dumps({'family':family,'alreadySubmitted':True,'job':s['job']}));return
    require(not s.get('submissionAttemptedAt'),'Unresolved prior submission attempt; resume/poll, never automatically resubmit.')
    # Do not strand another prepared family with a revision change.
    for path in STATE_DIR.glob('*.json'):
        other=read(path)
        require(other.get('family')==family or other.get('phase')!='prepared',
                'Submit or explicitly resolve prepared family before changing revision: '+str(other.get('family')))
    item=prompts[family];asset=assets[family]
    require(asset['kind']=='image' and asset['sha256']==item['seedSha256'],'Seed asset hash mismatch.')
    settings={k:item['settings'][k] for k in ['frames','fps','width','height']}
    require(settings['frames']<=233 and settings['frames']%8==1 and settings['fps']==24 and all(settings[k]%32==0 for k in ['width','height']),'Invalid LTX settings.')
    catalog=call('media_dj_mix_comfy_capabilities',{})
    workflow=next((w for w in catalog['workflows'] if w['id']==WORKFLOW),None)
    require(workflow and workflow['status']=='ready' and workflow['workflowSha256']==GRAPH,'Registered workflow unavailable or graph changed.')
    live=call('media_dj_mix_draft_get',{'projectId':PROJECT});write(STATE_DIR/'snapshots'/('before-'+family+'-r'+str(live['record']['revision'])+'.json'),live)
    draft=copy.deepcopy(live['draft']);track=next(t for t in draft['tracks'] if t['id']==TRACK)
    recipe=copy.deepcopy(track.get('visualRecipeOverride') or {})
    recipe.update(prompt=item['prompt'],negativePrompt='',providerId='comfy',modelId='ltx-2.5-22b-distilled',workflowId=WORKFLOW,workflowSha256=GRAPH)
    recipe.setdefault('seed',2026112001)
    parameters=copy.deepcopy(recipe.get('parameters') or {});parameters.pop('promptSchedule',None);parameters.update(settings);recipe['parameters']=parameters;track['visualRecipeOverride']=recipe
    s.update(phase='saving',seedAsset=asset,recipe=recipe,settings=settings,promptSourceSha256=hashlib.sha256((HERE/'motion-prompts.json').read_bytes()).hexdigest(),operationId=operation(family));store(s)
    saved=call('media_dj_mix_draft_save',{'projectId':PROJECT,'expectedRevision':live['record']['revision'],'draft':draft},True)
    # Always read actual saved state rather than assuming save response shape or next revision.
    current=call('media_dj_mix_draft_get',{'projectId':PROJECT});write(STATE_DIR/'snapshots'/('saved-'+family+'-r'+str(current['record']['revision'])+'.json'),current)
    require(next(t for t in current['draft']['tracks'] if t['id']==TRACK)['visualRecipeOverride']==recipe,'Saved recipe differs from prepared recipe; stop before compilation.')
    args={'projectId':PROJECT,'expectedRevision':current['record']['revision'],'trackId':TRACK,'seedAssetId':asset['id'],'workflowId':WORKFLOW,'workflowVersion':'1',**settings}
    s.update(phase='compiling',savedRevision=current['record']['revision'],savedSha256=current['record']['sha256'],compileArguments=args);store(s)
    compiled=call('media_dj_mix_comfy_compile',args,True)['compiled']
    require(compiled['prompt']==item['prompt'] and compiled['workflowSha256']==GRAPH,'Compiled prompt/graph differs from chosen direction.')
    s.update(phase='prepared',compiled=compiled);store(s)
    print(json.dumps({'family':family,'phase':'prepared','revision':s['savedRevision'],'compiledDigest':compiled['digest'],'operationId':s['operationId'],'settings':settings,'prompt':compiled['prompt'],'cost':compiled['cost']}))

def submit(family):
    existing=jobs();precondition(existing);s=loadstate(family)
    if reconcile(s,existing):
        print(json.dumps({'family':family,'alreadySubmitted':True,'job':s['job']}));return
    require(not s.get('submissionAttemptedAt'),'Submission already attempted with uncertain outcome. Inspect durable jobs; no automatic resubmit.')
    require(s.get('phase')=='prepared','Run prepare FAMILY first.')
    live=call('media_dj_mix_draft_get',{'projectId':PROJECT})
    require(live['record']['revision']==s['savedRevision'] and live['record']['sha256']==s['savedSha256'],'Saved project changed since prepare; do not submit stale inputs.')
    args={**s['compileArguments'],'operationId':s['operationId'],'compiledDigest':s['compiled']['digest'],'acceptUnquotedCost':True}
    # Durable intent BEFORE side effect; if subprocess dies this family cannot auto-submit again.
    s.update(phase='submission_attempted',submissionAttemptedAt=stamp(),submitArguments=args);store(s)
    try:
        j=call('media_dj_mix_comfy_submit',args,True)['job'];s.update(phase='submitted',job=j);store(s)
    except Exception as error:
        s.update(phase='unresolved',error=str(error));store(s);raise
    require(j['status'] not in {'unknown','failed','canceled','expired'},'Submission returned '+j['status']+'; stop and inspect recorded job, do not create another operation.')
    print(json.dumps({'family':family,'job':j}))

def resume():
    joblist=jobs();result=[]
    for path in sorted(STATE_DIR.glob('*.json')):
        s=read(path);j=reconcile(s,joblist);result.append({'family':s['family'],'phase':s.get('phase'),'job':j,'submissionAttemptedAt':s.get('submissionAttemptedAt')})
    # Also recover any controller-family operations even if local state was lost.
    for j in joblist:
        if j['operationId'].startswith('rec003-') and j['operationId'].endswith('-ltx25-full-v1'):
            family=j['operationId'][7:-len('-ltx25-full-v1')]
            if family not in [x['family'].lower() for x in result]:
                s=loadstate(family);s.update(job=j,phase='submitted',operationId=j['operationId']);store(s);result.append(s)
    print(json.dumps({'projectId':PROJECT,'families':result}))

def poll_all():
    known=jobs()
    for j in known:
        if not (j['operationId'].startswith('rec003-') and j['operationId'].endswith('-ltx25-full-v1')): continue
        family=j['operationId'][7:-len('-ltx25-full-v1')]
        # Find existing state with case-preserving family name.
        state=next((read(p) for p in STATE_DIR.glob('*.json') if read(p).get('operationId')==j['operationId']),loadstate(family))
        if j['status'] not in TERMINAL: j=call('media_dj_mix_comfy_poll',{'projectId':PROJECT,'jobId':j['id']},True)['job']
        state.update(job=j,phase='submitted',operationId=j['operationId']);store(state)
        print(json.dumps({'family':state['family'],'job':j}),flush=True)
        require(j['status'] not in {'unknown','failed','expired','canceled'},'Poll returned '+j['status']+'; stop remaining polls for inspection.')

parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('mode',choices=['families','prepare','submit-one','poll-all','resume']);parser.add_argument('family',nargs='?');args=parser.parse_args()
prompt_data=read(HERE/'motion-prompts.json');prompts={p['assetId']:p for p in prompt_data['prompts']};assets=read(HERE/'asset-manifest.json')
require(len(prompts)==12,'Expected twelve unique prompt families.')
if args.mode=='families':
    print(json.dumps([{'family':k,'operationId':operation(k),'label':v['label'],'settings':v['settings']}for k,v in prompts.items()],indent=2));sys.exit(0)
STATE_DIR.mkdir(parents=True,exist_ok=True)
with (STATE_DIR/'controller.lock').open('a') as lock:
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    if args.mode in {'prepare','submit-one'}:
        require(args.family in prompts,'Choose exact family from families mode.')
        if args.mode=='prepare':prepare(args.family,prompts,assets)
        else:submit(args.family)
    elif args.mode=='resume':resume()
    else:poll_all()
