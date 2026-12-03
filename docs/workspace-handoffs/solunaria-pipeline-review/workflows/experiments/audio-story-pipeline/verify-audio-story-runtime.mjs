import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const reference=JSON.parse(readFileSync(process.env.AIMVS_RUNTIME_REFERENCE||'/path/to/aimvs-runtime-reference.json','utf8'));
const require=createRequire(join(reference.sourceRoot,'package.json'));
const {Client}=await import(pathToFileURL(require.resolve('@modelcontextprotocol/sdk/client/index.js')));
const {StdioClientTransport}=await import(pathToFileURL(require.resolve('@modelcontextprotocol/sdk/client/stdio.js')));
const output=resolve(process.env.AIMVS_EVIDENCE_DIR||'audio-story-runtime-verification');mkdirSync(output,{recursive:true});
const redact=(key,value)=>/^(authorization|x-api-key|api_?key|credential|token|secret|password)$/i.test(key)?'[REDACTED]':value;
const save=(name,value)=>writeFileSync(join(output,name),JSON.stringify(value,redact,2)+'\n',{mode:0o600});
const transport=new StdioClientTransport({command:'node',args:[reference.launcher],stderr:'pipe'});
let stderrBytes=0;transport.stderr?.on('data',data=>stderrBytes+=data.length);
const client=new Client({name:'aimvs-audio-story-read-only-verifier',version:'1.0.0'});
const parse=result=>{const raw=result.structuredContent??result.content?.find(x=>x.type==='text')?.text;return typeof raw==='string'?JSON.parse(raw):raw;};
try{
 await client.connect(transport);const inventory=await client.listTools();save('tools.json',inventory);
 const names=inventory.tools.map(t=>t.name);const required=['media_dj_mix_story_compile','media_dj_mix_story_place','media_dj_mix_continuity_extract','media_dj_mix_provenance_get','media_dj_mix_audio_detail'];for(const name of required)if(!names.includes(name))throw Error('missing_tool:'+name);
 const invoke=async(name,args)=>{save(name+'-request.json',{name,args});const result=await client.callTool({name,arguments:args},undefined,{timeout:120000});save(name+'-result.json',result);return{result,value:parse(result)};};
 const capability=await invoke('media_capabilities_get',{});if(capability.result.isError||!capability.value.ok||capability.value.sourceSha!==reference.sourceSha)throw Error('capability_source_mismatch');
 const comfy=await invoke('media_dj_mix_comfy_capabilities',{});if(comfy.result.isError||!comfy.value.ok)throw Error('comfy_preflight_failed');
 const projectId='solunaria-rec003-sailboat-story-v1';const draft=await invoke('media_dj_mix_draft_get',{projectId});if(draft.result.isError||!draft.value.ok)throw Error('draft_read_failed');
 const compiled=await invoke('media_dj_mix_story_compile',{projectId,expectedRevision:draft.value.record.revision});if(compiled.result.isError||!compiled.value.ok||compiled.value.compiled.plan.ready!==false)throw Error('candidate_story_readiness_unexpected');
 let negative;try{negative=await invoke('media_dj_mix_provenance_get',{id:'not-a-provenance-id'});}catch(error){negative={caught:true,message:String(error.message).slice(0,1000)};save('media_dj_mix_provenance_get-negative-exception.json',negative);}
 if(!negative.caught&&!negative.result?.isError&&negative.value?.ok!==false)throw Error('malformed_provenance_id_was_accepted');
 const record={ok:true,sourceSha:reference.sourceSha,toolCount:names.length,requiredToolsPresent:required,projectId,revision:draft.value.record.revision,draftSha256:draft.value.record.sha256,storyReady:compiled.value.compiled.plan.ready,storyBeatCount:compiled.value.compiled.plan.beats.length,registeredWorkflows:comfy.value.workflows.map(w=>({id:w.id,version:w.version,workflowSha256:w.workflowSha256,status:w.status,maxFrames:w.limits.maxFrames})),provenanceMalformedRejected:true,readOnlyCalls:['media_capabilities_get','media_dj_mix_comfy_capabilities','media_dj_mix_draft_get','media_dj_mix_story_compile','media_dj_mix_provenance_get(malformed)'],paidCalls:0,mutations:0,stderrBytes};save('verification.json',record);console.log(JSON.stringify(record));
}finally{await client.close();}
