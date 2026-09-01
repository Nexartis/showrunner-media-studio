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
	cloudGenerationSpecDigest,
	createCloudGenerationAdmissionService,
	parseCloudGenerationSubmission,
	type CloudGenerationAdmissionService
} from '$lib/server/generation/cloud-admission';
import { isResponse, requireLocalControlPlane } from '../local/_control-plane';

import {
	createFixtureJob,
	fixtureSubmissionDigest,
	listFixtureJobs,
	parseFixtureSubmission
} from './fixture-store';

function requestId(): string {
	return crypto.randomUUID();
}

function cloudService(input: {
	platform: App.Platform | undefined;
	locals: App.Locals;
	approvedMaxUsd?: number;
}): CloudGenerationAdmissionService {
	const env = input.platform?.env;
	if (env?.MEDIA_STUDIO_RUNTIME !== 'cloudflare') {
		throw new CloudGenerationError(
			'live_generation_forbidden',
			403,
			'Live generation is unavailable in the local-first runtime'
		);
	}
	const environmentCeiling = Number(env.MAX_DAILY_SPEND_USD);
	const completionTokenPrice = Number(env.SEEDANCE_USD_PER_MILLION_COMPLETION_TOKENS);
	if (
		!(environmentCeiling > 0) ||
		!(completionTokenPrice > 0) ||
		!env.STUDIO_DB ||
		!env.GENERATION_QUEUE
	) {
		throw new CloudGenerationError(
			'live_generation_misconfigured',
			503,
			'Live generation requires configured spend, D1, and Queue bindings'
		);
	}
	if (input.approvedMaxUsd !== undefined && input.approvedMaxUsd > environmentCeiling) {
		throw new CloudGenerationError(
			'live_generation_request_invalid',
			400,
			'Approved spend exceeds the server-side generation ceiling'
		);
	}
	const db = env.STUDIO_DB;
	const queue = env.GENERATION_QUEUE;
	return (
		input.locals.platformServices?.generationAdmission ??
		createCloudGenerationAdmissionService({
			store: new D1CloudGenerationAdmissionStore(db),
			dailyCeilingUsd: environmentCeiling,
			pricingPolicy: {
				schema: 'media-studio-pricing-policy/v1',
				id: 'seedance-completion-token',
				version: env.SEEDANCE_PRICING_VERSION ?? 'unconfigured',
				currency: 'USD',
				providerUsageUnit: 'completion-token',
				microusdPerMillionCompletionTokens: Math.ceil(completionTokenPrice * 1_000_000)
			},
			queue: {
				async send(message) {
					await queue.send(message, { contentType: 'json' });
				}
			}
		})
	);
}

export const GET: RequestHandler = async (event) => {
	const { platform, locals } = event;
	if (platform?.env.MEDIA_STUDIO_RUNTIME === 'cloudflare') {
		try {
			requireSentinelActor(locals.user);
			const environmentCeiling = Number(platform.env.MAX_DAILY_SPEND_USD);
			const completionTokenPrice = Number(platform.env.SEEDANCE_USD_PER_MILLION_COMPLETION_TOKENS);
			const configured = Boolean(
				Number.isFinite(environmentCeiling) &&
				environmentCeiling > 0 &&
				Number.isFinite(completionTokenPrice) &&
				completionTokenPrice > 0 &&
				platform.env.STUDIO_DB &&
				platform.env.GENERATION_QUEUE
			);
			const tenantRef =
				locals.tenantRef ?? platform.env.MEDIA_STUDIO_TENANT_REF ?? 'musicvideoshow';
			const jobs = platform.env.STUDIO_DB
				? await new D1CloudGenerationAdmissionStore(platform.env.STUDIO_DB).listJobs(tenantRef)
				: [];
			return apiOk(
				{
					mode: 'live',
					credentialState: 'server_validated_at_execution',
					realSpendLocked: !configured,
					configurationState: configured ? 'ready' : 'misconfigured',
					...(Number.isFinite(environmentCeiling) && environmentCeiling > 0
						? { spendCeilingUsd: environmentCeiling }
						: {}),
					jobs
				},
				requestId()
			);
		} catch (error) {
			return platformGuardResponse(error);
		}
	}
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	const requestedProject = event.url.searchParams.get('projectId')?.trim();
	return apiOk(
		{
			mode: 'fixture',
			credentialState: 'not_configured',
			realSpendLocked: true,
			jobs: listFixtureJobs(context.store, requestedProject || undefined)
		},
		requestId()
	);
};

export const POST: RequestHandler = async (event) => {
	const { request, locals, platform } = event;
	const id = requestId();
	try {
		const body = await request.json();
		if (typeof body === 'object' && body !== null && 'mode' in body && body.mode === 'live') {
			const submission = parseCloudGenerationSubmission(body);
			const specDigest = await cloudGenerationSpecDigest(submission);
			const { actor, decision } = await authorizeResolvedPlatformAction({
				actor: locals.user,
				resolver: locals.platformServices?.authority,
				action: 'media-studio.generate',
				riskClasses: ['openWorld', 'egress'],
				resource: { kind: 'generation-spec-sha256', digest: specDigest }
			});
			const service = cloudService({
				platform,
				locals,
				approvedMaxUsd: submission.spendApproval.amountUsd
			});
			const admitted = await service.admit({
				submission,
				specDigest,
				actorId: actor.id,
				authorityDecisionId: decision.decisionId,
				tenantRef: locals.tenantRef ?? platform?.env.MEDIA_STUDIO_TENANT_REF ?? 'musicvideoshow'
			});
			return apiOk(
				{
					job: admitted.job,
					duplicate: admitted.duplicate,
					quote: {
						amountUsd: submission.spendApproval.amountUsd,
						currency: 'USD',
						mode: 'live'
					},
					autoRetry: false
				},
				id,
				{ status: 202 }
			);
		}

		const submission = parseFixtureSubmission(body);
		const context = requireLocalControlPlane(event);
		if (isResponse(context)) return context;
		const specDigest = await fixtureSubmissionDigest(submission);
		const { actor, decision } = await authorizeResolvedPlatformAction({
			actor: locals.user,
			resolver: locals.platformServices?.authority,
			action: 'media-studio.generate',
			riskClasses: ['openWorld', 'egress'],
			resource: { kind: 'generation-spec-sha256', digest: specDigest }
		});
		const job = createFixtureJob(context.store, submission, {
			specDigest,
			actorId: actor.id,
			authorityDecisionId: decision.decisionId
		});
		return apiOk(
			{
				job,
				quote: { amountUsd: 0, currency: 'USD', mode: 'fixture' },
				realSpendLocked: true,
				autoRetry: false
			},
			id,
			{ status: job.status === 'submission_unknown' ? 202 : 201 }
		);
	} catch (error) {
		if (error instanceof CloudGenerationError) {
			return apiError(error.code, error.message, id, error.status);
		}
		if (
			error instanceof SyntaxError ||
			(error instanceof Error && error.message === 'fixture_request_invalid')
		) {
			return apiError(
				'fixture_request_invalid',
				'Fixture generation requires a complete rights-cleared brief, the fixed 1080p profile, and explicit zero-dollar approval.',
				id,
				400
			);
		}
		return platformGuardResponse(error);
	}
};
