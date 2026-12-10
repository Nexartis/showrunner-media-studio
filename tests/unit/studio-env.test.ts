// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';
import {
	PLANE_HOSTS,
	STUDIO_ENV_COOKIE,
	StudioEnvError,
	isStudioEnvError,
	remotePlaneLabel,
	resolveDeploymentEnv,
	resolveRemotePlane,
	resolveSelectedEnv,
	resolveStudioContext,
	type RuntimeEnv
} from '$lib/server/studio-env';

const CLOUD = 'cloudflare';

function runtime(overrides: RuntimeEnv = {}): RuntimeEnv {
	return { MEDIA_STUDIO_RUNTIME: CLOUD, ...overrides };
}

function expectRefusal(fn: () => unknown, code: string): void {
	let thrown: unknown;
	try {
		fn();
	} catch (error) {
		thrown = error;
	}
	expect(isStudioEnvError(thrown)).toBe(true);
	expect((thrown as StudioEnvError).code).toBe(code);
}

describe('resolveDeploymentEnv', () => {
	it('reports every supported deployment label', () => {
		expect(resolveDeploymentEnv({ ENVIRONMENT: 'local', MEDIA_STUDIO_RUNTIME: 'local' })).toBe(
			'local'
		);
		expect(resolveDeploymentEnv(runtime({ ENVIRONMENT: 'feature' }))).toBe('feature');
		expect(resolveDeploymentEnv(runtime({ ENVIRONMENT: 'dev' }))).toBe('dev');
		expect(resolveDeploymentEnv(runtime({ ENVIRONMENT: 'prod' }))).toBe('prod');
	});

	it('refuses a missing ENVIRONMENT on a cloud runtime', () => {
		expectRefusal(() => resolveDeploymentEnv(runtime()), 'env_unsupported');
	});

	it('refuses an unknown ENVIRONMENT on a cloud runtime instead of defaulting to prod', () => {
		expectRefusal(() => resolveDeploymentEnv(runtime({ ENVIRONMENT: 'staging' })), 'env_unsupported');
	});

	it('refuses ENVIRONMENT=local on a cloud runtime', () => {
		expectRefusal(() => resolveDeploymentEnv(runtime({ ENVIRONMENT: 'local' })), 'env_unsupported');
	});

	it('treats a missing ENVIRONMENT as local only when the runtime is local', () => {
		expect(resolveDeploymentEnv({ MEDIA_STUDIO_RUNTIME: 'local' })).toBe('local');
	});
});

describe('resolveSelectedEnv (studio_env_v1 cookie)', () => {
	it('exports the stable cookie name', () => {
		expect(STUDIO_ENV_COOKIE).toBe('studio_env_v1');
	});

	it('accepts only dev and prod', () => {
		expect(resolveSelectedEnv('dev', 'dev')).toBe('dev');
		expect(resolveSelectedEnv('PROD', 'dev')).toBe('prod');
	});

	it('refuses an unknown cookie value', () => {
		expectRefusal(() => resolveSelectedEnv('staging', 'dev'), 'env_unknown');
		expectRefusal(() => resolveSelectedEnv('local', 'dev'), 'env_unknown');
	});

	it('defaults a missing cookie to the deployment plane', () => {
		expect(resolveSelectedEnv(null, 'dev')).toBe('dev');
		expect(resolveSelectedEnv(undefined, 'prod')).toBe('prod');
		expect(resolveSelectedEnv('', 'feature')).toBe('dev');
	});

	it('a local deployment is always local, whatever the cookie says', () => {
		expect(resolveSelectedEnv('prod', 'local')).toBe('local');
		expect(resolveSelectedEnv('dev', 'local')).toBe('local');
	});

	it('a feature deployment is pinned to the dev plane and can never select prod', () => {
		expect(resolveSelectedEnv('prod', 'feature')).toBe('dev');
		expect(resolveSelectedEnv('dev', 'feature')).toBe('dev');
		expect(resolveSelectedEnv(null, 'feature')).toBe('dev');
	});

	it('still refuses an unknown cookie on a feature deployment', () => {
		expectRefusal(() => resolveSelectedEnv('staging', 'feature'), 'env_unknown');
	});

	it('local context never resolves a remote plane', () => {
		const context = resolveStudioContext(
			{ MEDIA_STUDIO_RUNTIME: 'local', ENVIRONMENT: 'local' },
			'prod'
		);
		expect(context.deploymentEnv).toBe('local');
		expect(context.studioEnv).toBe('local');
		expect(context.plane).toBeNull();
		expect(context.remotePlaneLabel).toBe('Local');
	});
});

describe('resolveRemotePlane', () => {
	it('maps dev to the dev hosts', () => {
		const plane = resolveRemotePlane('dev', 'dev', runtime({ ENVIRONMENT: 'dev' }));
		expect(plane.target).toBe('dev');
		expect(plane.sentinelApiUrl).toBe('https://dev-sentinel.ocmeregistry.com/api');
		expect(plane.sentinelJwksUrl).toBe(
			'https://dev-sentinel.ocmeregistry.com/.well-known/jwks.json'
		);
		expect(plane.ricGatewayUrl).toBe(PLANE_HOSTS.dev.gateway);
		expect(plane.showrunnerBaseUrl).toBe(PLANE_HOSTS.dev.showrunner);
	});

	it('maps feature to the dev hosts, never prod', () => {
		const plane = resolveRemotePlane('dev', 'feature', runtime({ ENVIRONMENT: 'feature' }));
		expect(plane.target).toBe('dev');
		expect(plane.sentinelApiUrl).toBe('https://dev-sentinel.ocmeregistry.com/api');
		expect(plane.sentinelApiUrl).not.toBe('https://sentinel.ocmeregistry.com/api');
		// Even a forged prod selection cannot move a feature deployment to prod.
		const forcedProd = resolveRemotePlane('prod', 'feature', runtime({ ENVIRONMENT: 'feature' }));
		expect(forcedProd.target).toBe('dev');
		expect(forcedProd.sentinelApiUrl).toBe('https://dev-sentinel.ocmeregistry.com/api');
	});

	it('maps prod to the prod hosts', () => {
		const plane = resolveRemotePlane('prod', 'prod', runtime({ ENVIRONMENT: 'prod' }));
		expect(plane.target).toBe('prod');
		expect(plane.sentinelApiUrl).toBe('https://sentinel.ocmeregistry.com/api');
		expect(plane.sentinelJwksUrl).toBe('https://sentinel.ocmeregistry.com/.well-known/jwks.json');
		expect(plane.ricGatewayUrl).toBe(PLANE_HOSTS.prod.gateway);
		expect(plane.showrunnerBaseUrl).toBe(PLANE_HOSTS.prod.showrunner);
	});

	it('maps a local selection to the dev remote plane', () => {
		const plane = resolveRemotePlane('local', 'local', { MEDIA_STUDIO_RUNTIME: 'local' });
		expect(plane.target).toBe('dev');
		expect(plane.sentinelApiUrl).toBe('https://dev-sentinel.ocmeregistry.com/api');
	});

	it('cross-plane selection uses the selected plane registry, never the other plane override', () => {
		// A dev deployment carries DEV overrides. Selecting PROD must not reuse
		// them: it uses the fixed prod registry.
		const prodFromDev = resolveRemotePlane(
			'prod',
			'dev',
			runtime({
				ENVIRONMENT: 'dev',
				SENTINEL_API_URL: 'https://dev-sentinel.ocmeregistry.com',
				SENTINEL_JWKS_URL: 'https://dev-sentinel.ocmeregistry.com/.well-known/jwks.json',
				RIC_GATEWAY_URL: 'https://gateway-dev.theric.link',
				SHOWRUNNER_BASE_URL: 'https://dev.musicvideoshow.ai'
			})
		);
		expect(prodFromDev.sentinelApiUrl).toBe('https://sentinel.ocmeregistry.com/api');
		expect(prodFromDev.sentinelJwksUrl).toBe(
			'https://sentinel.ocmeregistry.com/.well-known/jwks.json'
		);
		expect(prodFromDev.ricGatewayUrl).toBe(PLANE_HOSTS.prod.gateway);
		expect(prodFromDev.showrunnerBaseUrl).toBe(PLANE_HOSTS.prod.showrunner);

		const devFromProd = resolveRemotePlane(
			'dev',
			'prod',
			runtime({
				ENVIRONMENT: 'prod',
				SENTINEL_API_URL: 'https://sentinel.ocmeregistry.com',
				RIC_GATEWAY_URL: 'https://gateway.theric.link',
				SHOWRUNNER_BASE_URL: 'https://musicvideoshow.ai'
			})
		);
		expect(devFromProd.sentinelApiUrl).toBe('https://dev-sentinel.ocmeregistry.com/api');
		expect(devFromProd.ricGatewayUrl).toBe(PLANE_HOSTS.dev.gateway);
	});

	it('derives distinct JWKS URLs for dev and prod', () => {
		const dev = resolveRemotePlane('dev', 'dev', runtime({ ENVIRONMENT: 'dev' }));
		const prod = resolveRemotePlane('prod', 'prod', runtime({ ENVIRONMENT: 'prod' }));
		expect(dev.sentinelJwksUrl).not.toBe(prod.sentinelJwksUrl);
	});

	it('accepts an override only when its origin is allowlisted for the plane', () => {
		const plane = resolveRemotePlane(
			'dev',
			'dev',
			runtime({
				ENVIRONMENT: 'dev',
				SENTINEL_API_URL: 'https://dev-sentinel.ocmeregistry.com/',
				RIC_GATEWAY_URL: 'https://gateway-dev.theric.link',
				SHOWRUNNER_BASE_URL: 'https://dev.musicvideoshow.ai'
			})
		);
		expect(plane.sentinelApiUrl).toBe('https://dev-sentinel.ocmeregistry.com/api');
		expect(plane.ricGatewayUrl).toBe('https://gateway-dev.theric.link');
		expect(plane.showrunnerBaseUrl).toBe('https://dev.musicvideoshow.ai');
	});

	it('accepts Channel 2 Action Sports Showrunner overrides on prod and refuses them on dev', () => {
		for (const origin of [
			'https://surfingvideos.link',
			'https://redrocksrule.link',
			'https://popfilms.link',
			'https://mythosengine.link'
		]) {
			const prodPlane = resolveRemotePlane(
				'prod',
				'prod',
				runtime({ ENVIRONMENT: 'prod', SHOWRUNNER_BASE_URL: origin })
			);
			expect(prodPlane.showrunnerBaseUrl).toBe(origin);
			expectRefusal(
				() =>
					resolveRemotePlane(
						'dev',
						'dev',
						runtime({ ENVIRONMENT: 'dev', SHOWRUNNER_BASE_URL: origin })
					),
				'remote_origin_not_allowed'
			);
		}
	});

	it('refuses a non-allowlisted override', () => {
		expectRefusal(
			() =>
				resolveRemotePlane(
					'dev',
					'dev',
					runtime({ ENVIRONMENT: 'dev', SENTINEL_API_URL: 'https://evil.example' })
				),
			'remote_origin_not_allowed'
		);
		expectRefusal(
			() =>
				resolveRemotePlane(
					'dev',
					'dev',
					runtime({ ENVIRONMENT: 'dev', SHOWRUNNER_BASE_URL: 'https://musicvideoshow.ai' })
				),
			'remote_origin_not_allowed'
		);
		expectRefusal(
			() =>
				resolveRemotePlane(
					'dev',
					'dev',
					runtime({ ENVIRONMENT: 'dev', SENTINEL_JWKS_URL: 'https://evil.example/jwks.json' })
				),
			'remote_origin_not_allowed'
		);
	});

	it('refuses a prod origin selected on the dev plane and vice versa', () => {
		expectRefusal(
			() =>
				resolveRemotePlane(
					'dev',
					'dev',
					runtime({ ENVIRONMENT: 'dev', RIC_GATEWAY_URL: 'https://gateway.theric.link' })
				),
			'remote_origin_not_allowed'
		);
		expectRefusal(
			() =>
				resolveRemotePlane(
					'prod',
					'prod',
					runtime({ ENVIRONMENT: 'prod', RIC_GATEWAY_URL: 'https://gateway-dev.theric.link' })
				),
			'remote_origin_not_allowed'
		);
	});

	it('refuses a non-https override', () => {
		expectRefusal(
			() =>
				resolveRemotePlane(
					'dev',
					'dev',
					runtime({ ENVIRONMENT: 'dev', SENTINEL_API_URL: 'http://dev-sentinel.ocmeregistry.com' })
				),
			'remote_origin_not_allowed'
		);
	});

	it('allows Channel 3 Solunaria and Channel 6 Desert Shack Showrunners on the prod plane', () => {
		for (const origin of ['https://spacetimeengine.link', 'https://captainbrak.link']) {
			const plane = resolveRemotePlane(
				'prod',
				'prod',
				runtime({ ENVIRONMENT: 'prod', SHOWRUNNER_BASE_URL: origin })
			);
			expect(plane.showrunnerBaseUrl).toBe(origin);
		}
	});
});

describe('remotePlaneLabel', () => {
	it('labels the selected plane and identifies a feature deployment', () => {
		expect(remotePlaneLabel('local', 'local')).toBe('Local');
		expect(remotePlaneLabel('dev', 'dev')).toBe('Dev');
		expect(remotePlaneLabel('dev', 'feature')).toBe('Feature · dev plane');
		expect(remotePlaneLabel('prod', 'prod')).toBe('Prod');
	});
});
