// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CloudGenerationJobProjection } from '../../src/lib/server/generation/cloud-admission';
import { POST } from '../../src/routes/api/canaries/hls/+server';

const OUTPUT_SHA256 = 'a'.repeat(64);
const UNRELATED_SHA256 = 'b'.repeat(64);
const JOB_ID = 'job-canary-001';
const RECORD_SOURCE_KEY = `generation/${JOB_ID}/output.mp4`;

const CANARY_ENV = {
	MEDIA_STUDIO_RUNTIME: 'cloudflare',
	HLS_CANARY_ENABLED: 'true',
	ENCODER_GITHUB_TOKEN: 'gha_fixture_token',
	ENCODER_CALLBACK_SECRET: 'fixture-callback-secret',
	ENCODER_REPO_OWNER: 'Nexartis',
	ENCODER_REPO_NAME: 'broadcastcubi-hls-encoder',
	HLS_SOURCE_BUCKET: 'studio-media-dev',
	HLS_DEST_BUCKET: 'studio-hls-dev',
	HLS_CALLBACK_URL: 'https://studio-dev.musicvideoshow.ai/api/canaries/hls/callback'
};

function job(overrides: Partial<CloudGenerationJobProjection> = {}): CloudGenerationJobProjection {
	return {
		id: JOB_ID,
		tenantRef: 'musicvideoshow',
		projectId: 'project-canary-001',
		briefRevision: 3,
		status: 'ready_for_review',
		revision: 4,
		specDigest: 'd'.repeat(64),
		revisionSnapshotSha256: 'e'.repeat(64),
		submittedBy: 'actor-a',
		authorityDecisionId: 'decision-admission',
		approvedMaxUsd: 1.5,
		queueDispatchState: 'enqueued',
		output: {
			objectKey: RECORD_SOURCE_KEY,
			markerKey: `generation/${JOB_ID}/output.custody.json`,
			sha256: OUTPUT_SHA256,
			byteLength: 1_000_000,
			contentType: 'video/mp4'
		},
		createdAt: '2026-09-01T00:00:00.000Z',
		updatedAt: '2026-09-01T00:00:00.000Z',
		...overrides
	};
}

function authority() {
	return {
		async resolveDecision(input: { action: string; riskClasses: readonly string[] }) {
			return {
				schemaVersion: 'authority-decision/1',
				decisionId: 'decision-canary-dispatch',
				grantId: 'grant-canary-dispatch',
				active: true,
				outcome: 'allow',
				evaluatedAt: new Date().toISOString(),
				policy: { id: 'canary-route', version: '1', digest: 'canary-route-policy' },
				reasonCodes: ['server_resolved'],
				obligations: input.riskClasses.map((riskClass) => ({
					type: 'nexartis.action',
					actions: [input.action],
					riskClass
				})),
				effectiveChain: ['grant-canary-dispatch']
			};
		}
	};
}

function event(input: { body: unknown; getJob: (jobId: string) => Promise<unknown> }) {
	return {
		url: new URL('https://studio-dev.musicvideoshow.ai/api/canaries/hls'),
		request: new Request('https://studio-dev.musicvideoshow.ai/api/canaries/hls', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(input.body)
		}),
		locals: {
			requestId: 'request-hls-canary-route',
			tenantRef: 'musicvideoshow',
			user: {
				isAuthenticated: true,
				id: 'actor-a',
				email: 'actor-a@example.invalid',
				roles: ['showrunner']
			},
			platformServices: {
				authority: authority(),
				generationLifecycle: { getJob: input.getJob }
			}
		},
		platform: { env: { ...CANARY_ENV } }
	} as never;
}

describe('hls canary route authority binding', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('refuses caller-supplied command fields pointing at an unrelated key despite a valid digest decision', async () => {
		const encoder = vi.fn();
		vi.stubGlobal('fetch', encoder);
		const getJob = vi.fn(async () => job());
		const response = await POST(
			event({
				getJob,
				body: {
					jobId: JOB_ID,
					outputSha256: OUTPUT_SHA256,
					sourceKey: 'generation/unrelated-asset/output.mp4',
					destinationPrefix: 'hls/canary/unrelated-asset',
					profile: 'moonbase-legacy'
				}
			})
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			ok: false,
			error_class: 'hls_canary_invalid'
		});
		expect(getJob).toHaveBeenCalledWith(JOB_ID, 'musicvideoshow');
		expect(encoder).not.toHaveBeenCalled();
	});

	it('refuses when the authorized digest does not match the generation delivery record', async () => {
		const encoder = vi.fn();
		vi.stubGlobal('fetch', encoder);
		const response = await POST(
			event({
				getJob: vi.fn(async () => job()),
				body: { jobId: JOB_ID, outputSha256: UNRELATED_SHA256 }
			})
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			ok: false,
			error_class: 'hls_canary_invalid'
		});
		expect(encoder).not.toHaveBeenCalled();
	});

	it('refuses when no generation job exists for the supplied identifier', async () => {
		const encoder = vi.fn();
		vi.stubGlobal('fetch', encoder);
		const response = await POST(
			event({
				getJob: vi.fn(async () => undefined),
				body: { jobId: JOB_ID, outputSha256: OUTPUT_SHA256 }
			})
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			ok: false,
			error_class: 'hls_canary_invalid'
		});
		expect(encoder).not.toHaveBeenCalled();
	});

	it('dispatches the encoder with command fields derived from the job record when the binding is valid', async () => {
		const encoder = vi.fn(async (...requestArgs: [RequestInfo | URL, RequestInit?]) => {
			void requestArgs;
			return new Response(null, { status: 204 });
		});
		vi.stubGlobal('fetch', encoder);
		const response = await POST(
			event({
				getJob: vi.fn(async () => job()),
				body: { jobId: JOB_ID, outputSha256: OUTPUT_SHA256 }
			})
		);

		expect(response.status).toBe(202);
		expect(await response.json()).toMatchObject({
			ok: true,
			jobId: JOB_ID,
			authorityDecisionId: 'decision-canary-dispatch'
		});
		expect(encoder).toHaveBeenCalledOnce();
		const dispatch = encoder.mock.calls[0]?.[1]?.body as unknown as string;
		const payload = JSON.parse(dispatch) as {
			event_type: string;
			client_payload: Record<string, unknown>;
		};
		expect(payload.event_type).toBe('transcode-hls');
		expect(payload.client_payload).toMatchObject({
			job_id: JOB_ID,
			source_key: RECORD_SOURCE_KEY,
			source_bucket: 'studio-media-dev',
			dest_bucket: 'studio-hls-dev',
			dest_prefix: `hls/canary/${JOB_ID}`,
			profile: 'moonbase-legacy'
		});
	});

	it.each([
		['sourceKey', { sourceKey: 'generation/unrelated-asset/output.mp4' }],
		['destinationPrefix', { destinationPrefix: 'hls/canary/unrelated-asset' }],
		['profile', { profile: 'attacker-profile' }]
	])(
		'refuses a caller-supplied %s that differs from the bound generation record',
		async (field, override) => {
			const encoder = vi.fn();
			vi.stubGlobal('fetch', encoder);
			const response = await POST(
				event({
					getJob: vi.fn(async () => job()),
					body: { jobId: JOB_ID, outputSha256: OUTPUT_SHA256, ...override }
				})
			);

			expect(response.status).toBe(400);
			expect(await response.json()).toMatchObject({
				ok: false,
				error_class: 'hls_canary_invalid'
			});
			expect(encoder).not.toHaveBeenCalled();
		}
	);

	it('refuses when the resolved job carries no delivery output even with well-formed command fields', async () => {
		const encoder = vi.fn();
		vi.stubGlobal('fetch', encoder);
		const response = await POST(
			event({
				getJob: vi.fn(async () => job({ output: undefined })),
				body: {
					jobId: JOB_ID,
					outputSha256: OUTPUT_SHA256,
					sourceKey: RECORD_SOURCE_KEY,
					destinationPrefix: `hls/canary/${JOB_ID}`,
					profile: 'moonbase-legacy'
				}
			})
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			ok: false,
			error_class: 'hls_canary_invalid'
		});
		expect(encoder).not.toHaveBeenCalled();
	});

	it('classifies a malformed JSON body as hls_canary_invalid instead of an internal error', async () => {
		const request = new Request('https://studio-dev.musicvideoshow.ai/api/canaries/hls', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: '{not json'
		});
		const response = await POST({
			url: new URL('https://studio-dev.musicvideoshow.ai/api/canaries/hls'),
			request,
			locals: {
				requestId: 'request-hls-canary-invalid',
				user: { isAuthenticated: true, id: 'actor-a', roles: ['showrunner'] }
			},
			platform: { env: { ...CANARY_ENV } }
		} as never);
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			ok: false,
			error_class: 'hls_canary_invalid'
		});
	});
});
