// SPDX-License-Identifier: MIT
import { json, type RequestHandler } from '@sveltejs/kit';

import {
	authorizeResolvedPlatformAction,
	platformGuardResponse,
	requireSentinelActor
} from '$lib/auth/platform-guards';
import {
	D1CloudGenerationAdmissionStore,
	type CloudGenerationLifecycleService
} from '$lib/server/generation/cloud-admission';
import {
	dispatchHlsCanary,
	hlsCanaryStatus,
	HlsCanaryError
} from '$lib/server/platform/hls-canary';
import { observeFixtureJob } from '../../generations/fixture-store';
import { isResponse, requireLocalControlPlane } from '../../local/_control-plane';

const SHA256 = /^[a-f0-9]{64}$/u;
const CANARY_PROFILE = 'moonbase-legacy';

interface CanaryJobBinding {
	jobId: string;
	deliverySha256: string;
	sourceKey: string;
	destinationPrefix: string;
	profile: string;
}

function hlsCanaryInvalid(message: string): Response {
	return json(
		{
			ok: false,
			error: 'hls_canary_invalid',
			error_class: 'hls_canary_invalid',
			message
		},
		{ status: 400 }
	);
}

export const GET: RequestHandler = ({ locals, platform }) => {
	try {
		requireSentinelActor(locals.user);
		const status = hlsCanaryStatus(platform?.env ?? {});
		return json({ ok: true, status: { ...status, missing: status.missing.length } });
	} catch (error) {
		return platformGuardResponse(error);
	}
};

export const POST: RequestHandler = async (event) => {
	const { request, locals, platform } = event;
	let body: Record<string, unknown>;
	try {
		const parsed = await request.json().catch(() => null);
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return hlsCanaryInvalid('The canary command must be a JSON object.');
		}
		body = parsed as Record<string, unknown>;
	} catch {
		return hlsCanaryInvalid('The canary command must be a JSON object.');
	}
	try {
		const outputSha256 = typeof body.outputSha256 === 'string' ? body.outputSha256 : '';
		if (!SHA256.test(outputSha256)) {
			return hlsCanaryInvalid('The canary command needs a 64-character delivery digest.');
		}
		const jobId = typeof body.jobId === 'string' ? body.jobId.trim() : '';
		requireSentinelActor(locals.user);
		let binding: CanaryJobBinding | undefined;
		if (platform?.env.MEDIA_STUDIO_RUNTIME === 'cloudflare') {
			const tenantRef =
				locals.tenantRef ?? platform.env.MEDIA_STUDIO_TENANT_REF ?? 'musicvideoshow';
			const lifecycle: CloudGenerationLifecycleService | undefined =
				locals.platformServices?.generationLifecycle ??
				(platform.env.STUDIO_DB
					? new D1CloudGenerationAdmissionStore(platform.env.STUDIO_DB)
					: undefined);
			const job = jobId && lifecycle ? await lifecycle.getJob(jobId, tenantRef) : undefined;
			if (job?.output) {
				binding = {
					jobId: job.id,
					deliverySha256: job.output.sha256,
					sourceKey: job.output.objectKey,
					destinationPrefix: `hls/canary/${job.id}`,
					profile: CANARY_PROFILE
				};
			}
		} else {
			const context = requireLocalControlPlane(event);
			if (isResponse(context)) return context;
			const job = jobId ? await observeFixtureJob(context.store, jobId) : undefined;
			if (job?.deliveryArtifact) {
				binding = {
					jobId: job.id,
					deliverySha256: job.deliveryArtifact.sha256,
					sourceKey: job.deliveryArtifact.privateLocator,
					destinationPrefix: `hls/canary/${job.id}`,
					profile: CANARY_PROFILE
				};
			}
		}
		if (!binding) {
			return hlsCanaryInvalid('No generation delivery output is bound to that job identifier.');
		}
		if (binding.deliverySha256 !== outputSha256) {
			return hlsCanaryInvalid(
				'The authorized output digest does not match the generation delivery record.'
			);
		}
		const suppliedSourceKey = typeof body.sourceKey === 'string' ? body.sourceKey : undefined;
		const suppliedDestinationPrefix =
			typeof body.destinationPrefix === 'string' ? body.destinationPrefix : undefined;
		const suppliedProfile = typeof body.profile === 'string' ? body.profile : undefined;
		if (
			(suppliedSourceKey !== undefined && suppliedSourceKey !== binding.sourceKey) ||
			(suppliedDestinationPrefix !== undefined &&
				suppliedDestinationPrefix !== binding.destinationPrefix) ||
			(suppliedProfile !== undefined && suppliedProfile !== binding.profile)
		) {
			return hlsCanaryInvalid(
				'The HLS canary command fields must match the bound generation delivery record.'
			);
		}
		const { decision } = await authorizeResolvedPlatformAction({
			actor: locals.user,
			resolver: locals.platformServices?.authority,
			action: 'media-studio.dispatch-hls-canary',
			riskClasses: ['additive', 'egress'],
			resource: { kind: 'media-output-sha256', digest: outputSha256 }
		});
		const result = await dispatchHlsCanary({
			env: platform?.env ?? {},
			command: {
				jobId: binding.jobId,
				sourceKey: binding.sourceKey,
				destinationPrefix: binding.destinationPrefix,
				profile: binding.profile
			}
		});
		if (!result.success) {
			return json(
				{
					ok: false,
					error: 'hls_canary_dispatch_failed',
					error_class: 'hls_canary_dispatch_failed',
					message: 'The HLS canary did not dispatch.',
					jobId: result.jobId,
					statusCode: result.statusCode,
					authorityDecisionId: decision.decisionId
				},
				{ status: 502 }
			);
		}
		return json(
			{
				ok: true,
				jobId: result.jobId,
				statusCode: result.statusCode,
				authorityDecisionId: decision.decisionId
			},
			{ status: 202 }
		);
	} catch (error) {
		if (error instanceof HlsCanaryError) {
			return json(
				{
					ok: false,
					error: error.code,
					error_class: error.code,
					message: error.message
				},
				{ status: error.code === 'hls_canary_invalid' ? 400 : 503 }
			);
		}
		return platformGuardResponse(error);
	}
};
