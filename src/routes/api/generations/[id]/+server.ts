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
	type CloudGenerationLifecycleService
} from '$lib/server/generation/cloud-admission';
import { isResponse, requireLocalControlPlane } from '../../local/_control-plane';
import {
	resolveStudioProjectAccess,
	StudioProjectAccessError
} from '$lib/server/studio-project-access';

import { cancelFixtureJob, getFixtureJob, observeFixtureJob } from '../fixture-store';

function requestId(): string {
	return crypto.randomUUID();
}

export const GET: RequestHandler = async (event) => {
	const { params, platform, locals } = event;
	if (platform?.env.MEDIA_STUDIO_RUNTIME === 'cloudflare' && platform.env.STUDIO_DB) {
		try {
			const actor = requireSentinelActor(locals.user);
			const tenantRef =
				locals.tenantRef ?? platform.env.MEDIA_STUDIO_TENANT_REF ?? 'musicvideoshow';
			const job = await new D1CloudGenerationAdmissionStore(platform.env.STUDIO_DB).getJob(
				params.id,
				tenantRef
			);
			if (job)
				await resolveStudioProjectAccess({
					resolver: locals.platformServices?.studioProjectAccess,
					db: platform.env.STUDIO_DB,
					tenantRef,
					projectId: job.projectId,
					actorId: actor.id
				});
			return job
				? apiOk({ job, autoRetry: false }, requestId())
				: apiError(
						'generation_not_found',
						'No cloud generation has that identifier.',
						requestId(),
						404
					);
		} catch (error) {
			if (error instanceof StudioProjectAccessError)
				return apiError(error.errorClass, error.message, requestId(), error.status);
			if (error instanceof CloudGenerationError)
				return apiError(error.code, error.message, requestId(), error.status);
			return platformGuardResponse(error);
		}
	}
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	const job = await observeFixtureJob(context.store, params.id);
	return job
		? apiOk({ job, autoRetry: false }, requestId())
		: apiError(
				'generation_not_found',
				'No fixture generation has that identifier.',
				requestId(),
				404
			);
};

export const DELETE: RequestHandler = async (event) => {
	const { params, locals, platform } = event;
	try {
		if (platform?.env.MEDIA_STUDIO_RUNTIME === 'cloudflare') {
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
			const current = await lifecycle.getJob(params.id, tenantRef);
			if (!current) {
				return apiError(
					'generation_not_found',
					'No cloud generation has that identifier.',
					requestId(),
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
					'Editor access is required to cancel media generation'
				);
			const { decision } = await authorizeResolvedPlatformAction({
				actor,
				resolver: locals.platformServices?.authority,
				action: 'media-studio.cancel-generation',
				riskClasses: ['additive'],
				resource: { kind: 'generation-spec-sha256', digest: current.specDigest }
			});
			const cancelled = await lifecycle.requestCancellation({
				jobId: current.id,
				tenantRef,
				actorId: actor.id,
				authorityDecisionId: decision.decisionId
			});
			return apiOk(
				{
					outcome: cancelled.job.status === 'cancelled' ? 'confirmed' : 'cancellation_requested',
					job: cancelled.job,
					duplicate: cancelled.duplicate
				},
				requestId(),
				{ status: cancelled.job.status === 'cancelled' ? 200 : 202 }
			);
		}
		const context = requireLocalControlPlane(event);
		if (isResponse(context)) return context;
		const current = getFixtureJob(context.store, params.id);
		if (!current) {
			return apiError(
				'generation_not_found',
				'No fixture generation has that identifier.',
				requestId(),
				404
			);
		}
		await authorizeResolvedPlatformAction({
			actor: locals.user,
			resolver: locals.platformServices?.authority,
			action: 'media-studio.cancel-generation',
			riskClasses: ['additive'],
			resource: { kind: 'generation-spec-sha256', digest: current.specDigest }
		});
		const result = cancelFixtureJob(context.store, params.id);
		if (result.outcome === 'missing') {
			return apiError(
				'generation_not_found',
				'No fixture generation has that identifier.',
				requestId(),
				404
			);
		}
		if (result.outcome === 'not_cancellable') {
			return apiError(
				'generation_not_cancellable',
				`The fixture is ${result.job.status}; only queued work may be cancelled.`,
				requestId(),
				409
			);
		}
		return apiOk({ outcome: 'confirmed', job: result.job }, requestId());
	} catch (error) {
		if (error instanceof StudioProjectAccessError)
			return apiError(error.errorClass, error.message, requestId(), error.status);
		if (error instanceof CloudGenerationError) {
			return apiError(error.code, error.message, requestId(), error.status);
		}
		return platformGuardResponse(error);
	}
};
