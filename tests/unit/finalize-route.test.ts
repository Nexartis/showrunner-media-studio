// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
	artifactRoot: '',
	plans: [] as Array<{ compilationId: string }>,
	finalReview: { playlist: { title: 'Gold Hour' } },
	renderError: null as Error | null,
	renderModule: `${process.cwd()}/mcp/native-compilation-render.ts`,
	controlPlaneModule: `${process.cwd()}/src/routes/api/local/_control-plane.ts`
}));

vi.mock('$lib/config/runtime', () => ({
	isLocalRuntime: () => true
}));

vi.mock('$lib/server/media-boundary', () => ({
	resolveMediaRoots: () => ({ artifactRoot: hoisted.artifactRoot, roots: [hoisted.artifactRoot] })
}));

vi.mock('$lib/server/compilation-drafts', () => ({
	createCompilationDraftService: () => ({
		get: () => ({
			record: { revision: 3, sha256: 'b'.repeat(64) },
			draft: { clips: [], audioTracks: [], finalReview: hoisted.finalReview }
		})
	})
}));

vi.mock('$lib/compilation/draft', () => ({
	finalReviewSchema: {
		safeParse: (value: unknown) =>
			value && typeof value === 'object'
				? { success: true, data: value }
				: { success: false, error: { message: 'invalid' } }
	}
}));

vi.mock('$lib/compilation/final-review', () => ({
	evaluateFinalReview: () => ({ ready: true }),
	buildFinalPlan: (_draft: unknown, _review: unknown, compilationId: string) => ({
		compilationId,
		segments: [],
		totalDurationSeconds: 0
	}),
	buildPlaylistHandoff: () => ({ schema: 'aimvs-showrunner-playlist-handoff/v1' })
}));

vi.mock(hoisted.renderModule, () => ({
	createNativeCompilationRenderPort: () => ({
		async render(plan: { compilationId: string }) {
			if (hoisted.renderError) throw hoisted.renderError;
			hoisted.plans.push(plan);
			return {
				artifactUri: `file:///${plan.compilationId}/output.mp4`,
				sha256: 'c'.repeat(64),
				byteLength: 10
			};
		}
	})
}));

vi.mock(hoisted.controlPlaneModule, () => ({
	requireLocalControlPlane: () => ({ store: {}, tenantRef: 'tenant-test' })
}));

import { POST } from '../../src/routes/api/compilation/finalize/+server';

const roots: string[] = [];

beforeEach(() => {
	const root = mkdtempSync(join(tmpdir(), 'finalize-route-'));
	roots.push(root);
	hoisted.artifactRoot = root;
	hoisted.plans.splice(0);
	hoisted.renderError = null;
});

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function finalizeEvent() {
	const request = new Request('http://127.0.0.1/api/compilation/finalize', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			projectId: 'project-gold-hour',
			expectedRevision: 3,
			finalReview: hoisted.finalReview
		})
	});
	return {
		request,
		url: new URL(request.url),
		platform: { env: { MEDIA_STUDIO_RUNTIME: 'local' } }
	} as unknown as Parameters<typeof POST>[0];
}

describe('compilation finalize route', () => {
	it('generates the 32-hex compilation identity the render port requires', async () => {
		const response = await POST(finalizeEvent());
		const body = (await response.json()) as Record<string, unknown>;

		expect(response.status).toBe(200);
		expect(body.ok).toBe(true);
		expect(body.error).not.toBe('finalization_failed');
		expect(hoisted.plans).toHaveLength(1);
		expect(hoisted.plans[0].compilationId).toMatch(/^media-compilation-[a-f0-9]{32}$/);
	});

	it('refuses a review that differs from the saved draft review', async () => {
		const event = finalizeEvent();
		const body = await event.request.json();
		const request = new Request('http://127.0.0.1/api/compilation/finalize', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ ...body, finalReview: { playlist: { title: 'Other' } } })
		});
		const response = await POST({ ...event, request, url: new URL(request.url) });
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

	it('classifies a renderer failure without leaking host paths', async () => {
		hoisted.renderError = new Error(
			'ffmpeg failed: /Users/operator/private/intake/clip.mp4 is unreadable'
		);
		const response = await POST(finalizeEvent());
		const body = (await response.json()) as { ok: boolean; error: string; message: string };

		expect(response.status).toBe(500);
		expect(body.ok).toBe(false);
		expect(body.error).toBe('finalization_failed');
		expect(body.message).toBe('The final wheel could not be rendered.');
		expect(JSON.stringify(body)).not.toContain('/Users/operator');
	});
});
