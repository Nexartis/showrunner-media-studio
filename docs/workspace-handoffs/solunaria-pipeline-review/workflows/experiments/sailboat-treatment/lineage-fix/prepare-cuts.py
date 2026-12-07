from pathlib import Path
import hashlib,json,difflib
r=Path('/path/to/solunaria-workspace/musicvideoshow-media-studio');s=Path(__file__).parent/'cuts';s.mkdir(exist_ok=True)
paths=['mcp/native-dj-mix-render.ts','tests/unit/dj-mix-visual-render.test.ts'];base={}
for p in paths:
 base[p]=hashlib.sha256((r/p).read_bytes()).hexdigest();q=s/p;q.parent.mkdir(parents=True,exist_ok=True);q.write_bytes((r/p).read_bytes())
(s/'base.json').write_text(json.dumps(base))
p=s/paths[0];x=p.read_text();anchor='\tconst renderSpec = {'
x=x.replace(anchor,"""\tconst hasHardCuts = visualInputs.slice(0, -1).some(({ region }) => {
		const transition = region.transitionToNext;
		return !transition || transition.type === 'none' || transition.durationSeconds === 0;
	});
"""+anchor)
x=x.replace('rendererVersion: visualInputs.some(({ region }) => {','rendererVersion: hasHardCuts ? 4 : visualInputs.some(({ region }) => {')
x=x.replace('\t\t\t\tconst label = `vis${index}`;',"""\t\t\t\t// Frame boundaries partition the master clock without fractional-duration drift.
				const frameCount = Math.max(1,
					Math.round((region.endSeconds + outgoing) * plan.video.fps) -
					Math.round((region.startSeconds - incoming) * plan.video.fps));
				const exactFrames = hasHardCuts
					? `,tpad=stop_mode=clone:stop=1,trim=end_frame=${frameCount},setpts=PTS-STARTPTS,settb=AVTB`
					: '';
				const label = `vis${index}`;""")
x=x.replace(':d=${formatSeconds(extended)}[${label}]`',':d=${formatSeconds(extended)}${exactFrames}[${label}]`')
x=x.replace('setsar=1,format=yuv420p[${label}]`','setsar=1,format=yuv420p${exactFrames}[${label}]`')
x=x.replace("\t\t\t\tconst duration = transition?.type === 'none' ? 0 : (transition?.durationSeconds ?? 0.001);", """\t\t\t\tconst duration = transition?.type === 'none' ? 0 : (transition?.durationSeconds ?? 0);
				if (duration === 0) {
					const output = `vx${index}`;
					filters.push(`[${chain}][${labels[index]}]concat=n=2:v=1:a=0,fps=${plan.video.fps},settb=AVTB[${output}]`);
					chain = output;
					continue;
				}""")
p.write_text(x)
p=s/paths[1];x=p.read_text();x+='''

describe.skipIf(!ffmpegAvailable)('fractional hard cuts on actual exported pixels', () => {
	it.each([false,true])('keeps both finite24fps clips visible with mixed dissolve=%s', async (mixed) => {
		const dir=mkdtempSync(join(root,'fractional-cut-'));
		const master=join(dir,'master.wav');
		let result=spawnSync('ffmpeg',['-v','error','-f','lavfi','-i','sine=frequency=330:sample_rate=48000','-t','11','-ac','2',master]);
		if(result.status!==0)throw Error(result.stderr.toString());
		const videos=['red','blue'].map(color=>{
			const path=join(dir,color+'.mp4');
			const created=spawnSync('ffmpeg',['-v','error','-f','lavfi','-i',`color=c=${color}:s=320x180:r=24`,'-frames:v','121','-c:v','libx264','-pix_fmt','yuv420p',path]);
			if(created.status!==0)throw Error(created.stderr.toString());return path;
		});
		const boundary=121/24;
		const draft=timingFixture([]);
		draft.audio.normalize=false;
		draft.audio.sources[0]={...draft.audio.sources[0],filePath:master,sha256:sha256(master),byteLength:statSync(master).size,durationSeconds:11,sampleRate:48000};
		draft.tracks[0].endSeconds=11;
		draft.visual!.regions=[
			{...coloredRegion('A',0,boundary,videos[0]),sourceDurationSeconds:boundary,loop:false},
			{...coloredRegion('B',boundary,2*boundary,videos[1]),sourceDurationSeconds:boundary,loop:false,
				...(mixed?{transitionToNext:{type:'fade' as const,durationSeconds:0.4,align:'end' as const}}:{})},
			mixed?coloredRegion('C',2*boundary,11,videos[0]):{id:'tail',kind:'color' as const,startSeconds:2*boundary,endSeconds:11,card:'none' as const,inSeconds:0,fit:'cover' as const,loop:false}
		];
		const artifact=await renderNativeDjMix(compileDjMixRenderPlan(draft,{mixId:'fractional-cut-'+mixed}),{artifactRoot:artifacts,sourceRoots:[root],fontFile,timeoutMs:60000});
		result=spawnSync('ffmpeg',['-v','error','-i',artifact.outputPath,'-vf','scale=1:1','-f','rawvideo','-pix_fmt','rgb24','-']);
		expect(result.status).toBe(0);
		const pixels=result.stdout;
		expect(pixels.length/3).toBe(330);
		const ratio=(frame:number)=>pixels[frame*3+2]/Math.max(1,pixels[frame*3]+pixels[frame*3+2]);
		// round(121/24*30)=151; every pre-cut frame is red, every blue hold frame is blue.
		for(let frame=0;frame<151;frame++)expect(ratio(frame)).toBeLessThan(0.02);
		for(let frame=151;frame<(mixed?289:303);frame++)expect(ratio(frame)).toBeGreaterThan(0.98);
		if(mixed){
			// End-aligned .4s dissolve: midpoint at10.083333-.2 => frame297.
			expect(Math.abs(ratio(297)-0.5)).toBeLessThan(0.12);
			for(let frame=303;frame<330;frame++)expect(ratio(frame)).toBeLessThan(0.02);
		}else{
			for(let frame=303;frame<330;frame++){
				expect(pixels[frame*3]).toBeLessThan(35);expect(pixels[frame*3+2]).toBeLessThan(60);
			}
		}
		expect(artifact.durationSeconds).toBeCloseTo(11,2);
		const request=JSON.parse(readFileSync(join(artifact.outputPath,'..','render-request.json'),'utf8'));
		expect(request.rendererVersion).toBe(4);
		expect(readFileSync(join(artifact.outputPath,'..','filters.txt'),'utf8')).not.toContain('duration=0.001');
	},60000);
});
''';p.write_text(x)
