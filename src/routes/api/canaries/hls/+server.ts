import { json, type RequestHandler } from '@sveltejs/kit';

import {
	authorizeResolvedPlatformAction,
	platformGuardResponse,
	requireSentinelActor
} from '$lib/auth/platform-guards';
import {
	dispatchHlsCanary,
	hlsCanaryStatus,
	HlsCanaryError
} from '$lib/server/platform/hls-canary';

const SHA256 = /^[a-f0-9]{64}$/u;

export const GET: RequestHandler = ({ locals, platform }) => {
	try {
		requireSentinelActor(locals.user);
		const status = hlsCanaryStatus(platform?.env ?? {});
		return json({ ok: true, status: { ...status, missing: status.missing.length } });
	} catch (error) {
		return platformGuardResponse(error);
	}
};

export const POST: RequestHandler = async ({ request, locals, platform }) => {
	try {
		const body = (await request.json()) as Record<string, unknown>;
		const outputSha256 = typeof body.outputSha256 === 'string' ? body.outputSha256 : '';
		if (!SHA256.test(outputSha256)) {
			return json({ ok: false, error_class: 'hls_canary_invalid' }, { status: 400 });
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
				jobId: typeof body.jobId === 'string' ? body.jobId : '',
				sourceKey: typeof body.sourceKey === 'string' ? body.sourceKey : '',
				destinationPrefix: typeof body.destinationPrefix === 'string' ? body.destinationPrefix : '',
				profile: typeof body.profile === 'string' ? body.profile : ''
			}
		});
		return json(
			{
				ok: result.success,
				jobId: result.jobId,
				statusCode: result.statusCode,
				authorityDecisionId: decision.decisionId
			},
			{ status: result.success ? 202 : 502 }
		);
	} catch (error) {
		if (error instanceof HlsCanaryError) {
			return json(
				{ ok: false, error_class: error.code, message: error.message },
				{ status: error.code === 'hls_canary_invalid' ? 400 : 503 }
			);
		}
		return platformGuardResponse(error);
	}
};
