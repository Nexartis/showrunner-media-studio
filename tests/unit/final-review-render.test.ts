// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary

import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
	_FINAL_RENDER_RUNNER_SOURCE,
	_FINAL_RENDER_STATUS_SCHEMA,
	GET,
	POST,
	_evaluateFinalRenderStart,
	_finalRenderVerificationIsFresh,
	_idleFinalRenderStatus,
	_readFinalRenderStatus,
	_verifyFinalRenderArtifacts,
	_writeFinalRenderStatus,
	type FinalRenderProbe,
	type FinalRenderStatus
} from '../../src/routes/api/local/final-render/+server';
import {
	_buildFlaggedRows,
	_buildLeftoverRows,
	_formatUploadedAt,
	_mergeFinalReviewShows,
	type DjSetsManifest,
	type FinalReviewPageData,
	type FinalReviewSummary
} from '../../src/routes/final-review/+page.server';

function withTempDir<T>(run: (dir: string) => T): T {
	const dir = mkdtempSync(join(tmpdir(), 'final-review-'));
	try {
		return run(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

function writeBytes(path: string, text = 'video-bytes'): void {
	mkdirSync(join(path, '..'), { recursive: true });
	writeFileSync(path, text);
}

function compFile(dir: string, comp: string, kind: 'render' | 'master'): string {
	const suffix = kind === 'master' ? '-mastered' : '-v2';
	const path = join(dir, comp, `dj-sets-${comp}${suffix}.mp4`);
	writeBytes(path);
	return path;
}

const goodProbe: FinalRenderProbe = async () => ({
	durationSeconds: 1800.02,
	hasVideo: true,
	hasAudio: true
});

describe('final render status', () => {
	it('reads idle when no status file exists and round-trips an atomic write', () => {
		withTempDir((dir) => {
			const path = join(dir, 'final-render-status.json');
			expect(_readFinalRenderStatus(path)).toMatchObject({
				phase: 'idle',
				comp: null,
				error: null
			});
			const status: FinalRenderStatus = {
				..._idleFinalRenderStatus(),
				phase: 'rendering',
				comp: 'comp-02',
				startedAt: '2026-11-26T23:00:00.000Z',
				updatedAt: '2026-11-26T23:01:00.000Z'
			};
			_writeFinalRenderStatus(path, status);
			expect(_readFinalRenderStatus(path)).toMatchObject({
				schema: _FINAL_RENDER_STATUS_SCHEMA,
				phase: 'rendering',
				comp: 'comp-02'
			});
		});
	});

	it('reports an unreadable status file as failed, never idle', () => {
		withTempDir((dir) => {
			const path = join(dir, 'final-render-status.json');
			writeFileSync(path, 'not json');
			expect(_readFinalRenderStatus(path)).toMatchObject({
				phase: 'failed',
				error: 'final_render_status_unreadable'
			});
		});
	});
});

describe('final render start gate', () => {
	const now = Date.parse('2026-11-26T23:00:00.000Z');

	it('refuses a fresh in-flight run and allows a stale or forced retry', () => {
		const fresh: FinalRenderStatus = {
			..._idleFinalRenderStatus(),
			phase: 'rendering',
			updatedAt: '2026-11-26T22:50:00.000Z'
		};
		expect(_evaluateFinalRenderStart(fresh, now).ok).toBe(false);
		expect(_evaluateFinalRenderStart(fresh, now).code).toBe('final_render_in_progress');

		const stale: FinalRenderStatus = {
			...fresh,
			updatedAt: '2026-11-26T15:00:00.000Z'
		};
		expect(_evaluateFinalRenderStart(stale, now).ok).toBe(true);
		expect(_evaluateFinalRenderStart(fresh, now, true).ok).toBe(true);
		expect(_evaluateFinalRenderStart(_idleFinalRenderStatus(), now).ok).toBe(true);
	});
});

describe('final render verification', () => {
	it('accepts every render and master with a video stream, audio stream and exact duration', async () => {
		await withTempDirAsync(async (dir) => {
			compFile(dir, 'comp-01', 'render');
			compFile(dir, 'comp-01', 'master');
			const verification = await _verifyFinalRenderArtifacts({
				outDir: dir,
				comps: ['comp-01'],
				targetSeconds: 1800,
				probe: goodProbe
			});
			expect(verification.ok).toBe(true);
			expect(verification.artifacts).toHaveLength(2);
			expect(verification.failures).toEqual([]);
		});
	});

	it('fails on a missing master, a duration mismatch and a missing audio stream', async () => {
		await withTempDirAsync(async (dir) => {
			compFile(dir, 'comp-01', 'render');
			const missingMaster = await _verifyFinalRenderArtifacts({
				outDir: dir,
				comps: ['comp-01'],
				targetSeconds: 1800,
				probe: goodProbe
			});
			expect(missingMaster.ok).toBe(false);
			expect(missingMaster.failures.some((line) => line.includes('artifact_missing'))).toBe(true);

			compFile(dir, 'comp-01', 'master');
			const wrongDuration = await _verifyFinalRenderArtifacts({
				outDir: dir,
				comps: ['comp-01'],
				targetSeconds: 1800,
				probe: async () => ({ durationSeconds: 1700, hasVideo: true, hasAudio: true })
			});
			expect(wrongDuration.ok).toBe(false);
			expect(
				wrongDuration.failures.every((line) => line.includes('duration_out_of_tolerance'))
			).toBe(true);

			const noAudio = await _verifyFinalRenderArtifacts({
				outDir: dir,
				comps: ['comp-01'],
				targetSeconds: 1800,
				probe: async () => ({ durationSeconds: 1800, hasVideo: true, hasAudio: false })
			});
			expect(noAudio.failures.some((line) => line.includes('audio_stream_missing'))).toBe(true);
		});
	});

	it('fails closed with no manifest comps and keeps a verification fresh only for unchanged bytes', async () => {
		await withTempDirAsync(async (dir) => {
			const empty = await _verifyFinalRenderArtifacts({
				outDir: dir,
				comps: [],
				targetSeconds: 1800,
				probe: goodProbe
			});
			expect(empty.ok).toBe(false);
			expect(empty.failures).toEqual(['manifest_missing_or_empty']);

			const render = compFile(dir, 'comp-01', 'render');
			const master = compFile(dir, 'comp-01', 'master');
			const verification = await _verifyFinalRenderArtifacts({
				outDir: dir,
				comps: ['comp-01'],
				targetSeconds: 1800,
				probe: goodProbe
			});
			const status: FinalRenderStatus = {
				..._idleFinalRenderStatus(),
				phase: 'done',
				verified: true,
				verification
			};
			expect(_finalRenderVerificationIsFresh(status, dir, ['comp-01'])).toBe(true);

			const future = new Date(Date.parse(verification.checkedAt) + 30_000);
			utimesSync(render, future, future);
			utimesSync(master, future, future);
			expect(_finalRenderVerificationIsFresh(status, dir, ['comp-01'])).toBe(false);
		});
	});

	it('documents the exact render and master commands in the detached runner', () => {
		expect(_FINAL_RENDER_RUNNER_SOURCE).toContain('scripts/dj-sets-build-compilations-v2.mts');
		expect(_FINAL_RENDER_RUNNER_SOURCE).toContain("'--all'");
		expect(_FINAL_RENDER_RUNNER_SOURCE).toContain('scripts/dj-sets-master.mts');
		expect(_FINAL_RENDER_RUNNER_SOURCE).toContain("'--target'");
		expect(_FINAL_RENDER_RUNNER_SOURCE).toContain("'publication'");
		expect(_FINAL_RENDER_RUNNER_SOURCE).toContain('verification_failed');
	});
});

describe('final review read model', () => {
	it('merges the summary clips with the manifest bumpers, bookends and artifacts', async () => {
		await withTempDirAsync(async (dir) => {
			const master = compFile(dir, 'comp-01', 'master');
			const summary: FinalReviewSummary = {
				targetSeconds: 1800,
				cleanClips: 1,
				flagged: 0,
				premieres: 1,
				endBumper: 'TheBass_Bumper.mp4',
				premiereBumper: 'Premier_Bumper.mp4',
				comps: [
					{
						index: 1,
						title: 'Compilation 01',
						clipCount: 1,
						bumperCount: 2,
						premieres: 1,
						generatedSeconds: 33.4,
						exact: true,
						noTrim: true,
						clips: [
							{
								name: 'A.mp4',
								creator: 'Artist',
								uploadedAt: '2026-11-26T20:44:01.000Z',
								premiere: true,
								durationSeconds: 690.37
							}
						]
					}
				]
			};
			const manifest: DjSetsManifest = {
				targetSeconds: 1800,
				comps: [
					{
						index: 1,
						title: 'Compilation 01',
						clipCount: 1,
						bumperCount: 2,
						premieres: 1,
						generatedSeconds: 33.4,
						totalFrames: 54_000,
						exact: true,
						noTrim: true,
						endBumper: 'TheBass_Bumper.mp4',
						premiereBumper: 'Premier_Bumper.mp4',
						segments: [
							{ kind: 'generated', id: 'generated-aimvc-intro' },
							{ kind: 'bumper', id: '/b/Premier_Bumper.mp4' },
							{ kind: 'clip', id: '/c/A.mp4' },
							{ kind: 'bumper', id: '/b/TheBass_Bumper.mp4' },
							{ kind: 'bumper', id: '/b/TheBass_Bumper.mp4' }
						]
					}
				]
			};
			const shows = _mergeFinalReviewShows(summary, manifest, dir);
			expect(shows).toHaveLength(1);
			expect(shows[0]).toMatchObject({
				id: 'comp-01',
				title: 'Compilation 01',
				introSeconds: 33.4,
				totalFrames: 54_000,
				endBumper: 'TheBass_Bumper.mp4',
				premiereBumper: 'Premier_Bumper.mp4',
				bumpers: ['Premier_Bumper.mp4', 'TheBass_Bumper.mp4'],
				preferredArtifactPath: master
			});
			expect(shows[0]?.clips[0]).toMatchObject({ name: 'A.mp4', creator: 'Artist', premiere: true });
			expect(shows[0]?.artifacts.master.exists).toBe(true);
			expect(statSync(master).size).toBeGreaterThan(0);
		});
	});

	it('builds flagged, skipped and leftover rows without inventing upload dates', () => {
		const summary: FinalReviewSummary = {
			flaggedVideos: [
				{ name: 'a.mp4', issues: ['no_showrunner_metadata'] },
				{ name: 'skip.mp4', issues: [] }
			]
		};
		const manifest: DjSetsManifest = {
			flagged: [
				{
					name: 'a.mp4',
					issues: ['no_showrunner_metadata'],
					matched: false,
					uploadedAt: null,
					premiere: false
				}
			],
			skipped: [{ path: '/c/skip.mp4', durationSeconds: 3044.1 }],
			leftover: [{ path: '/c/left.mp4', durationSeconds: 291.166667 }]
		};
		const flagged = _buildFlaggedRows(summary, manifest);
		expect(flagged.map((row) => row.name)).toEqual(['a.mp4', 'skip.mp4']);
		expect(flagged[0]).toMatchObject({
			issues: ['no_showrunner_metadata'],
			uploadedAt: null,
			uploadedAtLabel: 'unknown',
			excluded: true
		});
		expect(flagged[1]?.excluded).toBe(true);
		expect(_buildLeftoverRows(manifest.leftover)).toEqual([
			{ name: 'left.mp4', durationSeconds: 291.166667 }
		]);
		expect(_buildLeftoverRows(manifest.skipped)).toEqual([
			{ name: 'skip.mp4', durationSeconds: 3044.1 }
		]);
	});

	it('formats upload dates deterministically in UTC', () => {
		const label = _formatUploadedAt('2026-11-26T20:44:01.000Z');
		expect(label).toContain('Nov 26, 2026');
		expect(label).toContain('20:44');
		expect(label).toContain('UTC');
		expect(_formatUploadedAt(null)).toBe('unknown');
	});
});

describe('final render status endpoint', () => {
	it('refuses non-local callers before touching the filesystem', async () => {
		const response = await GET({
			request: new Request('http://127.0.0.1:5176/api/local/final-render'),
			url: new URL('http://127.0.0.1:5176/api/local/final-render'),
			locals: {},
			platform: { env: { MEDIA_STUDIO_RUNTIME: 'cloudflare' } }
		} as never);
		expect(response.status).toBe(503);
		await expect(response.json()).resolves.toMatchObject({ error: 'local_sqlite_unavailable' });
	});


	it('refuses a fresh in-flight status without spawning another runner', async () => {
		await withTempDirAsync(async (dir) => {
			const outDir = join(dir, 'dj-sets-drafts-v2');
			mkdirSync(outDir, { recursive: true });
			writeFileSync(
				join(dir, 'final-render-status.json'),
				JSON.stringify({
					schema: _FINAL_RENDER_STATUS_SCHEMA,
					phase: 'rendering',
					comp: 'comp-01',
					startedAt: new Date().toISOString(),
					updatedAt: new Date().toISOString(),
					error: null
				})
			);
			const response = await POST({
				request: new Request('http://127.0.0.1:5176/api/local/final-render', { method: 'POST' }),
				url: new URL('http://127.0.0.1:5176/api/local/final-render'),
				locals: {
					user: { isAuthenticated: true, id: 'local-sidecar-operator' },
					tenantRef: 'tenant-local',
					platformServices: { localControlPlane: {} }
				},
				platform: {
					env: {
						MEDIA_STUDIO_RUNTIME: 'local',
						MEDIA_STUDIO_ARTIFACT_ROOT: dir,
						DJ_SETS_OUT: outDir
					}
				}
			} as never);
			expect(response.status).toBe(409);
			await expect(response.json()).resolves.toMatchObject({
				error: 'final_render_in_progress'
			});
		});
	});

	it('serves idle status to the authenticated loopback local operator', async () => {
		await withTempDirAsync(async (dir) => {
			const outDir = join(dir, 'dj-sets-drafts-v2');
			mkdirSync(outDir, { recursive: true });
			const response = await GET({
				request: new Request('http://127.0.0.1:5176/api/local/final-render'),
				url: new URL('http://127.0.0.1:5176/api/local/final-render'),
				locals: {
					user: { isAuthenticated: true, id: 'local-sidecar-operator' },
					tenantRef: 'tenant-local',
					platformServices: { localControlPlane: {} }
				},
				platform: {
					env: {
						MEDIA_STUDIO_RUNTIME: 'local',
						MEDIA_STUDIO_ARTIFACT_ROOT: dir,
						DJ_SETS_OUT: outDir
					}
				}
			} as never);
			expect(response.status).toBe(200);
			const body = (await response.json()) as {
				status: FinalRenderStatus;
				stalled: boolean;
				comps: string[];
			};
			expect(body.status.phase).toBe('idle');
			expect(body.stalled).toBe(false);
			expect(body.comps).toEqual([]);
		});
	});
});

async function withTempDirAsync<T>(run: (dir: string) => Promise<T>): Promise<T> {
	const dir = mkdtempSync(join(tmpdir(), 'final-review-'));
	try {
		return await run(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

describe('final review integration with the current artifacts', () => {
	const summaryPath = join(process.cwd(), '.media-studio/artifacts/dj-sets-drafts-v2/compilation-summary.json');

	it.skipIf(!existsSync(summaryPath))(
		'loads the real compilation summary, manifest leftovers and render status',
		async () => {
			const { load } = await import('../../src/routes/final-review/+page.server');
			const data = (await load({ platform: undefined } as never)) as unknown as FinalReviewPageData;
			expect(data.available).toBe(true);
			expect(Array.isArray(data.shows)).toBe(true);
			expect(Array.isArray(data.leftover)).toBe(true);
			expect(data.summaryPath.endsWith('compilation-summary.json')).toBe(true);
			expect(data.statusPath.endsWith('final-render-status.json')).toBe(true);
			expect(data.delivery.deliverRoute).toBe('/api/local/dj-mix/deliver');
			expect(data.delivery.submitRoute).toBe('/api/local/dj-mix/submit');
			expect(data.delivery.showrunnerSubmitRoute).toBe('/api/showrunner-delivery/submit');
			expect(data.delivery.channelHref).toBe('/studio');
			expect(renderRoute(data.render.phase)).toBeTruthy();
		}
	);

	function renderRoute(phase: string): boolean {
		return ['idle', 'rendering', 'mastering', 'done', 'failed'].includes(phase);
	}
});
