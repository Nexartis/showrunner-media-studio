// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import {
	assetProvenanceRecordSchema,
	assetProvenanceRefSchema,
	type AssetProvenanceRecord,
	type AssetProvenanceRef,
	type GenerationProvenanceInput,
	type FrameExtractionProvenanceInput,
	type EditorialMotionProvenanceInput
} from '../dj-mix/provenance';
import type { DjMixImportedAsset } from './dj-mix-import';

const MAX_BYTES = 2_000_000;
export class DjMixProvenanceError extends Error {
	constructor(
		readonly code: string,
		message: string,
		readonly status = 409
	) {
		super(message);
	}
}

/** Portable export evidence, resolved from admitted media rather than arbitrary paths. */
export async function resolveDjMixProvenanceForExport(
	regions: ReadonlyArray<{ id: string; sha256?: string; provenanceRefs?: AssetProvenanceRef[] }>,
	get: (id: string) => Promise<{ ref: AssetProvenanceRef; record: AssetProvenanceRecord }>
) {
	const records = new Map<string, { ref: AssetProvenanceRef; record: AssetProvenanceRecord }>();
	const bindings: Array<{ regionId: string; outputSha256: string; refs: AssetProvenanceRef[] }> =
		[];
	let bytes = 0;
	async function visit(candidate: AssetProvenanceRef, outputSha256: string, depth: number) {
		const ref = assetProvenanceRefSchema.parse(candidate);
		if (depth > 32 || records.size >= 512)
			fail('dj_mix_provenance_export_too_large', 'Export lineage exceeds supported bounds.');
		if (ref.outputSha256 !== outputSha256)
			fail(
				'dj_mix_provenance_region_mismatch',
				'Provenance does not bind the referenced media bytes.'
			);
		const prior = records.get(ref.id);
		const result = prior ?? (await get(ref.id));
		if (
			result.ref.id !== ref.id ||
			result.ref.sha256 !== ref.sha256 ||
			result.ref.outputSha256 !== ref.outputSha256 ||
			result.ref.kind !== ref.kind ||
			djMixProvenanceDigest(result.record) !== ref.sha256 ||
			result.record.output.sha256 !== outputSha256 ||
			result.record.output.assetId !== 'asset-' + outputSha256 ||
			result.record.kind !== ref.kind
		)
			fail(
				'dj_mix_provenance_region_mismatch',
				'Export provenance does not match its immutable reference.'
			);
		if (prior) return;
		assetProvenanceRecordSchema.parse(result.record);
		bytes += Buffer.byteLength(JSON.stringify(result));
		if (bytes > 32_000_000)
			fail('dj_mix_provenance_export_too_large', 'Export provenance exceeds its supported size.');
		records.set(ref.id, result);
		if (result.record.kind === 'frame-extraction') {
			const parent = result.record.extraction;
			if (parent.parentAssetId !== 'asset-' + parent.parentSha256)
				fail(
					'dj_mix_provenance_region_mismatch',
					'Extraction parent identity does not match its bytes.'
				);
			for (const origin of parent.parentProvenanceRefs ?? [])
				await visit(origin, parent.parentSha256, depth + 1);
		} else if (result.record.kind === 'editorial-motion') {
			const parent = result.record.motion;
			if (parent.parentAssetId !== 'asset-' + parent.parentSha256)
				fail(
					'dj_mix_provenance_region_mismatch',
					'Motion parent identity does not match its bytes.'
				);
			for (const origin of parent.parentProvenanceRefs ?? [])
				await visit(origin, parent.parentSha256, depth + 1);
		} else {
			// Only these typed media input edges carry lineage; arbitrary context prose is not authority.
			const input = result.record.generation.context.input as Record<string, unknown> | undefined;
			for (const key of ['seed', 'endSeed']) {
				const seed = input?.[key] as
					{ id?: string; sha256?: string; provenanceRefs?: AssetProvenanceRef[] } | undefined;
				if (!seed?.provenanceRefs?.length) continue;
				if (
					!Array.isArray(seed.provenanceRefs) ||
					seed.provenanceRefs.length > 32 ||
					!seed.sha256 ||
					seed.id !== 'asset-' + seed.sha256
				)
					fail(
						'dj_mix_provenance_region_mismatch',
						'Seed lineage requires an exact admitted media identity.'
					);
				for (const origin of seed.provenanceRefs) await visit(origin, seed.sha256, depth + 1);
			}
		}
	}
	for (const region of regions) {
		if (!region.provenanceRefs?.length) continue;
		if (!region.sha256)
			fail('dj_mix_provenance_region_mismatch', 'Region provenance requires exact source bytes.');
		for (const candidate of region.provenanceRefs) await visit(candidate, region.sha256, 0);
		bindings.push({
			regionId: region.id,
			outputSha256: region.sha256,
			refs: region.provenanceRefs
		});
	}
	const result = {
		schema: 'aimvs-dj-mix-provenance-export/v1' as const,
		regions: bindings,
		records: [...records.values()]
	};
	if (Buffer.byteLength(JSON.stringify(result)) > 32_000_000)
		fail('dj_mix_provenance_export_too_large', 'Export provenance exceeds its supported size.');
	return result;
}

function fail(code: string, message: string, status = 409): never {
	throw new DjMixProvenanceError(code, message, status);
}
function canonical(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonical);
	if (value && typeof value === 'object')
		return Object.fromEntries(
			Object.entries(value)
				.filter(([, v]) => v !== undefined)
				.sort(([a], [b]) => a.localeCompare(b))
				.map(([k, v]) => [k, canonical(v)])
		);
	return value;
}
export function djMixProvenanceDigest(value: unknown): string {
	return createHash('sha256')
		.update(JSON.stringify(canonical(value)))
		.digest('hex');
}
function portableContext(value: unknown, paths: string[], path = 'context', depth = 0): unknown {
	if (depth > 64)
		fail('dj_mix_provenance_invalid', 'Context nesting exceeds supported bounds.', 400);
	if (Array.isArray(value))
		return value.map((v, i) => portableContext(v, paths, path + '.' + i, depth + 1));
	if (value && typeof value === 'object')
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => {
				if (
					/(?:api.?key|authorization|credential|password|access.?token|secret|^token$|^filePath$|^sourcePath$|^privateLocator$)/i.test(
						key
					)
				) {
					paths.push(path + '.' + key);
					return [key, '[redacted]'];
				}
				return [key, portableContext(item, paths, path + '.' + key, depth + 1)];
			})
		);
	return value;
}
export function createDjMixProvenanceService(options: {
	artifactRoot: string;
	tenantRef: string;
	verifyAsset(id: string): Promise<DjMixImportedAsset>;
}) {
	const root = join(
		resolve(options.artifactRoot),
		'dj-mix-provenance',
		createHash('sha256').update(options.tenantRef).digest('hex')
	);
	const records = join(root, 'records');
	const index = join(root, 'assets');
	async function safeRead(path: string): Promise<string> {
		try {
			const info = await lstat(path);
			if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_BYTES)
				fail(
					'dj_mix_provenance_integrity_failed',
					'Provenance record is not a supported immutable file.'
				);
			const rel = relative(await realpath(root), await realpath(path));
			if (rel.startsWith('..') || rel.startsWith('/'))
				fail('dj_mix_provenance_integrity_failed', 'Provenance is outside its custody root.');
			return await readFile(path, 'utf8');
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT')
				fail('dj_mix_provenance_not_found', 'Provenance record not found.', 404);
			throw error;
		}
	}
	async function immutable(path: string, text: string) {
		await mkdir(join(path, '..'), { recursive: true, mode: 0o700 });
		try {
			await writeFile(path, text, { flag: 'wx', mode: 0o400 });
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
		}
		if ((await safeRead(path)) !== text)
			fail('dj_mix_provenance_integrity_failed', 'Immutable provenance bytes conflict.');
	}
	async function checkedAsset(id: string) {
		if (!/^asset-[a-f0-9]{64}$/.test(id))
			fail('dj_mix_provenance_asset_invalid', 'Choose an admitted asset.', 400);
		const asset = await options.verifyAsset(id);
		const info = await lstat(asset.filePath);
		if (!info.isFile() || info.isSymbolicLink() || info.size !== asset.byteLength)
			fail('dj_mix_provenance_asset_changed', 'Referenced media is missing or changed.');
		const digest = createHash('sha256');
		for await (const chunk of createReadStream(asset.filePath)) digest.update(chunk);
		if (digest.digest('hex') !== asset.sha256 || asset.id !== 'asset-' + asset.sha256)
			fail('dj_mix_provenance_asset_changed', 'Referenced media bytes do not match custody.');
		return asset;
	}
	async function load(id: string) {
		if (!/^prov-[a-f0-9]{64}$/.test(id))
			fail('dj_mix_provenance_not_found', 'Provenance record not found.', 404);
		let record: AssetProvenanceRecord;
		try {
			record = assetProvenanceRecordSchema.parse(
				JSON.parse(await safeRead(join(records, id + '.json')))
			);
		} catch (error) {
			if (error instanceof DjMixProvenanceError) throw error;
			fail('dj_mix_provenance_integrity_failed', 'Provenance record is invalid.');
		}
		const digest = djMixProvenanceDigest(record);
		if (id !== 'prov-' + digest)
			fail('dj_mix_provenance_integrity_failed', 'Provenance digest does not match its identity.');
		const ref: AssetProvenanceRef = {
			id,
			sha256: digest,
			outputSha256: record.output.sha256,
			kind: record.kind
		};
		return { ref, record };
	}
	async function save(value: AssetProvenanceRecord) {
		const record = assetProvenanceRecordSchema.parse(value);
		const text = JSON.stringify(canonical(record));
		if (Buffer.byteLength(text) > MAX_BYTES)
			fail('dj_mix_provenance_too_large', 'Generation context exceeds its supported size.', 400);
		const sha256 = djMixProvenanceDigest(record);
		const ref: AssetProvenanceRef = {
			id: 'prov-' + sha256,
			sha256,
			outputSha256: record.output.sha256,
			kind: record.kind
		};
		const refs = await refsForAsset({ id: record.output.assetId, sha256: record.output.sha256 });
		if (refs.length >= 32 && !refs.some((r) => r.id === ref.id))
			fail(
				'dj_mix_provenance_limit',
				'Asset already has the maximum number of provenance associations.'
			);
		await immutable(join(records, ref.id + '.json'), text);
		await immutable(join(index, record.output.sha256, ref.id + '.json'), JSON.stringify(ref));
		return ref;
	}
	async function refsForAsset(asset: {
		id: string;
		sha256: string;
	}): Promise<AssetProvenanceRef[]> {
		if (!/^asset-[a-f0-9]{64}$/.test(asset.id) || !/^[a-f0-9]{64}$/.test(asset.sha256))
			fail('dj_mix_provenance_asset_invalid', 'Asset identity is invalid.', 400);
		let files: string[];
		try {
			files = await readdir(join(index, asset.sha256));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
			throw error;
		}
		if (files.length > 32)
			fail('dj_mix_provenance_limit', 'Provenance association count exceeds supported bounds.');
		return Promise.all(
			files.sort().map(async (file) => {
				if (!/^prov-[a-f0-9]{64}\.json$/.test(file))
					fail('dj_mix_provenance_integrity_failed', 'Unexpected provenance association file.');
				let ref: AssetProvenanceRef;
				try {
					ref = assetProvenanceRefSchema.parse(
						JSON.parse(await safeRead(join(index, asset.sha256, file)))
					);
				} catch (error) {
					if (error instanceof DjMixProvenanceError) throw error;
					fail('dj_mix_provenance_integrity_failed', 'Invalid provenance association.');
				}
				const stored = await load(ref.id);
				if (
					file !== ref.id + '.json' ||
					JSON.stringify(stored.ref) !== JSON.stringify(ref) ||
					stored.record.output.assetId !== asset.id ||
					ref.outputSha256 !== asset.sha256
				)
					fail(
						'dj_mix_provenance_integrity_failed',
						'Provenance association does not bind this asset.'
					);
				return ref;
			})
		);
	}
	return {
		refsForAsset,
		async get(id: string) {
			const result = await load(id);
			const asset = await checkedAsset(result.record.output.assetId);
			if (
				asset.sha256 !== result.ref.outputSha256 ||
				asset.byteLength !== result.record.output.byteLength
			)
				fail('dj_mix_provenance_asset_changed', 'Provenance output differs from admitted media.');
			if (result.record.kind === 'frame-extraction') {
				const parent = await checkedAsset(result.record.extraction.parentAssetId);
				if (parent.sha256 !== result.record.extraction.parentSha256)
					fail('dj_mix_provenance_asset_changed', 'Continuation parent bytes changed.');
			}
			if (result.record.kind === 'editorial-motion') {
				const parent = await checkedAsset(result.record.motion.parentAssetId);
				if (parent.sha256 !== result.record.motion.parentSha256)
					fail('dj_mix_provenance_asset_changed', 'Motion parent bytes changed.');
			}
			return result;
		},
		async recordEditorialMotion(input: EditorialMotionProvenanceInput) {
			const asset = await checkedAsset(input.assetId),
				parent = await checkedAsset(input.parentAssetId);
			if (
				asset.kind !== 'video' ||
				parent.kind !== 'image' ||
				parent.sha256 !== input.parentSha256 ||
				asset.width !== input.width ||
				asset.height !== input.height ||
				asset.sourceDurationSeconds === undefined ||
				Math.abs(asset.sourceDurationSeconds - input.frames / input.fps) > 1 / input.fps
			)
				fail(
					'dj_mix_provenance_parent_invalid',
					'Editorial motion requires an admitted video and matching still image parent.',
					400
				);
			const { assetId, ...motion } = input;
			return save({
				schema: 'aimvs-dj-mix-provenance/v1',
				kind: 'editorial-motion',
				output: { assetId, sha256: asset.sha256, byteLength: asset.byteLength },
				motion: { ...motion, parentProvenanceRefs: await refsForAsset(parent) }
			});
		},
		async recordGeneration(input: GenerationProvenanceInput) {
			const asset = await checkedAsset(input.assetId);
			const compiled = input.context.compiled as Record<string, unknown>;
			if (
				!compiled ||
				compiled.digest !== input.compiledDigest ||
				compiled.projectId !== input.projectId ||
				compiled.revision !== input.revision ||
				compiled.trackId !== input.trackId ||
				compiled.workflowId !== input.workflowId ||
				compiled.workflowVersion !== input.workflowVersion ||
				compiled.workflowSha256 !== input.workflowSha256
			)
				fail(
					'dj_mix_provenance_context_mismatch',
					'Generation context does not match the compiled job.',
					400
				);
			const redactedPaths: string[] = [];
			const context = portableContext(input.context, redactedPaths) as Record<string, unknown>;
			const generation = {
				jobId: input.jobId,
				providerJobId: input.providerJobId,
				projectId: input.projectId,
				revision: input.revision,
				trackId: input.trackId,
				compiledDigest: input.compiledDigest,
				workflowId: input.workflowId,
				workflowVersion: input.workflowVersion,
				workflowSha256: input.workflowSha256
			};
			return save({
				schema: 'aimvs-dj-mix-provenance/v1',
				kind: 'generation',
				output: { assetId: asset.id, sha256: asset.sha256, byteLength: asset.byteLength },
				generation: { ...generation, provider: 'comfy', context, redactedPaths }
			});
		},
		async recordFrameExtraction(input: FrameExtractionProvenanceInput) {
			const asset = await checkedAsset(input.assetId),
				parent = await checkedAsset(input.parentAssetId);
			if (
				asset.kind !== 'image' ||
				parent.kind !== 'video' ||
				parent.sha256 !== input.parentSha256 ||
				parent.sourceDurationSeconds === undefined ||
				input.timeSeconds > parent.sourceDurationSeconds
			)
				fail(
					'dj_mix_provenance_parent_invalid',
					'Frame extraction requires an admitted image and matching video parent/time.',
					400
				);
			const extraction = {
				parentAssetId: input.parentAssetId,
				parentSha256: input.parentSha256,
				parentProvenanceRefs: await refsForAsset(parent),
				frameIndex: input.frameIndex,
				timeSeconds: input.timeSeconds,
				fps: input.fps,
				operationDigest: input.operationDigest,
				toolVersion: input.toolVersion
			};
			return save({
				schema: 'aimvs-dj-mix-provenance/v1',
				kind: 'frame-extraction',
				output: { assetId: asset.id, sha256: asset.sha256, byteLength: asset.byteLength },
				extraction
			});
		}
	};
}
