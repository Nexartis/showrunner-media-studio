// SPDX-License-Identifier: MIT
import type {
	FixtureSubmission,
	IntakeBatchReceipt,
	IntakeLineage,
	IntakeProvenance,
	SourceCustodyEvidence
} from './contracts.ts';

const SOURCE_SYSTEMS = new Set<IntakeProvenance['sourceSystem']>([
	'showrunner',
	'upload',
	'watched-folder'
]);
const SAFE_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,511}$/u;
const SHA256_HEX = /^[a-f0-9]{64}$/u;
const SOURCE_MEDIA_TYPES = new Set<SourceCustodyEvidence['sourceMediaType']>([
	'video/mp4',
	'video/quicktime'
]);

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requiredIdentifier(value: unknown, error: string): string {
	if (typeof value !== 'string' || !SAFE_IDENTIFIER.test(value) || value.includes('..')) {
		throw new Error(error);
	}
	return value;
}

function optionalText(value: unknown, error: string): string | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== 'string' || !value.trim() || value.includes('\0')) throw new Error(error);
	return value.trim();
}

export function parseIntakeProvenance(value: unknown): IntakeProvenance {
	if (
		!isRecord(value) ||
		!SOURCE_SYSTEMS.has(value.sourceSystem as IntakeProvenance['sourceSystem'])
	) {
		throw new Error('intake_provenance_invalid');
	}
	const sourceUpdatedAt = optionalText(value.sourceUpdatedAt, 'intake_source_updated_at_invalid');
	if (!sourceUpdatedAt || !Number.isFinite(Date.parse(sourceUpdatedAt))) {
		throw new Error('intake_source_updated_at_invalid');
	}
	const siteDid = optionalText(value.siteDid, 'intake_site_did_invalid');
	const contentDid = optionalText(value.contentDid, 'intake_content_did_invalid');
	const mediaDid = optionalText(value.mediaDid, 'intake_media_did_invalid');
	const title = optionalText(value.title, 'intake_title_invalid');
	const creator = optionalText(value.creator, 'intake_creator_invalid');
	const platform = optionalText(value.platform, 'intake_platform_invalid');
	const handles = optionalText(value.handles, 'intake_handles_invalid');
	const sourceEvidenceFields = [
		value.sourceSha256,
		value.sourceByteLength,
		value.sourceMediaType,
		value.sourceFileName
	];
	const hasSourceEvidence = sourceEvidenceFields.some((item) => item !== undefined);
	if (
		hasSourceEvidence &&
		(typeof value.sourceSha256 !== 'string' ||
			!SHA256_HEX.test(value.sourceSha256) ||
			!Number.isSafeInteger(value.sourceByteLength) ||
			Number(value.sourceByteLength) <= 0 ||
			!SOURCE_MEDIA_TYPES.has(value.sourceMediaType as SourceCustodyEvidence['sourceMediaType']) ||
			typeof value.sourceFileName !== 'string' ||
			!value.sourceFileName.trim() ||
			value.sourceFileName.includes('\0') ||
			value.sourceFileName.includes('/') ||
			value.sourceFileName.includes('\\'))
	) {
		throw new Error('intake_source_custody_invalid');
	}
	return {
		sourceSystem: value.sourceSystem as IntakeProvenance['sourceSystem'],
		externalId: requiredIdentifier(value.externalId, 'intake_external_id_invalid'),
		idempotencyKey: requiredIdentifier(value.idempotencyKey, 'intake_idempotency_key_invalid'),
		sourceUpdatedAt,
		...(value.batchId === undefined
			? {}
			: { batchId: requiredIdentifier(value.batchId, 'intake_batch_id_invalid') }),
		...(siteDid ? { siteDid } : {}),
		...(contentDid ? { contentDid } : {}),
		...(mediaDid ? { mediaDid } : {}),
		...(title ? { title } : {}),
		...(creator ? { creator } : {}),
		...(platform ? { platform } : {}),
		...(handles ? { handles } : {}),
		...(hasSourceEvidence
			? {
					sourceSha256: value.sourceSha256 as string,
					sourceByteLength: Number(value.sourceByteLength),
					sourceMediaType: value.sourceMediaType as SourceCustodyEvidence['sourceMediaType'],
					sourceFileName: (value.sourceFileName as string).trim()
				}
			: {})
	};
}

export function sourceCustodyEvidence(
	provenance: IntakeProvenance
): SourceCustodyEvidence | undefined {
	if (!provenance.sourceSha256) return undefined;
	return {
		sourceSha256: provenance.sourceSha256,
		sourceByteLength: provenance.sourceByteLength!,
		sourceMediaType: provenance.sourceMediaType!,
		sourceFileName: provenance.sourceFileName!
	};
}

export function parseIntakeLineage(value: unknown): IntakeLineage {
	if (!isRecord(value) || !Number.isSafeInteger(value.version) || Number(value.version) < 1) {
		throw new Error('intake_lineage_invalid');
	}
	return {
		version: Number(value.version),
		...(value.reprocessOfJobId === undefined
			? {}
			: {
					reprocessOfJobId: requiredIdentifier(
						value.reprocessOfJobId,
						'intake_lineage_parent_invalid'
					)
				}),
		...(value.feedbackId === undefined
			? {}
			: { feedbackId: requiredIdentifier(value.feedbackId, 'intake_lineage_feedback_invalid') })
	};
}

export function canonicalIntakeJson(value: unknown): string {
	if (value === null || typeof value !== 'object') return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map(canonicalIntakeJson).join(',')}]`;
	return `{${Object.entries(value as Record<string, unknown>)
		.filter(([, item]) => item !== undefined)
		.sort(([left], [right]) => left.localeCompare(right))
		.map(([key, item]) => `${JSON.stringify(key)}:${canonicalIntakeJson(item)}`)
		.join(',')}}`;
}

export async function intakeSha256(value: unknown): Promise<string> {
	const digest = await crypto.subtle.digest(
		'SHA-256',
		new TextEncoder().encode(canonicalIntakeJson(value))
	);
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function fixtureSubmissionDigest(submission: FixtureSubmission): Promise<string> {
	const canonical = JSON.stringify({
		projectId: submission.projectId,
		briefRevision: submission.briefRevision,
		prompt: submission.prompt,
		output: {
			resolution: submission.output.resolution,
			aspectRatio: submission.output.aspectRatio,
			durationSeconds: submission.output.durationSeconds
		},
		finishing: submission.finishing,
		referencesRightsComplete: submission.referencesRightsComplete,
		spendApproval: submission.spendApproval
	});
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function fixtureSourceSubmissionDigest(
	submission: FixtureSubmission,
	evidence: SourceCustodyEvidence
): Promise<string> {
	return intakeSha256({
		schema: 'aimvs-media-source-spec/v1',
		fixtureSubmissionSha256: await fixtureSubmissionDigest(submission),
		source: {
			sourceSha256: evidence.sourceSha256,
			sourceByteLength: evidence.sourceByteLength,
			sourceMediaType: evidence.sourceMediaType,
			sourceFileName: evidence.sourceFileName
		}
	});
}

export async function deterministicIntakeJobId(provenance: IntakeProvenance): Promise<string> {
	const digest = await intakeSha256({
		sourceSystem: provenance.sourceSystem,
		idempotencyKey: provenance.idempotencyKey
	});
	return `fixture-intake-${digest.slice(0, 40)}`;
}

function provenanceIdentity(provenance: IntakeProvenance): Omit<IntakeProvenance, 'batchId'> {
	const identity = { ...provenance };
	delete identity.batchId;
	return identity;
}

export async function admitIntakeBatch<
	TJob extends {
		id: string;
		specDigest: string;
		intake?: IntakeProvenance;
		lineage?: IntakeLineage;
	}
>(input: {
	batchId: string;
	items: Array<{
		provenance: IntakeProvenance;
		specDigest: string;
		lineage?: IntakeLineage;
	}>;
	lookup(jobId: string): TJob | undefined;
	create(input: {
		jobId: string;
		provenance: IntakeProvenance;
		lineage: IntakeLineage;
		index: number;
	}): TJob;
	clock?: () => Date;
}): Promise<{ receipt: IntakeBatchReceipt; jobs: TJob[] }> {
	if (!SAFE_IDENTIFIER.test(input.batchId) || input.batchId.includes('..')) {
		throw new Error('intake_batch_id_invalid');
	}
	if (input.items.length < 1 || input.items.length > 100) {
		throw new Error('intake_batch_size_invalid');
	}
	const planned = await Promise.all(
		input.items.map(async (item, index) => ({
			...item,
			index,
			provenance: { ...parseIntakeProvenance(item.provenance), batchId: input.batchId },
			lineage: item.lineage ? parseIntakeLineage(item.lineage) : { version: 1 },
			jobId: await deterministicIntakeJobId(item.provenance)
		}))
	);
	const jobs: TJob[] = [];
	const duplicateJobIds: string[] = [];
	const returnedJobIds = new Set<string>();
	const seen = new Map<
		string,
		{ specDigest: string; provenance: IntakeProvenance; lineage: IntakeLineage }
	>();
	for (const item of planned) {
		const prior = seen.get(item.jobId);
		if (
			prior &&
			(prior.specDigest !== item.specDigest ||
				canonicalIntakeJson(provenanceIdentity(prior.provenance)) !==
					canonicalIntakeJson(provenanceIdentity(item.provenance)) ||
				canonicalIntakeJson(prior.lineage) !== canonicalIntakeJson(item.lineage))
		) {
			throw new Error('intake_idempotency_conflict');
		}
		seen.set(item.jobId, {
			specDigest: item.specDigest,
			provenance: item.provenance,
			lineage: item.lineage
		});
		const existing = input.lookup(item.jobId);
		if (existing) {
			if (
				existing.specDigest !== item.specDigest ||
				!existing.intake ||
				canonicalIntakeJson(provenanceIdentity(existing.intake)) !==
					canonicalIntakeJson(provenanceIdentity(item.provenance)) ||
				canonicalIntakeJson(existing.lineage ?? { version: 1 }) !==
					canonicalIntakeJson(item.lineage)
			) {
				throw new Error('intake_idempotency_conflict');
			}
			if (!returnedJobIds.has(existing.id)) {
				jobs.push(existing);
				returnedJobIds.add(existing.id);
			}
		}
		if (prior || existing) duplicateJobIds.push(item.jobId);
	}
	let createdCount = 0;
	for (const item of planned) {
		if (returnedJobIds.has(item.jobId)) continue;
		const created = input.create({
			jobId: item.jobId,
			provenance: item.provenance,
			lineage: item.lineage,
			index: item.index
		});
		if (created.id !== item.jobId) throw new Error('intake_created_job_id_mismatch');
		jobs.push(created);
		createdCount += 1;
		returnedJobIds.add(created.id);
	}
	const jobIds = planned.map((item) => item.jobId);
	return {
		jobs,
		receipt: {
			schema: 'aimvs-media-intake-batch/v1',
			id: input.batchId,
			createdAt: (input.clock ?? (() => new Date()))().toISOString(),
			requestedCount: planned.length,
			createdCount,
			duplicateCount: planned.length - createdCount,
			jobIds,
			duplicateJobIds
		}
	};
}
