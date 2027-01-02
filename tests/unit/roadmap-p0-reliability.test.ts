// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fetchLiveShowrunnerCommand } from '$lib/server/showrunner-live';
import { openBrandingReviewStore } from '$lib/server/branding-reviews';
import { AgentOsSessionHub } from '$lib/server/agent-os/session-hub';
import { createShowCompilerEngine } from '$lib/server/show-compiler/engine';
import { ShowrunnerAutopilot } from '$lib/server/showrunner-autopilot';

describe('48-hour reliability & operator UX roadmap fixes', () => {
	let workDir: string;
	const origEnv: Record<string, string | undefined> = {};

	beforeEach(() => {
		workDir = mkdtempSync(join(tmpdir(), 'studio-roadmap-p0-'));
		for (const key of [
			'MEDIA_STUDIO_AGENT_OS_DIR',
			'MEDIA_STUDIO_CONTROL_PLANE_DB',
			'MEDIA_STUDIO_DISABLE_AUTOPILOT'
		]) {
			origEnv[key] = process.env[key];
		}
		process.env.MEDIA_STUDIO_AGENT_OS_DIR = workDir;
		process.env.MEDIA_STUDIO_DISABLE_AUTOPILOT = '1';
	});

	afterEach(() => {
		for (const [key, val] of Object.entries(origEnv)) {
			if (val === undefined) delete process.env[key];
			else process.env[key] = val;
		}
		rmSync(workDir, { recursive: true, force: true });
	});

	it('P0-1: stops assignment pagination early once all fetched recent content DIDs are covered', async () => {
		const sessionPath = join(workDir, 'showrunner-connection.json');
		writeFileSync(
			sessionPath,
			JSON.stringify({
				schemaVersion: 1,
				showrunnerBaseUrl: 'https://musicvideoshow.ai',
				plane: 'prod',
				email: 'operator@musicvideoshow.ai',
				accessToken: 'tok-test-123',
				refreshToken: 'ref-test-123',
				expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
				connectedAt: new Date().toISOString(),
				updatedAt: new Date().toISOString()
			})
		);

		const scid = 'QmPX4ctaK8QLjG6gH9bNBcgCED6try8vGywxQ1pXNvE5xw';
		const recentDidA = `did:webvh:${scid}:did.ocmeregistry.com:content:upload-recent-a`;
		const recentDidB = `did:webvh:${scid}:did.ocmeregistry.com:content:upload-recent-b`;
		let extraAssignmentPagesCalled = 0;

		const fullPage0Assignments = [
			{ contentDid: recentDidA, status: 'assigned', createdAt: new Date().toISOString() },
			{ contentDid: recentDidB, status: 'branded_approved', createdAt: new Date().toISOString() },
			...Array.from({ length: 198 }, (_, idx) => ({
				contentDid: `did:webvh:${scid}:did.ocmeregistry.com:content:older-${idx}`,
				status: 'archived',
				createdAt: new Date(Date.now() - (idx + 1) * 3_600_000).toISOString()
			}))
		];

		const mockFetch: typeof fetch = async (input) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (url.includes('/api/showrunner/content/list')) {
				return Response.json({
					success: true,
					data: [
						{
							did: recentDidA,
							title: 'New Upload A',
							creatorName: 'Creator A',
							surfaceClass: 'personal_upload',
							createdAt: new Date().toISOString()
						},
						{
							did: recentDidB,
							title: 'Approved Upload B',
							creatorName: 'Creator B',
							surfaceClass: 'personal_upload',
							createdAt: new Date().toISOString()
						}
					]
				});
			}
			if (url.includes('/api/showrunner/assignments?limit=200&offset=')) {
				extraAssignmentPagesCalled += 1;
				return new Response('should not be fetched once all recent contents are covered', {
					status: 500
				});
			}
			if (url.includes('/api/showrunner/assignments?limit=200')) {
				return Response.json({ success: true, data: fullPage0Assignments });
			}
			return new Response('not found', { status: 404 });
		};

		const result = await fetchLiveShowrunnerCommand({
			mode: 'local',
			baseUrl: 'https://musicvideoshow.ai',
			sessionPath,
			fetchFn: mockFetch
		});

		expect(result.source).toBe('live');
		expect(result.partialPagination).toBeUndefined();
		expect(result.assignmentsIncomplete).toBeUndefined();
		expect(extraAssignmentPagesCalled).toBe(0);
		expect(result.items).toHaveLength(2);
		expect(result.items.find((i) => i.contentDid === recentDidA)?.status).toBe('pending_review');
		expect(result.items.find((i) => i.contentDid === recentDidB)?.status).toBe('approved');
	});

	it('P0-3: creates and deletes comp-100+ cleanly even when comp-99 is occupied in broadcast state', async () => {
		const outDir = join(workDir, 'dj-sets-drafts-v2');
		mkdirSync(outDir, { recursive: true });
		writeFileSync(
			join(outDir, 'broadcast-publish-state.json'),
			JSON.stringify({
				schema: 'aimvs-broadcast-publish-state/v1',
				updatedAt: new Date().toISOString(),
				records: {
					'comp-99': {
						compId: 'comp-99',
						title: 'Historical Wheel 99',
						phase: 'published_to_broadcaster'
					}
				}
			})
		);

		const engine = createShowCompilerEngine({ out: outDir, repoRoot: workDir });
		const stateRes = await engine.handle(new Request('http://127.0.0.1/state'), '/state');
		const stateBody = (await stateRes.json()) as { revision: number };

		const createRes = await engine.handle(
			new Request('http://127.0.0.1/compilations', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					title: 'Wheel 100 Beyond Ceiling',
					revision: stateBody.revision,
					targetMinutes: 30
				})
			}),
			'/compilations'
		);
		expect(createRes.status).toBe(201);
		const created = (await createRes.json()) as {
			ok: boolean;
			revision: number;
			compilation: { id: string; title: string };
		};
		expect(created.ok).toBe(true);
		expect(created.compilation.id).toBe('comp-100');

		const deleteRes = await engine.handle(
			new Request(
				`http://127.0.0.1/compilations?compId=comp-100&revision=${created.revision}`,
				{ method: 'DELETE' }
			),
			'/compilations'
		);
		expect(deleteRes.status).toBe(200);
		const deleted = (await deleteRes.json()) as { ok: boolean };
		expect(deleted.ok).toBe(true);
	});

	it('P0-5: atomically promotes re-branded needs_correction items to pending without touching approved/held/blank-handle rows', () => {
		const dbPath = join(workDir, 'branding-reviews.db');
		const store = openBrandingReviewStore(dbPath);
		try {
			const shaFix = 'a'.repeat(64);
			const shaNoHandle = 'b'.repeat(64);
			const shaHeld = 'c'.repeat(64);

			store.upsert({
				sourceSha256: shaFix,
				sourcePath: '/tmp/fix.mp4',
				title: 'Fixed Track',
				artist: 'Artist A',
				handle: 'X: @artista',
				platform: 'X',
				template: 'collection-standard',
				decision: 'needs_correction',
				researchStatus: 'verified',
				reviewerName: 'Operator'
			});
			store.upsert({
				sourceSha256: shaNoHandle,
				sourcePath: '/tmp/nohandle.mp4',
				title: 'Missing Handle',
				artist: 'Artist B',
				handle: '',
				platform: 'X',
				template: 'collection-standard',
				decision: 'needs_correction',
				researchStatus: 'unverified',
				reviewerName: 'Auto-Pilot'
			});
			store.upsert({
				sourceSha256: shaHeld,
				sourcePath: '/tmp/held.mp4',
				title: 'Held Track',
				artist: 'Artist C',
				handle: 'X: @artistc',
				platform: 'X',
				template: 'collection-standard',
				decision: 'held',
				researchStatus: 'verified',
				reviewerName: 'Operator'
			});

			const promoted = store.promoteNeedsCorrectionToPending(shaFix);
			expect(promoted?.decision).toBe('pending');
			expect(promoted?.handle).toBe('X: @artista');
			expect(promoted?.reviewerName).toBe('Operator');

			expect(store.promoteNeedsCorrectionToPending(shaNoHandle)).toBeNull();
			expect(store.get(shaNoHandle)?.decision).toBe('needs_correction');

			expect(store.promoteNeedsCorrectionToPending(shaHeld)).toBeNull();
			expect(store.get(shaHeld)?.decision).toBe('held');
		} finally {
			store.close();
		}
	});

	it('P1-4: persists editorial policy across AgentOsSessionHub restarts and enforces noHolidayBumpers', () => {
		const hub1 = new AgentOsSessionHub();
		const initial = hub1.getEditorialPolicy();
		expect(initial.excludePremieres).toBe(true);
		expect(initial.noHolidayBumpers).toBe(true);
		expect(initial.bumperTheme).toBe('standard');

		const updated = hub1.updateEditorialPolicy({
			excludePremieres: false,
			noHolidayBumpers: true,
			bumperTheme: 'holiday',
			recencyPriorityDays: 14,
			notes: 'Premieres showcase tonight'
		});
		expect(updated.excludePremieres).toBe(false);
		// noHolidayBumpers=true must override bumperTheme='holiday' back to 'standard'
		expect(updated.bumperTheme).toBe('standard');
		expect(updated.recencyPriorityDays).toBe(14);
		hub1.close();

		const hub2 = new AgentOsSessionHub();
		const reloaded = hub2.getEditorialPolicy();
		expect(reloaded.excludePremieres).toBe(false);
		expect(reloaded.noHolidayBumpers).toBe(true);
		expect(reloaded.bumperTheme).toBe('standard');
		expect(reloaded.recencyPriorityDays).toBe(14);
		expect(reloaded.notes).toBe('Premieres showcase tonight');
		hub2.close();
	});

	it('P0-2: quarantines poison-pill branding jobs that report failure via results.json reason field', () => {
		const jobId = 'brand-20270102000100-poison';
		const jobDir = join(workDir, 'branding-jobs', jobId);
		mkdirSync(jobDir, { recursive: true });
		const sha = 'e'.repeat(64);
		const resultsPath = join(jobDir, 'results.json');
		const manifestPath = join(jobDir, 'manifest.json');
		writeFileSync(
			resultsPath,
			JSON.stringify({
				results: [
					{
						sourceSha256: sha,
						title: 'Who Bring Back di Dance',
						status: 'failed',
						reason: 'branding_picture_clock_mismatch'
					}
				]
			})
		);
		writeFileSync(manifestPath, JSON.stringify([{ sourceSha256: sha, title: 'Who Bring Back di Dance' }]));

		const autopilot = new ShowrunnerAutopilot();
		const internal = autopilot as unknown as {
			observeRebrandJobOutcome: (job: Record<string, unknown>) => void;
			brandCooldown: {
				isCoolingDown: (key: string) => boolean;
				getState: (key: string) => { lastDisposition: string; lastError: string } | null;
			};
		};
		internal.observeRebrandJobOutcome({
			id: jobId,
			status: 'failed',
			startedAt: new Date(Date.now() - 120_000).toISOString(),
			completedAt: new Date(Date.now() - 60_000).toISOString(),
			resultsPath,
			manifestPath,
			error: 'branding_job_exited: 1'
		});

		expect(internal.brandCooldown.isCoolingDown(sha)).toBe(true);
		const state = internal.brandCooldown.getState(sha);
		expect(state?.lastDisposition).toBe('permanent');
		expect(state?.lastError).toContain('branding_picture_clock_mismatch');
	});
});
