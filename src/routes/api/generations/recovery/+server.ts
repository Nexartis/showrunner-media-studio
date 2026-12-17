// SPDX-License-Identifier: MIT
import type { RequestHandler } from './$types';

import {
	authorizeResolvedPlatformAction,
	platformGuardResponse,
	requireSentinelActor
} from '$lib/auth/platform-guards';
import { apiError, apiOk } from '$lib/server/api-response';
import {
	CloudGenerationError,
	D1CloudGenerationAdmissionStore,
	type CloudGenerationLifecycleService,
	type CloudRecoveryCandidate,
	type VerifiedProviderObservation
} from '$lib/server/generation/cloud-admission';
import { isResponse, requireLocalControlPlane } from '../../local/_control-plane';
import {
	resolveStudioProjectAccess,
	StudioProjectAccessError
} from '$lib/server/studio-project-access';

import { getFixtureJob, reconcileFixtureSubmission } from '../fixture-store';

function requestId(): string {
	return crypto.randomUUID();
}

export const POST: RequestHandler = async (event) => {
	const { request, locals, platform } = event;
	const id = requestId();
	try {
		const body = (await request.json()) as Record<string, unknown>;
		if (body.mode === 'live') {
			if (platform?.env.MEDIA_STUDIO_RUNTIME !== 'cloudflare') {
				throw new CloudGenerationError(
					'live_generation_forbidden',
					403,
					'Live recovery is unavailable in the local-first runtime'
				);
			}
			const observation = body.observation;
			if (
				typeof body.jobId !== 'string' ||
				typeof observation !== 'object' ||
				observation === null ||
				!('outcome' in observation) ||
				(observation.outcome !== 'accepted' && observation.outcome !== 'not_found') ||
				!('evidenceToken' in observation) ||
				typeof observation.evidenceToken !== 'string' ||
				observation.evidenceToken.length < 8 ||
				(observation.outcome === 'accepted' &&
					(!('providerJobId' in observation) || typeof observation.providerJobId !== 'string'))
			) {
				return apiError(
					'recovery_request_invalid',
					'Live recovery requires provider observation evidence.',
					id,
					400
				);
			}
			const candidate: CloudRecoveryCandidate = {
				outcome: observation.outcome,
				evidenceToken: observation.evidenceToken,
				...(observation.outcome === 'accepted'
					? {
							providerJobId:
								'providerJobId' in observation && typeof observation.providerJobId === 'string'
									? observation.providerJobId
									: ''
						}
					: {})
			};
			const actor = requireSentinelActor(locals.user);
			const tenantRef =
				locals.tenantRef ?? platform.env.MEDIA_STUDIO_TENANT_REF ?? 'musicvideoshow';
			const lifecycle: CloudGenerationLifecycleService | undefined =
				locals.platformServices?.generationLifecycle ??
				(platform.env.STUDIO_DB
					? new D1CloudGenerationAdmissionStore(platform.env.STUDIO_DB)
					: undefined);
			if (!lifecycle) {
				throw new CloudGenerationError(
					'live_generation_misconfigured',
					503,
					'Cloud generation lifecycle storage is unavailable'
				);
			}
			const current = await lifecycle.getJob(body.jobId, tenantRef);
			if (!current) {
				return apiError(
					'generation_not_found',
					'No cloud generation has that identifier.',
					id,
					404
				);
			}
			const projectAccess = await resolveStudioProjectAccess({
				resolver: locals.platformServices?.studioProjectAccess,
				db: platform.env.STUDIO_DB,
				tenantRef,
				projectId: current.projectId,
				actorId: actor.id
			});
			if (!projectAccess.canEdit)
				throw new StudioProjectAccessError(
					'studio_project_edit_forbidden',
					403,
					'Editor access is required to reconcile media generation'
				);
			const { decision } = await authorizeResolvedPlatformAction({
				actor: locals.user,
				resolver: locals.platformServices?.authority,
				action: 'media-studio.reconcile-generation',
				riskClasses: ['additive'],
				resource: { kind: 'generation-spec-sha256', digest: current.specDigest }
			});
			const observer = locals.platformServices?.generationRecoveryObserver;
			if (!observer) {
				throw new CloudGenerationError(
					'generation_observer_unavailable',
					503,
					'Server-side provider observation is unavailable'
				);
			}
			const verified = await observer.observe({ job: current, candidate });
			if (!validVerifiedObservation(verified)) {
				throw new CloudGenerationError(
					'generation_recovery_unavailable',
					409,
					'Provider observation evidence could not be verified'
				);
			}
			const reconciled = await lifecycle.reconcileSubmissionUnknown({
				jobId: current.id,
				tenantRef,
				actorId: actor.id,
				authorityDecisionId: decision.decisionId,
				observation: verified
			});
			return apiOk(
				{
					job: reconciled.job,
					observation: verified.outcome,
					duplicate: reconciled.duplicate,
					repeatedSubmission: false
				},
				id
			);
		}

		const context = requireLocalControlPlane(event);
		if (isResponse(context)) return context;
		if (
			typeof body.jobId !== 'string' ||
			(body.observation !== 'accepted' && body.observation !== 'not_found')
		) {
			return apiError(
				'recovery_request_invalid',
				'Choose a valid observed recovery outcome.',
				id,
				400
			);
		}
		const current = getFixtureJob(context.store, body.jobId);
		if (!current) {
			return apiError(
				'generation_not_found',
				'No fixture generation has that identifier.',
				id,
				404
			);
		}
		await authorizeResolvedPlatformAction({
			actor: locals.user,
			resolver: locals.platformServices?.authority,
			action: 'media-studio.reconcile-generation',
			riskClasses: ['additive'],
			resource: { kind: 'generation-spec-sha256', digest: current.specDigest }
		});
		const job = reconcileFixtureSubmission(context.store, body.jobId, body.observation);
		return job
			? apiOk({ job, repeatedSubmission: false }, id)
			: apiError(
					'recovery_not_available',
					'This generation is not awaiting submission reconciliation.',
					id,
					409
				);
	} catch (error) {
		if (error instanceof StudioProjectAccessError)
			return apiError(error.errorClass, error.message, id, error.status);
		if (error instanceof SyntaxError) {
			return apiError('recovery_request_invalid', 'Recovery request JSON is malformed.', id, 400);
		}
		if (error instanceof CloudGenerationError) {
			return apiError(error.code, error.message, id, error.status);
		}
		return platformGuardResponse(error);
	}
};

function validVerifiedObservation(value: VerifiedProviderObservation): boolean {
	return (
		/^[a-f0-9]{64}$/u.test(value.evidenceDigest) &&
		Number.isFinite(Date.parse(value.observedAt)) &&
		(value.outcome === 'not_found' || Boolean(value.providerJobId.trim()))
	);
}
