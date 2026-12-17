// SPDX-License-Identifier: MIT
import type { RequestHandler } from './$types';

import {
	authorizeResolvedPlatformAction,
	platformGuardResponse,
	requireSentinelActor
} from '$lib/auth/platform-guards';
import {
	CloudGenerationError,
	D1CloudGenerationAdmissionStore
} from '$lib/server/generation/cloud-admission';
import { signAssetCapability } from '../../../../../workers/assets/capability';
import {
	resolveStudioProjectAccess,
	StudioProjectAccessError
} from '$lib/server/studio-project-access';

interface AssetCapabilityEnv extends App.Env {
	ASSET_BROKER_BASE_URL?: string;
	ASSET_BROKER_SECRET?: string;
	MEDIA_ASSET_CAPABILITY_TTL_SECONDS?: string;
}

function failure(status: number, errorClass: string, message: string): Response {
	return Response.json(
		{ ok: false, error: errorClass, error_class: errorClass, message },
		{ status, headers: { 'cache-control': 'no-store' } }
	);
}

export const POST: RequestHandler = async ({ request, locals, platform }) => {
	try {
		const env = platform?.env as AssetCapabilityEnv | undefined;
		if (
			env?.MEDIA_STUDIO_RUNTIME !== 'cloudflare' ||
			!env.STUDIO_DB ||
			!env.ASSET_BROKER_BASE_URL ||
			!env.ASSET_BROKER_SECRET
		) {
			return failure(503, 'asset_broker_unconfigured', 'Asset broker is not configured');
		}
		const body = (await request.json()) as { jobId?: unknown };
		const jobId = typeof body.jobId === 'string' ? body.jobId.trim() : '';
		if (!jobId) return failure(400, 'asset_capability_request_invalid', 'Job ID is required');
		const tenantRef = locals.tenantRef ?? env.MEDIA_STUDIO_TENANT_REF;
		if (!tenantRef) return failure(403, 'tenant_context_required', 'Tenant context is required');
		const job = await new D1CloudGenerationAdmissionStore(env.STUDIO_DB).getJob(jobId, tenantRef);
		if (!job?.output) return failure(409, 'asset_not_ready', 'Verified custody is not available');
		const projectActor = requireSentinelActor(locals.user);
		await resolveStudioProjectAccess({
			resolver: locals.platformServices?.studioProjectAccess,
			db: env.STUDIO_DB,
			tenantRef,
			projectId: job.projectId,
			actorId: projectActor.id
		});
		const { actor, decision } = await authorizeResolvedPlatformAction({
			actor: locals.user,
			resolver: locals.platformServices?.authority,
			action: 'media-studio.read-media',
			riskClasses: ['egress'],
			resource: { kind: 'media-output-sha256', digest: job.output.sha256 }
		});
		const configuredTtl = Number(env.MEDIA_ASSET_CAPABILITY_TTL_SECONDS ?? 300);
		const ttlSeconds = Number.isFinite(configuredTtl)
			? Math.min(Math.max(Math.floor(configuredTtl), 30), 900)
			: 300;
		const expiresAt = Math.floor(Date.now() / 1000) + ttlSeconds;
		const token = await signAssetCapability(
			{
				v: 1,
				jobId: job.id,
				tenantRef,
				objectKey: job.output.objectKey,
				markerKey: job.output.markerKey,
				sha256: job.output.sha256,
				expiresAt
			},
			env.ASSET_BROKER_SECRET
		);
		const url = new URL(`/asset/${encodeURIComponent(token)}`, env.ASSET_BROKER_BASE_URL);
		return Response.json(
			{
				ok: true,
				data: {
					url: url.toString(),
					expiresAt: new Date(expiresAt * 1000).toISOString(),
					sha256: job.output.sha256,
					authorityDecisionId: decision.decisionId,
					issuedTo: actor.id
				}
			},
			{ headers: { 'cache-control': 'no-store' } }
		);
	} catch (error) {
		if (error instanceof StudioProjectAccessError) {
			return failure(error.status, error.errorClass, error.message);
		}
		if (error instanceof SyntaxError) {
			return failure(400, 'asset_capability_request_invalid', 'Request must be JSON');
		}
		if (error instanceof CloudGenerationError) {
			return failure(error.status, error.code, error.message);
		}
		return platformGuardResponse(error);
	}
};
