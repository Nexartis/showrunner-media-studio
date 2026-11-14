// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
	artifactRoot: '',
	plans: [] as Array<{ compilationId: string }>,
	finalReview: { playlist: { title: 'Gold Hour' } } as Record<string, unknown>,
	record: { revision: 3, sha256: 'b'.repeat(64) },
	clips: [] as Array<Record<string, unknown>>,
	audioTracks: [] as Array<Record<string, unknown>>,
	getError: null as null | { code: string; message: string; status: number },
	renderError: null as Error | null,
	renderSha256: null as string | null,
	renderByteLength: null as number | null,
	duringRender: null as null | (() => void),
	rendererOptions: [] as Array<Record<string, unknown>>,
	renderModule: `${process.cwd()}/mcp/native-compilation-render.ts`,
	controlPlaneModule: `${process.cwd()}/src/routes/api/local/_control-plane.ts`
}));

vi.mock('$lib/config/runtime', () => ({
	isLocalRuntime: () => true
}));

vi.mock('$lib/server/media-boundary', () => ({
	resolveMediaRoots: () => ({ artifactRoot: hoisted.artifactRoot, roots: [hoisted.artifactRoot] })
}));

vi.mock('$lib/server/compilation-drafts', () => {
	class CompilationDraftError extends Error {
		constructor(
			readonly code: string,
			message: string,
			readonly status = 400
		) {
			super(message);
			this.name = 'CompilationDraftError';
		}
	}
	return {
		CompilationDraftError,
		createCompilationDraftService: () => ({
			get: () => {
				if (hoisted.getError)
					throw new CompilationDraftError(
						hoisted.getError.code,
						hoisted.getError.message,
						hoisted.getError.status
					);
				return {
					record: hoisted.record,
					draft: {
						clips: hoisted.clips,
						audioTracks: hoisted.audioTracks,
						finalReview: hoisted.finalReview
					}
				};
			}
		})
	};
});

vi.mock('$lib/compilation/final-review', () => ({
	evaluateFinalReview: () => ({ ready: true }),
	buildFinalPlan: (_draft: unknown, _review: unknown, compilationId: string, projectId: string) => {
		const first = hoisted.clips[0] as
			{ id?: string; filePath?: string; durationSeconds?: number } | undefined;
		const durationSeconds = typeof first?.durationSeconds === 'number' ? first.durationSeconds : 2;
		return {
			compilationId,
			projectId,
			title: 'Gold Hour',
			transitionType: 'circlecrop',
			transitionDurationSeconds: 0,
			totalDurationSeconds: durationSeconds,
			segments: [
				{
					index: 0,
					id: typeof first?.id === 'string' ? first.id : 'clip-one',
					title: 'Gold Hour',
					creatorDid: 'did:example:one',
					filePath: typeof first?.filePath === 'string' ? first.filePath : 'clip.mp4',
					startTime: 0,
					endTime: durationSeconds,
					durationSeconds
				}
			]
		};
	},
	buildPlaylistHandoff: () => ({ schema: 'aimvs-showrunner-playlist-handoff/v1' }),
	resolvePersistedFinalReview: (persisted: unknown, submitted: unknown) => {
		if (!persisted || typeof persisted !== 'object')
			return { ok: false, code: 'final_review_not_persisted', message: 'not persisted' };
		if (submitted !== undefined && JSON.stringify(submitted) !== JSON.stringify(persisted))
			return { ok: false, code: 'final_review_stale', message: 'stale' };
		return { ok: true, review: persisted };
	}
}));

vi.mock(hoisted.renderModule, () => ({
	createNativeCompilationRenderPort: (options: Record<string, unknown>) => {
		hoisted.rendererOptions.push(options);
		return {
			async render(plan: { compilationId: string }) {
				if (hoisted.renderError) throw hoisted.renderError;
				hoisted.plans.push(plan);
				const [{ createHash: hash }, { mkdirSync, writeFileSync }, { join }] = await Promise.all([
					import('node:crypto'),
					import('node:fs'),
					import('node:path')
				]);
				const dir = join(hoisted.artifactRoot, 'compilations', plan.compilationId);
				mkdirSync(dir, { recursive: true });
				const bytes = Buffer.alloc(10, 0x63);
				writeFileSync(join(dir, 'output.mp4'), bytes);
				// Runs after the route's pre-render proof and before its post-render
				// re-proof, so a test can inject an in-root source swap.
				hoisted.duringRender?.();
				return {
					artifactUri: `file:///${plan.compilationId}/output.mp4`,
					sha256: hoisted.renderSha256 ?? hash('sha256').update(bytes).digest('hex'),
					byteLength: hoisted.renderByteLength ?? bytes.length
				};
			}
		};
	}
}));

vi.mock(hoisted.controlPlaneModule, () => ({
	requireLocalControlPlane: () => ({ store: {}, tenantRef: 'tenant-test' })
}));

import { POST } from '../../src/routes/api/compilation/finalize/+server';
import { compilationId } from '../../src/lib/compilation/final-wheel-artifacts';
import { MAX_LOCAL_JSON_BYTES } from '../../src/lib/server/local-request-guard';
import type { FinalReview } from '../../src/lib/compilation/draft';

const roots: string[] = [];

beforeEach(() => {
	const root = mkdtempSync(join(tmpdir(), 'finalize-route-'));
	roots.push(root);
	hoisted.artifactRoot = root;
	hoisted.plans.splice(0);
	hoisted.clips.splice(0);
	hoisted.audioTracks.splice(0);
	hoisted.getError = null;
	hoisted.renderError = null;
	hoisted.renderSha256 = null;
	hoisted.renderByteLength = null;
	hoisted.duringRender = null;
	hoisted.rendererOptions.splice(0);
	hoisted.record = { revision: 3, sha256: 'b'.repeat(64) };
	hoisted.finalReview = { playlist: { title: 'Gold Hour' } };
});

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function finalizeEvent(overrides: Record<string, unknown> = {}) {
	const request = new Request('http://127.0.0.1/api/compilation/finalize', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			projectId: 'project-gold-hour',
			expectedRevision: 3,
			finalReview: hoisted.finalReview,
			...overrides
		})
	});
	return {
		request,
		url: new URL(request.url),
		platform: { env: { MEDIA_STUDIO_RUNTIME: 'local' } }
	} as unknown as Parameters<typeof POST>[0];
}

function finalWheelPath(): string {
	const wheelId = compilationId(
		'project-gold-hour',
		hoisted.record.sha256,
		hoisted.finalReview as unknown as FinalReview
	);
	return join(hoisted.artifactRoot, 'compilations', wheelId, 'final-wheel.json');
}

describe('compilation finalize route', () => {
	it('generates the shared 32-hex compilation identity the render port requires', async () => {
		const response = await POST(finalizeEvent());
		const body = (await response.json()) as Record<string, unknown>;

		expect(response.status).toBe(200);
		expect(body.ok).toBe(true);
		expect(body.error).not.toBe('finalization_failed');
		expect(hoisted.plans).toHaveLength(1);
		expect(hoisted.plans[0].compilationId).toMatch(/^media-compilation-[a-f0-9]{32}$/);
		expect(body.compilationId).toBe(
			compilationId(
				'project-gold-hour',
				hoisted.record.sha256,
				hoisted.finalReview as unknown as FinalReview
			)
		);
	});

	it('passes the shared env contract and a bounded timeout to the renderer', async () => {
		const font = join(hoisted.artifactRoot, 'custom-label.ttf');
		writeFileSync(font, 'custom font');
		const previousFfmpeg = process.env.MEDIA_STUDIO_FFMPEG_PATH;
		const previousFont = process.env.MEDIA_STUDIO_COMPILATION_FONT_FILE;
		process.env.MEDIA_STUDIO_FFMPEG_PATH = '/opt/studio-ffmpeg';
		process.env.MEDIA_STUDIO_COMPILATION_FONT_FILE = font;
		try {
			const response = await POST(finalizeEvent());
			expect(response.status).toBe(200);
		} finally {
			if (previousFfmpeg === undefined) delete process.env.MEDIA_STUDIO_FFMPEG_PATH;
			else process.env.MEDIA_STUDIO_FFMPEG_PATH = previousFfmpeg;
			if (previousFont === undefined) delete process.env.MEDIA_STUDIO_COMPILATION_FONT_FILE;
			else process.env.MEDIA_STUDIO_COMPILATION_FONT_FILE = previousFont;
		}

		expect(hoisted.rendererOptions).toHaveLength(1);
		expect(hoisted.rendererOptions[0]).toMatchObject({
			ffmpegPath: '/opt/studio-ffmpeg',
			fontFile: font,
			width: 1920,
			height: 1080,
			frameRate: 24,
			timeoutMs: 600_000
		});
	});

	it('refuses a review that differs from the saved draft review', async () => {
		const event = finalizeEvent({ finalReview: { playlist: { title: 'Other' } } });
		const response = await POST(event);
		const payload = (await response.json()) as { error?: string };
		expect(response.status).toBe(409);
		expect(payload.error).toBe('final_review_stale');
		expect(hoisted.plans).toHaveLength(0);
	});

	it('does not fail finalization on an identity-shape error', async () => {
		const response = await POST(finalizeEvent());
		const body = (await response.json()) as { ok?: boolean; error?: string };

		expect(response.status).not.toBe(500);
		expect(body.ok).toBe(true);
		expect(body.error).toBeUndefined();
	});

	it('refuses a source whose bytes changed since the draft was saved', async () => {
		const file = join(hoisted.artifactRoot, 'clip.mp4');
		writeFileSync(file, 'replaced source');
		hoisted.clips.push({
			id: 'clip-one',
			filePath: file,
			sourceSha256: 'f'.repeat(64),
			originalFilePath: file,
			originalSha256: 'f'.repeat(64)
		});
		const response = await POST(finalizeEvent());
		const body = (await response.json()) as { ok: boolean; error: string; clipId?: string };
		expect(response.status).toBe(422);
		expect(body).toMatchObject({
			ok: false,
			error: 'finalization_source_digest_mismatch',
			error_class: 'finalization_source_digest_mismatch',
			clipId: 'clip-one'
		});
		expect(hoisted.plans).toHaveLength(0);
	});

	it('refuses an out-of-schema final plan with 422 before any renderer work', async () => {
		const file = join(hoisted.artifactRoot, 'clip.mp4');
		const bytes = 'approved source';
		writeFileSync(file, bytes);
		hoisted.clips.push({
			id: 'clip-one',
			filePath: file,
			sourceSha256: createHash('sha256').update(bytes).digest('hex'),
			// Past the render-plan schema cap (86_400s), so the built plan is
			// not one the renderer contract can express.
			durationSeconds: 90000
		});
		const response = await POST(finalizeEvent());
		const body = (await response.json()) as { ok: boolean; error: string; error_class?: string };

		expect(response.status).toBe(422);
		expect(body).toMatchObject({
			ok: false,
			error: 'final_plan_invalid',
			error_class: 'final_plan_invalid'
		});
		expect(hoisted.plans).toHaveLength(0);
	});

	it('returns the draft refusal class and status instead of a 500', async () => {
		for (const [status, code] of [
			[404, 'compilation_draft_not_found'],
			[403, 'compilation_draft_tenant_mismatch'],
			[409, 'expected_project_revision_mismatch']
		] as const) {
			hoisted.getError = { status, code, message: code };
			const response = await POST(finalizeEvent());
			const body = (await response.json()) as { error: string };
			expect(response.status).toBe(status);
			expect(body.error).toBe(code);
		}
	});

	it('rejects malformed JSON as finalization_request_invalid', async () => {
		const event = finalizeEvent();
		const request = new Request('http://127.0.0.1/api/compilation/finalize', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: '{'
		});
		const response = await POST({ ...event, request, url: new URL(request.url) });
		const body = (await response.json()) as { ok: boolean; error: string };
		expect(response.status).toBe(400);
		expect(body).toMatchObject({
			ok: false,
			error: 'finalization_request_invalid',
			error_class: 'finalization_request_invalid',
			message: expect.any(String)
		});
	});

	it('refuses an oversized request body before parsing it', async () => {
		const request = {
			headers: new Headers({ 'content-length': String(MAX_LOCAL_JSON_BYTES + 1) }),
			body: null
		} as unknown as Request;
		const response = await POST({
			request,
			url: new URL('http://127.0.0.1/api/compilation/finalize'),
			platform: { env: { MEDIA_STUDIO_RUNTIME: 'local' } }
		} as never);
		expect(response.status).toBe(413);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'request_body_too_large',
			error_class: 'request_body_too_large'
		});
		expect(hoisted.plans).toHaveLength(0);
	});

	it('refuses a renderer result that does not match the bytes it wrote, before writing evidence', async () => {
		hoisted.renderSha256 = 'd'.repeat(64);
		const response = await POST(finalizeEvent());
		const body = (await response.json()) as { ok: boolean; error: string; error_class?: string };

		expect(response.status).toBe(409);
		expect(body).toMatchObject({
			ok: false,
			error: 'finalization_artifact_digest_mismatch',
			error_class: 'finalization_artifact_digest_mismatch'
		});
		expect(hoisted.plans).toHaveLength(1);
		expect(existsSync(finalWheelPath())).toBe(false);
	});

	it('refuses a source changed between the pre-render proof and the render', async () => {
		const file = join(hoisted.artifactRoot, 'clip.mp4');
		const bytes = 'approved source';
		writeFileSync(file, bytes);
		hoisted.clips.push({
			id: 'clip-one',
			filePath: file,
			sourceSha256: createHash('sha256').update(bytes).digest('hex')
		});
		hoisted.duringRender = () => writeFileSync(file, 'swapped during render');

		const response = await POST(finalizeEvent());
		const body = (await response.json()) as {
			ok: boolean;
			error: string;
			error_class?: string;
			clipId?: string;
		};

		expect(response.status).toBe(409);
		expect(body).toMatchObject({
			ok: false,
			error: 'finalization_source_changed_during_render',
			error_class: 'finalization_source_changed_during_render',
			clipId: 'clip-one'
		});
		expect(hoisted.plans).toHaveLength(1);
		expect(existsSync(finalWheelPath())).toBe(false);
	});

	it('classifies a renderer failure without leaking host paths', async () => {
		hoisted.renderError = new Error(
			'ffmpeg failed: /Users/operator/private/intake/clip.mp4 is unreadable'
		);
		const response = await POST(finalizeEvent());
		const body = (await response.json()) as {
			ok: boolean;
			error: string;
			error_class?: string;
			message: string;
		};

		expect(response.status).toBe(500);
		expect(body.ok).toBe(false);
		expect(body.error).toBe('finalization_failed');
		expect(body.error_class).toBe('finalization_failed');
		expect(body.message).toBe('The final wheel could not be rendered.');
		expect(JSON.stringify(body)).not.toContain('/Users/operator');
	});
});
