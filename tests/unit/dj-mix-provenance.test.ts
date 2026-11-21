// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash } from 'node:crypto';
import {
	mkdtempSync,
	writeFileSync,
	readFileSync,
	chmodSync,
	rmSync,
	unlinkSync,
	symlinkSync
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import {
	createDjMixProvenanceService,
	resolveDjMixProvenanceForExport,
	djMixProvenanceDigest
} from '../../src/lib/server/dj-mix-provenance';
import { normalizeLibraryTrack } from '../../src/lib/server/library-connector';
import { libraryTrackRefSchema } from '../../src/lib/dj-mix/visual-recipe';
import type { DjMixImportedAsset } from '../../src/lib/server/dj-mix-import';
const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
function fixture() {
	const root = mkdtempSync(join(tmpdir(), 'dj-prov-'));
	roots.push(root);
	const assets = new Map<string, DjMixImportedAsset>();
	function asset(bytes: string, kind: 'image' | 'video') {
		const sha256 = hash(bytes),
			filePath = join(root, sha256);
		writeFileSync(filePath, bytes);
		const value: DjMixImportedAsset = {
			id: 'asset-' + sha256,
			label: kind,
			kind,
			filePath,
			sha256,
			byteLength: Buffer.byteLength(bytes),
			width: 32,
			height: 32,
			...(kind === 'video' ? { sourceDurationSeconds: 10 } : {})
		};
		assets.set(value.id, value);
		return value;
	}
	const output = asset('generated-video', 'video'),
		seed = asset('seed-image', 'image');
	const options = {
		artifactRoot: root,
		tenantRef: 'owner',
		verifyAsset: async (id: string) => {
			const value = assets.get(id);
			if (!value) throw Error('not admitted');
			return value;
		}
	};
	const service = createDjMixProvenanceService(options);
	const fields = {
		jobId: 'job-one',
		projectId: 'project',
		revision: 3,
		trackId: 'track-one',
		compiledDigest: 'a'.repeat(64),
		workflowId: 'workflow',
		workflowVersion: '1',
		workflowSha256: 'b'.repeat(64)
	};
	const generation = {
		assetId: output.id,
		...fields,
		context: {
			compiled: { ...fields, digest: fields.compiledDigest },
			input: {
				resolvedRecipe: {
					prompt: 'Original music {{literal}}',
					lyrics: 'Line one\nLúna 🌙',
					generationProvenance: { provider: 'music', apiKey: 'never-export' }
				},
				seed: { id: seed.id, sha256: seed.sha256, filePath: seed.filePath }
			},
			workflowGraph: { node: { inputs: { model: 'pinned-model' } } }
		}
	};
	return { root, assets, asset, output, seed, service, options, generation };
}
describe('DJ immutable provenance custody', () => {
	it('freezes portable source context and resolves only hash-bound admitted output', async () => {
		const f = fixture();
		const ref = await f.service.recordGeneration(f.generation);
		const result = await f.service.get(ref.id);
		expect(result.ref).toEqual(ref);
		expect(ref.outputSha256).toBe(f.output.sha256);
		expect(JSON.stringify(result)).toContain('Lúna 🌙');
		expect(JSON.stringify(result)).toContain('Original music {{literal}}');
		expect(JSON.stringify(result)).not.toContain('never-export');
		expect(JSON.stringify(result)).not.toContain(f.seed.filePath);
		if (result.record.kind !== 'generation') throw Error('wrong kind');
		expect(result.record.generation.redactedPaths).toHaveLength(2);
		expect(result.record.generation.workflowSha256).toBe(f.generation.workflowSha256);
	});
	it('replays idempotently and retains several origins for identical media bytes', async () => {
		const f = fixture();
		const first = await f.service.recordGeneration(f.generation);
		expect(await f.service.recordGeneration(f.generation)).toEqual(first);
		await f.service.recordGeneration({ ...f.generation, jobId: 'job-two' });
		const restarted = createDjMixProvenanceService(f.options);
		expect(await restarted.refsForAsset(f.output)).toHaveLength(2);
		expect((await restarted.get(first.id)).ref).toEqual(first);
	});
	it('refuses context from another revision before creating an association', async () => {
		const f = fixture();
		await expect(
			f.service.recordGeneration({ ...f.generation, revision: 4 })
		).rejects.toMatchObject({ code: 'dj_mix_provenance_context_mismatch' });
		expect(await f.service.refsForAsset(f.output)).toEqual([]);
	});
	it('rejects tampered records and symlinks rather than following arbitrary paths', async () => {
		const f = fixture();
		const ref = await f.service.recordGeneration(f.generation);
		const path = join(f.root, 'dj-mix-provenance', hash('owner'), 'records', ref.id + '.json');
		const original = readFileSync(path, 'utf8');
		chmodSync(path, 0o600);
		writeFileSync(path, original.replace('pinned-model', 'changed-model'));
		await expect(f.service.get(ref.id)).rejects.toMatchObject({
			code: 'dj_mix_provenance_integrity_failed'
		});
		unlinkSync(path);
		symlinkSync(f.output.filePath, path);
		await expect(f.service.get(ref.id)).rejects.toMatchObject({
			code: 'dj_mix_provenance_integrity_failed'
		});
		await expect(f.service.get('../../private')).rejects.toMatchObject({
			code: 'dj_mix_provenance_not_found'
		});
	});
	it('detects same-length byte changes and refuses cross-tenant provenance', async () => {
		const f = fixture();
		const ref = await f.service.recordGeneration(f.generation);
		const other = createDjMixProvenanceService({ ...f.options, tenantRef: 'other' });
		await expect(other.get(ref.id)).rejects.toMatchObject({ code: 'dj_mix_provenance_not_found' });
		writeFileSync(f.output.filePath, 'xxxxxxxxxxxxxxx');
		await expect(f.service.get(ref.id)).rejects.toMatchObject({
			code: 'dj_mix_provenance_asset_changed'
		});
	});
	it('records actual frame extraction parent identity/index/PTS and rejects mismatched parent', async () => {
		const f = fixture();
		const input = {
			assetId: f.seed.id,
			parentAssetId: f.output.id,
			parentSha256: f.output.sha256,
			frameIndex: 5,
			timeSeconds: 5 / 24,
			fps: 24,
			operationDigest: 'c'.repeat(64),
			toolVersion: 'ffmpeg fixture'
		};
		const ref = await f.service.recordFrameExtraction(input),
			result = await f.service.get(ref.id);
		expect(result.record.kind).toBe('frame-extraction');
		if (result.record.kind !== 'frame-extraction') throw Error('wrong kind');
		expect(result.record.extraction).toMatchObject({
			frameIndex: 5,
			timeSeconds: 5 / 24,
			parentSha256: f.output.sha256
		});
		await expect(
			f.service.recordFrameExtraction({ ...input, parentSha256: 'd'.repeat(64) })
		).rejects.toMatchObject({ code: 'dj_mix_provenance_parent_invalid' });
		await expect(
			f.service.recordFrameExtraction({ ...input, timeSeconds: 11 })
		).rejects.toMatchObject({ code: 'dj_mix_provenance_parent_invalid' });
	});
	it('exports immutable context for exact region hashes and rejects borrowed references', async () => {
		const f = fixture();
		const ref = await f.service.recordGeneration(f.generation);
		const regions = [
			{ id: 'one', sha256: f.output.sha256, provenanceRefs: [ref] },
			{ id: 'two', sha256: f.output.sha256, provenanceRefs: [ref] }
		];
		const exported = await resolveDjMixProvenanceForExport(regions, f.service.get);
		expect(exported.records).toHaveLength(1);
		expect(exported.regions).toHaveLength(2);
		expect(JSON.stringify(exported)).toContain('Lúna 🌙');
		await expect(
			resolveDjMixProvenanceForExport(
				[{ id: 'other', sha256: f.seed.sha256, provenanceRefs: [ref] }],
				f.service.get
			)
		).rejects.toMatchObject({ code: 'dj_mix_provenance_region_mismatch' });
	});
});
describe('provenance resolver integrity', () => {
	it('rejects a resolver returning altered context under an unchanged reference digest', async () => {
		const f = fixture();
		const ref = await f.service.recordGeneration(f.generation);
		const forged = await f.service.get(ref.id);
		if (forged.record.kind !== 'generation') throw Error('wrong kind');
		forged.record.generation.context = { tampered: true };
		await expect(
			resolveDjMixProvenanceForExport(
				[{ id: 'one', sha256: f.output.sha256, provenanceRefs: [ref] }],
				async () => forged
			)
		).rejects.toMatchObject({ code: 'dj_mix_provenance_region_mismatch' });
	});
});
describe('source-version musical context', () => {
	const raw = {
		id: 'song',
		revision: 2,
		title: 'Song',
		artist: 'Artist',
		genre: 'House',
		prompt: 'Source prompt',
		lyrics: 'Words',
		selectedVersionId: 'master',
		generationProvenance: { provider: 'music' },
		arrangementReview: { versionId: 'master', phrasesVerified: true, introBars: 16, outroBars: 32 },
		versions: [
			{ id: 'original', sha256: 'a'.repeat(64), audioAvailable: true },
			{
				id: 'master',
				sha256: 'b'.repeat(64),
				sourceVersionId: 'original',
				audioAvailable: true,
				settings: { normalize: false, apiKey: 'never-return' }
			}
		]
	};
	it('pins arrangement review and mastering lineage to the exact selected source hash', () => {
		const track = normalizeLibraryTrack(raw),
			context = track.reference!.snapshot.musicalContext!;
		expect(context).toMatchObject({
			versionId: 'master',
			sourceSha256: 'b'.repeat(64),
			arrangementReview: raw.arrangementReview,
			versionLineage: {
				sourceVersionId: 'original',
				settings: { normalize: false, apiKey: '[redacted]' }
			}
		});
		expect(track.redactedMetadataPaths).toContain('musicalContext.versionLineage.settings.apiKey');
		expect(JSON.stringify(track)).not.toContain('never-return');
	});
	it('never promotes a masters arrangement review onto an explicitly requested original', () => {
		const ref = normalizeLibraryTrack(raw, 'original').reference!;
		expect(ref.snapshot.musicalContext?.arrangementReview).toBeUndefined();
		expect(ref.snapshot.musicalContext?.warnings).toHaveLength(1);
		expect(ref.snapshot.musicalContext?.sourceSha256).toBe('a'.repeat(64));
		expect(
			libraryTrackRefSchema.safeParse({
				...ref,
				snapshot: {
					...ref.snapshot,
					musicalContext: { ...ref.snapshot.musicalContext, sourceSha256: 'b'.repeat(64) }
				}
			}).success
		).toBe(false);
	});
});

describe('portable relay lineage closure', () => {
	it('exports a standalone child with its seed extraction and off-timeline parent generation', async () => {
		const f = fixture();
		const parent = await f.service.recordGeneration(f.generation);
		const frame = await f.service.recordFrameExtraction({
			assetId: f.seed.id,
			parentAssetId: f.output.id,
			parentSha256: f.output.sha256,
			frameIndex: 5,
			timeSeconds: 5 / 24,
			operationDigest: 'c'.repeat(64),
			toolVersion: 'fixture'
		});
		const child = f.asset('child-video', 'video');
		const childRef = await f.service.recordGeneration({
			...f.generation,
			assetId: child.id,
			jobId: 'child',
			context: {
				...f.generation.context,
				input: {
					...f.generation.context.input,
					seed: { ...f.seed, provenanceRefs: [frame] },
					endSeed: { ...f.seed, provenanceRefs: [frame] }
				}
			}
		});
		const exported = await resolveDjMixProvenanceForExport(
			[{ id: 'child', sha256: child.sha256, provenanceRefs: [childRef] }],
			f.service.get
		);
		expect(exported.records.map((x) => x.ref.id)).toEqual([childRef.id, frame.id, parent.id]);
		expect(exported.regions).toHaveLength(1);
		const extraction = exported.records[1].record;
		if (extraction.kind !== 'frame-extraction') throw Error('wrong kind');
		expect(extraction.extraction.parentProvenanceRefs).toEqual([parent]);
	});
	it('rejects a seed borrowing an unrelated output reference', async () => {
		const f = fixture(),
			parent = await f.service.recordGeneration(f.generation);
		const child = f.asset('child-video', 'video');
		const childRef = await f.service.recordGeneration({
			...f.generation,
			assetId: child.id,
			jobId: 'child',
			context: {
				...f.generation.context,
				input: { seed: { id: f.seed.id, sha256: f.seed.sha256, provenanceRefs: [parent] } }
			}
		});
		await expect(
			resolveDjMixProvenanceForExport(
				[{ id: 'child', sha256: child.sha256, provenanceRefs: [childRef] }],
				f.service.get
			)
		).rejects.toMatchObject({ code: 'dj_mix_provenance_region_mismatch' });
	});
	it('bounds lineage depth before fetching an excessive chain', async () => {
		const f = fixture(),
			base = await f.service.recordGeneration(f.generation),
			first = await f.service.get(base.id);
		const rows = new Map([[base.id, first]]);
		let tail = base;
		for (let i = 0; i < 34; i++) {
			const record = structuredClone(first.record);
			if (record.kind !== 'generation') throw Error('wrong kind');
			record.generation.jobId = 'chain-' + i;
			record.generation.context.input = {
				seed: { id: f.output.id, sha256: f.output.sha256, provenanceRefs: [tail] }
			};
			const sha256 = djMixProvenanceDigest(record);
			tail = { ...base, id: 'prov-' + sha256, sha256 };
			rows.set(tail.id, { ref: tail, record });
		}
		let reads = 0;
		await expect(
			resolveDjMixProvenanceForExport(
				[{ id: 'deep', sha256: f.output.sha256, provenanceRefs: [tail] }],
				async (id) => {
					reads++;
					return rows.get(id)!;
				}
			)
		).rejects.toMatchObject({ code: 'dj_mix_provenance_export_too_large' });
		expect(reads).toBe(33);
	});
});
