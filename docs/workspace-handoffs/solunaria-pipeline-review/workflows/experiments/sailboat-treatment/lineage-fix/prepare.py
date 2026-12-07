from pathlib import Path
import hashlib,json
repo=Path('/path/to/solunaria-workspace/musicvideoshow-media-studio');stage=Path(__file__).parent
paths=['src/lib/dj-mix/provenance.ts','src/lib/server/dj-mix-provenance.ts','tests/unit/dj-mix-provenance.test.ts']
base={p:hashlib.sha256((repo/p).read_bytes()).hexdigest() for p in paths}
for p in paths:
 q=stage/p;q.parent.mkdir(parents=True,exist_ok=True);q.write_bytes((repo/p).read_bytes())
(stage/'base.json').write_text(json.dumps(base))
p=stage/paths[0];s=p.read_text().replace('parentSha256: hash,','parentSha256: hash,\n\t\tparentProvenanceRefs: z.array(assetProvenanceRefSchema).max(32).optional(),');p.write_text(s)
p=stage/paths[1];s=p.read_text();a=s.index('\tfor (const region of regions)');b=s.index('\n\tconst result = {',a)
s=s[:a]+'''\tlet bytes = 0;
	async function visit(candidate: AssetProvenanceRef, outputSha256: string, depth: number) {
		const ref = assetProvenanceRefSchema.parse(candidate);
		if (depth > 32 || records.size >= 512)
			fail('dj_mix_provenance_export_too_large', 'Export lineage exceeds supported bounds.');
		if (ref.outputSha256 !== outputSha256)
			fail('dj_mix_provenance_region_mismatch', 'Provenance does not bind the referenced media bytes.');
		const prior = records.get(ref.id);
		const result = prior ?? await get(ref.id);
		if (
			result.ref.id !== ref.id || result.ref.sha256 !== ref.sha256 ||
			result.ref.outputSha256 !== ref.outputSha256 || result.ref.kind !== ref.kind ||
			djMixProvenanceDigest(result.record) !== ref.sha256 ||
			result.record.output.sha256 !== outputSha256 ||
			result.record.output.assetId !== 'asset-' + outputSha256 || result.record.kind !== ref.kind
		) fail('dj_mix_provenance_region_mismatch', 'Export provenance does not match its immutable reference.');
		if (prior) return;
		assetProvenanceRecordSchema.parse(result.record);
		bytes += Buffer.byteLength(JSON.stringify(result));
		if (bytes > 32_000_000)
			fail('dj_mix_provenance_export_too_large', 'Export provenance exceeds its supported size.');
		records.set(ref.id, result);
		if (result.record.kind === 'frame-extraction') {
			const parent = result.record.extraction;
			if (parent.parentAssetId !== 'asset-' + parent.parentSha256)
				fail('dj_mix_provenance_region_mismatch', 'Extraction parent identity does not match its bytes.');
			for (const origin of parent.parentProvenanceRefs ?? [])
				await visit(origin, parent.parentSha256, depth + 1);
		} else {
			// Only these typed media input edges carry lineage; arbitrary context prose is not authority.
			const input = result.record.generation.context.input as Record<string, unknown> | undefined;
			for (const key of ['seed', 'endSeed']) {
				const seed = input?.[key] as {id?: string; sha256?: string; provenanceRefs?: AssetProvenanceRef[]} | undefined;
				if (!seed?.provenanceRefs?.length) continue;
				if (!Array.isArray(seed.provenanceRefs) || seed.provenanceRefs.length > 32 ||
					!seed.sha256 || seed.id !== 'asset-' + seed.sha256)
					fail('dj_mix_provenance_region_mismatch', 'Seed lineage requires an exact admitted media identity.');
				for (const origin of seed.provenanceRefs) await visit(origin, seed.sha256, depth + 1);
			}
		}
	}
	for (const region of regions) {
		if (!region.provenanceRefs?.length) continue;
		if (!region.sha256)
			fail('dj_mix_provenance_region_mismatch', 'Region provenance requires exact source bytes.');
		for (const candidate of region.provenanceRefs) await visit(candidate, region.sha256, 0);
		bindings.push({regionId: region.id, outputSha256: region.sha256, refs: region.provenanceRefs});
	}'''+s[b:]
s=s.replace('parentSha256: input.parentSha256,','parentSha256: input.parentSha256,\n\t\t\t\tparentProvenanceRefs: await refsForAsset(parent),')
p.write_text(s)
p=stage/paths[2];s=p.read_text().replace('resolveDjMixProvenanceForExport\n','resolveDjMixProvenanceForExport,\n\tdjMixProvenanceDigest\n').replace('return { root, assets, output, seed, service, options, generation };','return { root, assets, asset, output, seed, service, options, generation };')
s += '''

describe('portable relay lineage closure', () => {
	it('exports a standalone child with its seed extraction and off-timeline parent generation', async () => {
		const f = fixture();
		const parent = await f.service.recordGeneration(f.generation);
		const frame = await f.service.recordFrameExtraction({assetId:f.seed.id, parentAssetId:f.output.id,
			parentSha256:f.output.sha256,frameIndex:5,timeSeconds:5/24,operationDigest:'c'.repeat(64),toolVersion:'fixture'});
		const child = f.asset('child-video', 'video');
		const childRef = await f.service.recordGeneration({...f.generation, assetId:child.id, jobId:'child',
			context:{...f.generation.context,input:{...f.generation.context.input,
				seed:{...f.seed,provenanceRefs:[frame]},endSeed:{...f.seed,provenanceRefs:[frame]}}}});
		const exported = await resolveDjMixProvenanceForExport([{id:'child',sha256:child.sha256,provenanceRefs:[childRef]}],f.service.get);
		expect(exported.records.map(x=>x.ref.id)).toEqual([childRef.id,frame.id,parent.id]);
		expect(exported.regions).toHaveLength(1);
		const extraction = exported.records[1].record;
		if(extraction.kind !== 'frame-extraction') throw Error('wrong kind');
		expect(extraction.extraction.parentProvenanceRefs).toEqual([parent]);
	});
	it('rejects a seed borrowing an unrelated output reference', async () => {
		const f=fixture(), parent=await f.service.recordGeneration(f.generation);
		const child=f.asset('child-video','video');
		const childRef=await f.service.recordGeneration({...f.generation,assetId:child.id,jobId:'child',
			context:{...f.generation.context,input:{seed:{id:f.seed.id,sha256:f.seed.sha256,provenanceRefs:[parent]}}}});
		await expect(resolveDjMixProvenanceForExport([{id:'child',sha256:child.sha256,provenanceRefs:[childRef]}],f.service.get))
			.rejects.toMatchObject({code:'dj_mix_provenance_region_mismatch'});
	});
	it('bounds lineage depth before fetching an excessive chain', async () => {
		const f=fixture(), base=await f.service.recordGeneration(f.generation), first=await f.service.get(base.id);
		const rows=new Map([[base.id,first]]);let tail=base;
		for(let i=0;i<34;i++){
			const record=structuredClone(first.record);
			if(record.kind!=='generation')throw Error('wrong kind');
			record.generation.jobId='chain-'+i;
			record.generation.context.input={seed:{id:f.output.id,sha256:f.output.sha256,provenanceRefs:[tail]}};
			const sha256=djMixProvenanceDigest(record);
			tail={...base,id:'prov-'+sha256,sha256};rows.set(tail.id,{ref:tail,record});
		}
		let reads=0;
		await expect(resolveDjMixProvenanceForExport([{id:'deep',sha256:f.output.sha256,provenanceRefs:[tail]}],async id=>{reads++;return rows.get(id)!;}))
			.rejects.toMatchObject({code:'dj_mix_provenance_export_too_large'});
		expect(reads).toBe(33);
	});
});
''';p.write_text(s)
