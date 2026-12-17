// SPDX-License-Identifier: MIT
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { reviewVideo } from '../fixtures/review-video';
import {
	brandingStore,
	closeBrandingStore,
	saveBrandingReview,
	listBrandingReviews
} from '../../src/lib/server/branding-service';
import { createShowCompilerEngine } from '../../src/lib/server/show-compiler/engine';
import { getShowrunnerBrandedUploadManager } from '../../src/lib/server/showrunner-branded-upload';
import { GET as media } from '../../src/routes/api/branding/media/+server';

it('requires fresh review for legacy decisions and same-label replacements across queue, sync and upload', async () => {
	const base = mkdtempSync(join(tmpdir(), 'branding-binding-'));
	try {
		const root = join(base, 'incoming'),
			jobs = join(base, 'jobs'),
			out = join(base, 'output');
		mkdirSync(root);
		mkdirSync(jobs);
		vi.stubEnv('MEDIA_STUDIO_BRANDING_DB_PATH', join(base, 'branding.db'));
		vi.stubEnv('MEDIA_STUDIO_INCOMING_ROOT', root);
		vi.stubEnv('MEDIA_STUDIO_BRANDING_JOBS_ROOT', jobs);
		vi.stubEnv('MEDIA_STUDIO_ARTIFACT_ROOT', join(base, 'artifacts'));
		vi.stubEnv('MEDIA_STUDIO_BRANDING_HASH_CACHE', join(base, 'hashes.json'));
		vi.stubEnv('MEDIA_STUDIO_SOURCE_ROOTS_JSON', JSON.stringify([root]));
		vi.stubEnv('MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH', join(base, 'no-session.json'));
		const runtime = { MEDIA_STUDIO_SOURCE_ROOTS_JSON: JSON.stringify([root]) };
		const path = join(root, 'clip.mp4');
		const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');
		reviewVideo(path);
		rmSync(join(root, '_branded_fixture'), { recursive: true });
		const input = {
			sourceSha256: sha(path),
			sourcePath: path,
			title: 'On Air',
			artist: 'A',
			handle: 'X: @onair',
			template: 'collection-standard'
		};
		const first = brandingStore().upsert({
			...input,
			decision: 'approved',
			researchStatus: 'verified',
			research: { status: 'verified' }
		});
		function batch(id: string, color: string) {
			const dest = join(root, '_branded_curated_' + id),
				job = join(jobs, 'brand-' + id);
			mkdirSync(dest);
			mkdirSync(job);
			const file = join(dest, 'clip__collection-standard.mp4');
			execFileSync('ffmpeg', [
				'-v',
				'error',
				'-f',
				'lavfi',
				'-i',
				'color=c=' + color + ':s=320x180:r=24:d=1',
				'-f',
				'lavfi',
				'-i',
				'sine=frequency=440:d=1',
				'-c:v',
				'libx264',
				'-threads',
				'1',
				'-pix_fmt',
				'yuv420p',
				'-c:a',
				'aac',
				file
			]);
			writeFileSync(
				join(job, 'results.json'),
				JSON.stringify({
					results: [
						{
							sourceSha256: input.sourceSha256,
							title: input.title,
							creator: input.artist,
							handles: input.handle,
							preset: input.template,
							outputFile: file,
							status: 'branded',
							sha256: sha(file)
						}
					]
				})
			);
			return file;
		}
		const fetchFn = vi.fn(async () => {
			throw new Error('unexpected request');
		});
		const engine = createShowCompilerEngine({
			out,
			repoRoot: process.cwd(),
			baseApiPath: '/api/local/show-compiler',
			fetchFn
		});
		const visible = () =>
			listBrandingReviews(runtime).items.find((item) => item.sourceSha256 === input.sourceSha256)!;
		async function check(count: number) {
			const res = await engine.handle(
				new Request('http://127.0.0.1/api/local/show-compiler/sync-local', { method: 'POST' }),
				'sync-local'
			);
			expect(res.status).toBe(200);
			const rows = JSON.parse(readFileSync(join(out, 'catalog-v2.json'), 'utf8')).items;
			expect(rows).toHaveLength(count);
			const summary = await getShowrunnerBrandedUploadManager().inspectSyncSummary(
				runtime,
				fetchFn
			);
			expect(summary.totalApprovedBranded).toBe(count);
			expect(fetchFn).not.toHaveBeenCalled();
			return rows[0];
		}
		const f1 = batch('20250101000000-aaaaaa', 'red');
		expect(visible()).toMatchObject({ decision: 'pending', approvalRefresh: 'legacy' });
		expect(brandingStore().get(input.sourceSha256)?.decision).toBe('approved');
		await check(0);
		const save = (expectedUpdatedAt: string, expectedPreviewSha256: string) =>
			saveBrandingReview(runtime, {
				...input,
				decision: 'approved',
				expectedUpdatedAt,
				expectedPreviewSha256
			});
		const saved = save(first.updatedAt, sha(f1));
		closeBrandingStore();
		expect(visible().decision).toBe('approved');
		expect((await check(1)).sha256).toBe(sha(f1));
		const f2 = batch('20250101000001-bbbbbb', 'green');
		expect(sha(f1)).not.toBe(sha(f2));
		expect(visible()).toMatchObject({
			decision: 'pending',
			approvalRefresh: 'changed',
			previewSha256: sha(f2)
		});
		expect(() => save(saved.updatedAt, sha(f1))).toThrow(/preview changed/i);
		const request = new Request(
			'http://127.0.0.1/api/branding/media?variant=branded&sha=' +
				input.sourceSha256 +
				'&preview=' +
				sha(f1)
		);
		const response = await media({
			request,
			url: new URL(request.url),
			platform: { env: { ...runtime, MEDIA_STUDIO_RUNTIME: 'local', ENVIRONMENT: 'local' } },
			locals: {
				user: { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['owner'] },
				tenantRef: 'local-musicvideoshow',
				platformServices: { localControlPlane: {} }
			}
		} as never);
		expect(response.status).toBe(409);
		await check(0);
		const saved2 = save(saved.updatedAt, sha(f2));
		expect((await check(1)).sha256).toBe(sha(f2));
		writeFileSync(f2, readFileSync(f1));
		expect(visible()).toMatchObject({ decision: 'pending', brandedPath: null });
		expect(brandingStore().get(input.sourceSha256)?.approvedPreviewSha256).toBe(
			saved2.approvedPreviewSha256
		);
		await check(0);
	} finally {
		closeBrandingStore();
		vi.unstubAllEnvs();
		rmSync(base, { recursive: true, force: true });
	}
}, 30_000);
