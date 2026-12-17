// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { writeStoredDesktopSession } from '../../src/lib/server/local-showrunner-session';
import { brandedOutputPath } from '../../scripts/brand-showrunner-video.mjs';
import { extractContentDidFromEncodedFileName } from '../../src/lib/did/ocme-did';
import { ShowrunnerDownloadManager } from '../../src/lib/server/showrunner-downloads';

const tempDirs: string[] = [];

function makeTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), 'showrunner-downloads-test-'));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		rmSync(tempDirs.pop()!, { recursive: true, force: true });
	}
	vi.unstubAllGlobals();
});

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
	const start = Date.now();
	while (Date.now() - start < timeoutMs) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 30));
	}
	throw new Error('Timed out waiting for download manager state');
}

describe('ShowrunnerDownloadManager', () => {
	it.each([['ASCII', 't'.repeat(120)], ['Unicode', '🎬'.repeat(120)]])(
		'fits a long %s download and derived paths while preserving the SCID-first DID',
		async (encoding, title) => {
			const root = makeTempDir();
			const sessionPath = join(root, 'connection.json');
			writeStoredDesktopSession({
				schemaVersion: 1,
				plane: 'dev',
				email: 'producer@show.test',
				accessToken: 'fixture-access',
				refreshToken: 'fixture-refresh',
				showrunnerDid: 'did:webvh:dev.ocmeregistry.com:showrunner:test',
				showrunnerSlug: 'test',
				showrunnerName: 'Test Showrunner',
				siteSlug: 'test',
				siteLabel: 'Test Showrunner',
				showrunnerBaseUrl: 'https://dev.show.test',
				role: 'producer',
				connectedAt: '2026-12-02T00:00:00.000Z',
				updatedAt: '2026-12-02T00:00:00.000Z'
			}, sessionPath);
			const fixtureDid = `did:webvh:Qm${'a'.repeat(44)}:dev.ocmeregistry.com:content:${'x'.repeat(41)}`;
			const bytes = Buffer.from('synthetic download payload');
			const intakeRoot = join(root, 'intake');
			const downloadOptions = {
				intakeRoot,
				sessionPath,
				fetchFn: async () => new Response(bytes, { headers: { 'content-type': 'video/mp4' } })
			};
			const manager = new ShowrunnerDownloadManager(downloadOptions);
			expect(manager.enqueue([{ contentDid: fixtureDid, title }]).added).toBe(1);
			await waitFor(() => {
				const [job] = manager.getSnapshot().jobs;
				return job?.status === 'completed' || job?.status === 'failed';
			});
			const [job] = manager.getSnapshot().jobs;
			expect(job).toMatchObject({ status: 'completed', errorCode: null });
			const name = job.fileName!;
			expect(extractContentDidFromEncodedFileName(name)).toBe(fixtureDid);
			expect(name).not.toContain('�');
			expect(Buffer.byteLength(`${name}.${job.id}.part`)).toBeLessThanOrEqual(255);
			const branded = basename(brandedOutputPath({
				source: job.localPath!,
				presetId: 'collection-standard',
				variantId: '01234567-9999'
			}));
			expect(Buffer.byteLength(`${branded}.2147483647.01234567.tmp.mp4`)).toBeLessThanOrEqual(255);
			expect(readFileSync(job.localPath!)).toEqual(bytes);
			expect(existsSync(`${job.localPath}.meta.json`)).toBe(true);

			if (encoding === 'ASCII') {
				const oldName = name.replace(/__.*$/u, `__${title}.mp4`).slice(0, 236) + '.mp4';
				const localPath = join(intakeRoot, oldName);
				writeFileSync(join(intakeRoot, 'downloads-journal.json'), JSON.stringify({
					schemaVersion: 1,
					jobs: [{
						...job,
						status: 'failed',
						errorCode: 'enametoolong',
						fileName: oldName,
						localPath,
						partPath: `${localPath}.${job.id}.part`
					}]
				}));
				const resumed = new ShowrunnerDownloadManager(downloadOptions);
				resumed.retry(job.id);
				await waitFor(() => resumed.getSnapshot().jobs[0]?.status === 'completed');
				expect(resumed.getSnapshot().jobs[0]?.fileName).toBe(name);
				expect(existsSync(localPath)).toBe(false);
			}
		}
	);

	it.each(['original', 'branded'] as const)('streams authenticated %s media, verifies SHA-256, and deduplicates', async (kind) => {
		const root = makeTempDir();
		const sessionPath = join(root, 'showrunner-connection.json');
		const intakeRoot = join(root, 'intake');

		writeStoredDesktopSession(
			{
				schemaVersion: 1,
				plane: 'prod',
				email: 'producer@show.test',
				accessToken: 'tok-access',
				refreshToken: 'tok-refresh',
				showrunnerDid: 'did:webvh:showrunner:test',
				showrunnerSlug: 'test-show',
				showrunnerName: 'Test Showrunner',
				siteSlug: 'prod',
				siteLabel: 'show.test',
				showrunnerBaseUrl: 'https://show.test',
				role: 'producer',
				connectedAt: '2026-12-02T00:00:00.000Z',
				updatedAt: '2026-12-02T00:00:00.000Z'
			},
			sessionPath
		);

		const payload = Buffer.from('FAKE-MP4-VIDEO-BYTES-FOR-VERIFICATION-1234567890');
		const expectedHash = createHash('sha256').update(payload).digest('hex');

		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = new URL(String(input));
			if (kind === 'branded') {
				expect(url.pathname).toBe('/api/showrunner/branded/stream');
				expect(url.searchParams.get('contentDid')).toBe('did:webvh:content:video-1');
				expect(url.searchParams.has('mediaDid')).toBe(false);
			} else {
				expect(url.href).toBe('https://show.test/api/download/did%3Awebvh%3Acontent%3Avideo-1');
			}
			const headers = init?.headers as Record<string, string>;
			expect(headers.cookie).toContain('access_token=tok-access');
			expect(headers.authorization).toBe('Bearer tok-access');
			return new Response(payload, {
				status: 200,
				headers: {
					'content-type': 'video/mp4',
					'content-length': String(payload.byteLength),
					'content-disposition': 'attachment; filename="Neon_Sky.mp4"'
				}
			});
		}) as unknown as typeof fetch;

		const manager = new ShowrunnerDownloadManager({
			intakeRoot,
			sessionPath,
			fetchFn: fetchMock
		});

		const item = {
			contentDid: 'did:webvh:content:video-1',
			mediaDid: 'did:webvh:media:approved-video-1',
			title: 'Neon Sky',
			creatorName: 'Synth Artist',
			kind
		};
		const enqueued = manager.enqueue([item]);
		expect(enqueued.ok).toBe(true);
		expect(enqueued.added).toBe(1);

		await waitFor(() => manager.getSnapshot().summary.completedCount === 1);

		const snap = manager.getSnapshot();
		expect(snap.summary.completedCount).toBe(1);
		expect(snap.summary.bytesDownloaded).toBe(payload.byteLength);
		const job = snap.jobs[0];
		expect(job.status).toBe('completed');
		expect(job.percent).toBe(100);
		expect(job.sha256).toBe(expectedHash);
		expect(job.localPath).toBeTruthy();
		expect(existsSync(job.localPath!)).toBe(true);
		expect(readFileSync(job.localPath!).equals(payload)).toBe(true);
		expect(existsSync(`${job.localPath!}.meta.json`)).toBe(true);

		// Enqueuing the same completed submission skips duplicate work
		const dup = manager.enqueue([item]);
		expect(dup.added).toBe(0);
		expect(dup.skipped).toBe(1);

		// A fresh manager instance reloads the persisted completed job from disk
		const reloaded = new ShowrunnerDownloadManager({
			intakeRoot,
			sessionPath,
			fetchFn: fetchMock
		});
		expect(reloaded.getSnapshot().summary.completedCount).toBe(1);
		expect(reloaded.getSnapshot().jobs[0].sha256).toBe(expectedHash);

		if (kind === 'branded') {
			const refused = new ShowrunnerDownloadManager({
				intakeRoot: join(root, 'fallback-intake'),
				sessionPath,
				fetchFn: async () => new Response('original fixture bytes', {
					headers: { 'content-type': 'video/mp4', 'x-branded-media-fallback': 'canonical-source' }
				})
			});
			refused.enqueue([item]);
			await waitFor(() => refused.getSnapshot().jobs[0]?.status === 'failed');
			expect(refused.getSnapshot().jobs[0]).toMatchObject({
				errorCode: 'showrunner_exact_branded_file_unavailable',
				localPath: null,
				bytesDownloaded: 0
			});
		}
	});

	it('classifies HTTP errors cleanly and supports Retry', async () => {
		const root = makeTempDir();
		const sessionPath = join(root, 'showrunner-connection.json');
		const intakeRoot = join(root, 'intake');

		writeStoredDesktopSession(
			{
				schemaVersion: 1,
				plane: 'prod',
				email: 'producer@show.test',
				accessToken: 'tok-access',
				refreshToken: 'tok-refresh',
				showrunnerDid: null,
				showrunnerSlug: 'test-show',
				showrunnerName: 'Test Showrunner',
				siteSlug: null,
				siteLabel: null,
				showrunnerBaseUrl: 'https://show.test',
				role: null,
				connectedAt: '2026-12-02T00:00:00.000Z',
				updatedAt: '2026-12-02T00:00:00.000Z'
			},
			sessionPath
		);

		let attempt = 0;
		const fetchMock = vi.fn(async () => {
			attempt += 1;
			if (attempt === 1) {
				return new Response('not ready yet', { status: 404 });
			}
			if (attempt === 2) {
				return new Response('upstream error', { status: 502 });
			}
			return new Response(Buffer.from('OK-VIDEO'), {
				status: 200,
				headers: { 'content-type': 'video/mp4', 'content-length': '8' }
			});
		}) as unknown as typeof fetch;

		const manager = new ShowrunnerDownloadManager({
			intakeRoot,
			sessionPath,
			fetchFn: fetchMock,
			retryBaseDelayMs: 25
		});
		manager.enqueue([{ contentDid: 'did:webvh:content:retry-1', title: 'Retry Track' }]);

		// Permanent 404 fails fast without wasted retries
		await waitFor(() => manager.getSnapshot().summary.failedCount === 1);
		const failedJob = manager.getSnapshot().jobs[0];
		expect(failedJob.errorCode).toBe('http_404');
		expect(failedJob.errorDisposition).toBe('permanent');

		// Manual Retry encounters a transient 502 and auto-heals on the next attempt
		manager.retry(failedJob.id);
		await waitFor(() => manager.getSnapshot().summary.completedCount === 1);
		expect(manager.getSnapshot().jobs[0].status).toBe('completed');
		expect(attempt).toBe(3);
	});
});
