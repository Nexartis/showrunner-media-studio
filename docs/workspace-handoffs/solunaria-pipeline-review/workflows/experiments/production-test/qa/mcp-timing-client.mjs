import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, resolve, join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const runtime = JSON.parse(readFileSync(process.env.AIMVS_RUNTIME_REFERENCE || '/path/to/aimvs-runtime-reference.json', 'utf8'));
const require = createRequire(join(runtime.sourceRoot, 'package.json'));
const { Client } = await import(pathToFileURL(require.resolve('@modelcontextprotocol/sdk/client/index.js')));
const { StdioClientTransport } = await import(pathToFileURL(require.resolve('@modelcontextprotocol/sdk/client/stdio.js')));
const command = process.env.AIMVS_NODE || 'node';
const mode = process.argv[2] || 'probe';
const readOnly = new Set(['media_capabilities_get','media_dj_mix_draft_list','media_dj_mix_draft_get','media_dj_mix_asset_list','media_dj_mix_comfy_capabilities','media_dj_mix_comfy_jobs','media_dj_mix_generation_capabilities','media_dj_mix_audio_analysis_get','media_library_list']);
const allowed = new Set([...readOnly, 'media_dj_mix_audio_import','media_dj_mix_asset_import','media_dj_mix_audio_analyze','media_dj_mix_audio_detail','media_dj_mix_draft_save','media_dj_mix_compile','media_dj_mix_render','media_dj_mix_comfy_compile','media_dj_mix_comfy_submit','media_dj_mix_comfy_poll','media_dj_mix_comfy_cancel','media_dj_mix_generation_quote','media_dj_mix_generation_submit','media_dj_mix_generation_get']);
const out = resolve(process.env.AIMVS_EVIDENCE_DIR || join(here,'mcp-evidence'));
mkdirSync(out,{recursive:true});
const scrub = (key,value) => /^(authorization|x-api-key|api_?key|credential|token|secret|password)$/i.test(key) ? '[REDACTED]' : value;
const save = (name,value) => writeFileSync(join(out,name),JSON.stringify(value,scrub,2)+'\n',{mode:0o600});
let stderrBytes=0;
const client=new Client({name:'aimvs-production-test-client',version:'1.0.0'});
const transport=new StdioClientTransport({command,args:[runtime.launcher],stderr:'pipe'});
transport.stderr?.on('data',chunk=>{stderrBytes+=chunk.length;});
try {
 await client.connect(transport);
 const inventory=await client.listTools();
 save('tools.json',{observedAt:new Date().toISOString(),sourceSha:runtime.sourceSha,...inventory});
 const names=new Set(inventory.tools.map(x=>x.name));
 const invoke=async(name,args={})=>{
  if(!allowed.has(name)||!names.has(name))throw Error('tool_not_allowlisted_or_not_installed:'+name);
  if(!readOnly.has(name)&&!process.argv.includes('--execute'))throw Error('mutation_requires_explicit_execute:'+name);
  const id=new Date().toISOString().replace(/[:.]/g,'-')+'-'+randomUUID();
  const request={tool:name,arguments:args,sourceSha:runtime.sourceSha,startedAt:new Date().toISOString()};
  save(id+'-request.json',request); // Record BEFORE request; never automatically retry an unknown outcome.
  const result=await client.callTool({name,arguments:args},undefined,{timeout:3_600_000});
  save(id+'-result.json',result);
  const block=result.content?.find(x=>x.type==='text');
  let payload;try{payload=JSON.parse(block?.text||'null');}catch{payload=null;}
  return {name,isError:result.isError||false,payload,evidence:id};
 };
 if(mode==='probe'){
  const results=[];
  for(const name of ['media_capabilities_get','media_dj_mix_draft_list','media_dj_mix_asset_list','media_dj_mix_comfy_capabilities'])results.push(await invoke(name));
  save('read-only-probe.json',{observedAt:new Date().toISOString(),sourceSha:runtime.sourceSha,toolCount:names.size,results});
  console.log(JSON.stringify({ok:results.every(x=>!x.isError&&x.payload?.ok!==false),sourceSha:runtime.sourceSha,toolCount:names.size,evidence:out,calls:results.map(x=>({name:x.name,isError:x.isError,ok:x.payload?.ok}))}));
 }else if(mode==='schemas')console.log(JSON.stringify({toolCount:names.size,path:join(out,'tools.json')}));
 else if(mode==='call'){
  const name=process.argv[3],file=process.argv[4];
  if(!name||!file)throw Error('usage: node mcp-client.mjs call TOOL ABSOLUTE_ARGUMENTS_JSON [--execute]');
  const result=await invoke(name,JSON.parse(readFileSync(resolve(file),'utf8')));
  console.log(JSON.stringify({tool:name,isError:result.isError,evidence:result.evidence,outputDirectory:out}));
  if(result.isError||result.payload?.ok===false)process.exitCode=2;
 }else throw Error('unknown_mode:'+mode);
}finally{await client.close(); if(stderrBytes)console.error(JSON.stringify({serverStderrBytes:stderrBytes,stderrSuppressed:true}));}
