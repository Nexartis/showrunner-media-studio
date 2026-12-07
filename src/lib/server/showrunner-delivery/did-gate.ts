// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
/**
 * The delivery DID gate: generate, persist and verify the video DID binding for
 * the exact artifact bytes before any Showrunner transport.
 *
 * The binding is generated at the moment the artifact sha256 is known (render
 * finalize or delivery), keyed by that digest. A missing record is created; an
 * existing record is never trusted — it is re-verified against the artifact
 * digest, the compiled split sheet and the draft revision. Drift refuses before
 * a network call, so an upload can never carry bytes the DID document does not
 * describe.
 */

import { dirname } from 'node:path';

import {
	buildVideoDidBindingRecord,
	computeVideoBindingDigest,
	provisionalCreatorDid,
	splitAllocationSignature,
	verifyVideoDidBindingRecord,
	VideoDidBindingError,
	type VideoDidBindingRecord,
	type VideoDidSplits
} from '../../did/video-did-binding.ts';
import {
	readVideoDidBindingRecord,
	videoDidBindingRecordPath,
	writeVideoDidBindingRecord
} from '../../did/video-did-binding-store.ts';
import { compileRegistrySharesFile } from '../../dj-mix/split-sheet-export.ts';
import type { DeliverableSplitSheet } from '../../dj-mix/split-sheet-export.ts';

export interface DeliveryVideoBindingInput {
	artifactPath: string;
	artifactSha256: string;
	projectId: string;
	revision: number;
	splitSheet: DeliverableSplitSheet;
	label?: string;
	contentDid?: string | null;
	creatorDid?: string | null;
	mediaDid?: string | null;
	/** Source/analysis digests the artifact was composed from. */
	sourceSha256s?: string[];
	/** Defaults to the artifact's own directory (durable next to the render). */
	artifactRoot?: string;
	now?: () => Date;
}

export interface DeliveryVideoBindingResult {
	record: VideoDidBindingRecord;
	path: string;
	effect: 'created' | 'updated' | 'noop';
	state: 'pending' | 'bound';
	digest: string;
}

/** Map the compiled split sheet to the binding allocation set (one Hamilton pass). */
export function splitSheetToBindingSplits(sheet: DeliverableSplitSheet): VideoDidSplits {
	const registry = compileRegistrySharesFile(sheet);
	return {
		totalPercent: registry.totalIntegerShares === 0 ? 0 : sheet.totalPercent,
		totalIntegerShares: registry.totalIntegerShares,
		allocations: registry.shares.map((share) => ({
			creatorDid: share.creatorDid?.trim() || provisionalCreatorDid(share.creatorName),
			creatorName: share.creatorName,
			roles: share.roles,
			integerShare: share.integerShare,
			percent: share.percentage
		}))
	};
}

/**
 * Ensure the artifact has a persisted, verified binding. Returns the record and
 * its write effect; throws `VideoDidBindingError` with classified refusals.
 */
export async function ensureVideoBinding(
	input: DeliveryVideoBindingInput
): Promise<DeliveryVideoBindingResult> {
	const artifactRoot = input.artifactRoot ?? dirname(input.artifactPath);
	const expected = splitSheetToBindingSplits(input.splitSheet);
	const now = input.now?.() ?? new Date();
	let record = await readVideoDidBindingRecord(artifactRoot, input.artifactSha256);
	let effect: DeliveryVideoBindingResult['effect'] = 'noop';
	let path = videoDidBindingRecordPath(artifactRoot, input.artifactSha256);

	if (!record) {
		record = await buildVideoDidBindingRecord({
			draftDid: `dj-sets:${input.projectId}:r${input.revision}`,
			sha256: input.artifactSha256,
			contentDid: input.contentDid ?? null,
			creatorDid: input.creatorDid ?? null,
			mediaDid: input.mediaDid ?? null,
			title: input.splitSheet.title,
			artist: input.splitSheet.artist,
			...(input.label === undefined ? {} : { label: input.label }),
			durationSeconds: input.splitSheet.durationSeconds,
			revision: input.revision,
			boundAt: now.toISOString(),
			provenance: {
				pipeline: 'dj-sets',
				source: 'render',
				generatedBy: 'media-studio',
				generatedAt: now.toISOString(),
				analysisSha256: input.artifactSha256,
				...(input.sourceSha256s && input.sourceSha256s.length > 0
					? { sourceSha256s: input.sourceSha256s }
					: {})
			},
			allocations: expected.allocations
		});
		const written = await writeVideoDidBindingRecord({ artifactRoot, record });
		effect = written.effect === 'noop' ? 'created' : written.effect;
		path = written.path;
	} else if (record.bindingState === 'pending' && input.contentDid && input.creatorDid) {
		// Verify the evidence of the pending record first, then rebind identity as
		// a revision bump (never an in-place edit of the same revision).
		const pendingRefusals = await verifyVideoDidBindingRecord(record, {
			sha256: input.artifactSha256,
			revision: input.revision,
			splits: expected
		});
		if (pendingRefusals.length > 0) throw new VideoDidBindingError(pendingRefusals);
		const rebound = await buildVideoDidBindingRecord({
			draftDid: record.subject.draftDid,
			sha256: record.subject.sha256,
			contentDid: input.contentDid,
			creatorDid: input.creatorDid,
			mediaDid: input.mediaDid ?? record.subject.mediaDid ?? null,
			title: record.binding.title,
			artist: record.binding.artist,
			...(record.binding.label === undefined ? {} : { label: record.binding.label }),
			durationSeconds: record.binding.durationSeconds,
			revision: record.binding.revision + 1,
			boundAt: now.toISOString(),
			provenance: record.binding.provenance,
			splitSheetDid: record.binding.splits.splitSheetDid ?? null,
			allocations: record.binding.splits.allocations
		});
		const written = await writeVideoDidBindingRecord({ artifactRoot, record: rebound });
		record = rebound;
		effect = written.effect;
		path = written.path;
	}

	const refusals = await verifyVideoDidBindingRecord(record, {
		sha256: input.artifactSha256,
		revision: input.revision,
		splits: expected,
		...(input.contentDid ? { contentDid: input.contentDid } : {}),
		...(input.creatorDid ? { creatorDid: input.creatorDid } : {})
	});
	if (refusals.length > 0) throw new VideoDidBindingError(refusals);

	const digest = await computeVideoBindingDigest(record.binding);
	if (digest !== record.bindingDigest) {
		throw new VideoDidBindingError({
			code: 'did_doc_digest_mismatch',
			message: 'The delivery binding digest does not match its bytes'
		});
	}

	return {
		record,
		path,
		effect,
		state: record.bindingState,
		digest: record.bindingDigest
	};
}

/** The split signature, exposed for callers that want to compare sheets. */
export function deliverySplitSignature(sheet: DeliverableSplitSheet): string {
	return splitAllocationSignature(splitSheetToBindingSplits(sheet));
}
