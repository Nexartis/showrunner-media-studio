import type { ControlPlaneStore, DurableFixtureGenerationJob } from '$lib/server/local-sqlite';
import { isBumperDurationSeconds } from '$lib/media/contracts';
import {
	createDefaultFinishingProfile,
	normalizeFinishingProfile,
	validateFinishingProfile,
	type FinishingProfile
} from '$lib/finishing';

export type FixtureGenerationJob = DurableFixtureGenerationJob;

export interface FixtureSubmission {
	mode: 'fixture';
	projectId: string;
	briefRevision: number;
	prompt: string;
	output: {
		resolution: '1080p';
		aspectRatio: '16:9';
		durationSeconds: number;
	};
	finishing: FinishingProfile;
	referencesRightsComplete: true;
	spendApproval: {
		approved: true;
		amountUsd: 0;
		currency: 'USD';
	};
	simulate?: 'submission_unknown';
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function parseFixtureSubmission(value: unknown): FixtureSubmission {
	if (
		!isRecord(value) ||
		!isRecord(value.output) ||
		!isRecord(value.spendApproval) ||
		(value.finishing !== undefined && !isRecord(value.finishing))
	) {
		throw new Error('fixture_request_invalid');
	}
	const output = value.output;
	const approval = value.spendApproval;
	if (
		value.mode !== 'fixture' ||
		typeof value.projectId !== 'string' ||
		!value.projectId.trim() ||
		typeof value.briefRevision !== 'number' ||
		!Number.isSafeInteger(value.briefRevision) ||
		value.briefRevision < 1 ||
		typeof value.prompt !== 'string' ||
		value.prompt.trim().length < 20 ||
		output.resolution !== '1080p' ||
		output.aspectRatio !== '16:9' ||
		!isBumperDurationSeconds(output.durationSeconds) ||
		value.referencesRightsComplete !== true ||
		approval.approved !== true ||
		approval.amountUsd !== 0 ||
		approval.currency !== 'USD' ||
		(value.simulate !== undefined && value.simulate !== 'submission_unknown')
	) {
		throw new Error('fixture_request_invalid');
	}
	let finishing: FinishingProfile;
	try {
		finishing = normalizeFinishingProfile(
			(value.finishing as unknown as FinishingProfile | undefined) ??
				createDefaultFinishingProfile()
		);
		if (validateFinishingProfile(finishing).length > 0) throw new Error('invalid finishing');
	} catch {
		throw new Error('fixture_request_invalid');
	}
	return { ...(value as unknown as FixtureSubmission), finishing };
}

export function createFixtureJob(
	store: ControlPlaneStore,
	submission: FixtureSubmission,
	admission: { specDigest: string; actorId: string; authorityDecisionId: string }
): FixtureGenerationJob {
	return store.createFixtureGenerationJob({
		projectId: submission.projectId,
		briefRevision: submission.briefRevision,
		prompt: submission.prompt,
		resolution: submission.output.resolution,
		aspectRatio: submission.output.aspectRatio,
		durationSeconds: submission.output.durationSeconds,
		finishing: submission.finishing,
		specDigest: admission.specDigest,
		submittedBy: admission.actorId,
		authorityDecisionId: admission.authorityDecisionId,
		submissionUnknown: submission.simulate === 'submission_unknown'
	});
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

export function listFixtureJobs(
	store: ControlPlaneStore,
	projectId?: string
): FixtureGenerationJob[] {
	return store.listFixtureGenerationJobs(projectId);
}

export function getFixtureJob(
	store: ControlPlaneStore,
	id: string
): FixtureGenerationJob | undefined {
	return store.getFixtureGenerationJob(id);
}

export async function observeFixtureJob(
	store: ControlPlaneStore,
	id: string
): Promise<FixtureGenerationJob | undefined> {
	const current = store.getFixtureGenerationJob(id);
	if (!current) return undefined;
	if (current.status === 'queued') await store.processFixtureGenerationJob(id);
	return store.observeFixtureGenerationJob(id);
}

export function cancelFixtureJob(
	store: ControlPlaneStore,
	id: string
):
	| { outcome: 'confirmed'; job: FixtureGenerationJob }
	| { outcome: 'not_cancellable'; job: FixtureGenerationJob }
	| { outcome: 'missing' } {
	return store.cancelFixtureGenerationJob(id);
}

export function reconcileFixtureSubmission(
	store: ControlPlaneStore,
	id: string,
	observation: 'accepted' | 'not_found'
): FixtureGenerationJob | undefined {
	return store.reconcileFixtureGenerationJob(id, observation);
}
