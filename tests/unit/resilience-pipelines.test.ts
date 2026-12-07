// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
	ClassifiedError,
	FailureCooldown,
	SingleFlight,
	classifyDownloadErrorCode,
	classifyFfmpegError,
	classifyHttpStatus,
	classifyNetworkError,
	createStreamWatchdog,
	parseRetryAfterMs,
	runBatchIsolated,
	withRetry
} from '../../src/lib/server/resilience';
import { ShowrunnerDownloadManager } from '../../src/lib/server/showrunner-downloads';
import {
	analyzeMediaIntelligence,
	intelligenceCachePath
} from '../../src/lib/server/analysis/contextual-intelligence';
import {
	createOrFindTopic,
	deepenTopicFrontier,
	enqueueFrontierUrls,
	ensureSignalSchema,
	getSignalDoc,
	runTopicResearch,
	upsertSignalDoc
} from '../../packages/signal-core/src/index';
import { createBetterSqliteD1 } from '../../packages/signal-core/src/d1-sqlite';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		rmSync(dir, { recursive: true, force: true });
	}
});

describe('resilience classifiers and primitives', () => {
	it('classifies HTTP statuses and Retry-After headers accurately', () => {
		expect(classifyHttpStatus(502).disposition).toBe('transient');
		expect(classifyHttpStatus(429, '3').disposition).toBe('transient');
		expect(classifyHttpStatus(429, '3').retryAfterMs).toBe(3_000);
		expect(classifyHttpStatus(529).disposition).toBe('transient');
		expect(classifyHttpStatus(408).disposition).toBe('transient');
		expect(classifyHttpStatus(401).disposition).toBe('auth');
		expect(classifyHttpStatus(403).disposition).toBe('permanent');
		expect(classifyHttpStatus(404).disposition).toBe('permanent');
		expect(classifyHttpStatus(410).disposition).toBe('permanent');

		const futureDate = new Date(Date.now() + 5_000).toUTCString();
		const parsedDate = parseRetryAfterMs(futureDate, Date.now(), 60_000);
		expect(parsedDate).not.toBeNull();
		expect(parsedDate!).toBeGreaterThanOrEqual(3_000);
		expect(parsedDate!).toBeLessThanOrEqual(6_000);
	});

	it('classifies FFmpeg errors into transient vs permanent vs hardware fallback', () => {
		expect(classifyFfmpegError('No space left on device', 1).disposition).toBe('permanent');
		expect(classifyFfmpegError('Invalid data found when processing input', 1).disposition).toBe(
			'permanent'
		);
		expect(classifyFfmpegError('moov atom not found', 1).disposition).toBe('permanent');
		expect(
			classifyFfmpegError('Error while opening encoder h264_videotoolbox', 1).code
		).toBe('encoder_videotoolbox_failed');
		expect(classifyFfmpegError('Input/output error', 1).disposition).toBe('transient');
		expect(classifyFfmpegError('', null, true).code).toBe('ffmpeg_timeout');
	});

	it('classifies Node network and filesystem errors', () => {
		const resetErr = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
		expect(classifyNetworkError(resetErr).disposition).toBe('transient');

		const enospc = Object.assign(new Error('no space'), { code: 'ENOSPC' });
		expect(classifyNetworkError(enospc).disposition).toBe('permanent');

		expect(classifyDownloadErrorCode('http_502')).toBe('transient');
		expect(classifyDownloadErrorCode('ocmeco_showrunner_grant_required')).toBe('permanent');
		expect(classifyDownloadErrorCode('showrunner_auth_required')).toBe('auth');
	});

	it('retries transient failures up to maxAttempts and fails fast on permanent errors', async () => {
		let transientAttempts = 0;
		const okResult = await withRetry(
			async (attempt) => {
				transientAttempts = attempt;
				if (attempt < 3) {
					throw new ClassifiedError({
						disposition: 'transient',
						code: 'http_502',
						message: 'Bad gateway'
					});
				}
				return 'healed';
			},
			{ maxAttempts: 4, baseDelayMs: 25, maxDelayMs: 50 }
		);
		expect(okResult).toBe('healed');
		expect(transientAttempts).toBe(3);

		let permanentAttempts = 0;
		await expect(
			withRetry(
				async (attempt) => {
					permanentAttempts = attempt;
					throw new ClassifiedError({
						disposition: 'permanent',
						code: 'http_403',
						message: 'Forbidden'
					});
				},
				{ maxAttempts: 4, baseDelayMs: 25, maxDelayMs: 50 }
			)
		).rejects.toThrow('Forbidden');
		expect(permanentAttempts).toBe(1);
	});

	it('distinguishes stream stall from external cancellation in createStreamWatchdog', async () => {
		const outer = new AbortController();
		const wd = createStreamWatchdog(500, outer.signal);
		expect(wd.isStalled()).toBe(false);
		expect(wd.isCancelled()).toBe(false);
		outer.abort();
		expect(wd.isCancelled()).toBe(true);
		expect(wd.isStalled()).toBe(false);
		expect(wd.signal.aborted).toBe(true);
		wd.stop();
	});

	it('coalesces concurrent calls in SingleFlight and isolates batch item failures', async () => {
		const sf = new SingleFlight<number>();
		let calls = 0;
		const [a, b, c] = await Promise.all([
			sf.run('k', async () => {
				calls += 1;
				await new Promise((r) => setTimeout(r, 20));
				return 42;
			}),
			sf.run('k', async () => {
				calls += 1;
				return 99;
			}),
			sf.run('k', async () => {
				calls += 1;
				return 100;
			})
		]);
		expect(calls).toBe(1);
		expect([a, b, c]).toEqual([42, 42, 42]);

		const batch = await runBatchIsolated(
			['ok-1', 'bad', 'ok-2'],
			async (item) => {
				if (item === 'bad') throw new Error('corrupt clip');
				return item.toUpperCase();
			},
			{ concurrency: 2 }
		);
		expect(batch.filter((r) => r.ok).map((r) => (r.ok ? r.value : ''))).toEqual(['OK-1', 'OK-2']);
		expect(batch[1]?.ok).toBe(false);

		const cd = new FailureCooldown({ transientBaseMs: 500, permanentCooldownMs: 60_000 });
		cd.recordFailure('clip-a', 'permanent', 'corrupt', 1_000);
		expect(cd.isCoolingDown('clip-a', 2_000)).toBe(true);
		cd.recordSuccess('clip-a');
		expect(cd.isCoolingDown('clip-a', 2_000)).toBe(false);
	});
});

describe('ShowrunnerDownloadManager resilience', () => {
	function writeTestSession(sessionPath: string): void {
		writeFileSync(
			sessionPath,
			JSON.stringify({
				schemaVersion: 1,
				plane: 'prod',
				showrunnerBaseUrl: 'https://musicvideoshow.ai',
				showrunnerName: 'musicvideoshow.ai',
				showrunnerSlug: 'musicvideoshow',
				showrunnerDid: 'did:nexartis:sr:mvs',
				siteSlug: 'musicvideoshow',
				email: 'producer@musicvideoshow.ai',
				accessToken: 'fixture-access-token',
				refreshToken: 'fixture-refresh-token',
				expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
				updatedAt: new Date().toISOString()
			})
		);
	}

	async function waitForJobTerminal(
		mgr: ShowrunnerDownloadManager,
		contentDid: string,
		timeoutMs = 5_000
	) {
		const deadline = Date.now() + timeoutMs;
		while (Date.now() < deadline) {
			const job = mgr.getSnapshot().jobs.find((j) => j.contentDid === contentDid);
			if (job && (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled')) {
				return job;
			}
			await new Promise((r) => setTimeout(r, 25));
		}
		throw new Error(`Timed out waiting for download job ${contentDid}`);
	}

	it('auto-retries HTTP 502 transient errors and resumes partial downloads via HTTP Range 206', async () => {
		const dir = makeTempDir('studio-dl-resilience-');
		const sessionPath = join(dir, 'session.json');
		writeTestSession(sessionPath);

		const fullPayload = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ');
		const expectedSha = createHash('sha256').update(fullPayload).digest('hex');
		let callCount = 0;
		const seenRanges: Array<string | null> = [];

		const mockFetch: typeof fetch = async (_url, init) => {
			callCount += 1;
			const headers = new Headers(init?.headers);
			seenRanges.push(headers.get('range'));

			// Attempt 1: clear transient HTTP 502 (matches real Virus Reaper failure)
			if (callCount === 1) {
				return new Response('Bad Gateway', { status: 502 });
			}
			// Attempt 2: send first 20 bytes then truncate stream (simulate mid-stream disconnect)
			if (callCount === 2) {
				const chunk = fullPayload.subarray(0, 20);
				return new Response(chunk, {
					status: 200,
					headers: {
						'content-type': 'video/mp4',
						'content-length': String(fullPayload.length),
						etag: '"v1-test"'
					}
				});
			}
			// Attempt 3: server receives Range: bytes=20- and responds 206 Partial Content
			const range = headers.get('range');
			expect(range).toBe('bytes=20-');
			const tail = fullPayload.subarray(20);
			return new Response(tail, {
				status: 206,
				headers: {
					'content-type': 'video/mp4',
					'content-length': String(tail.length),
					'content-range': `bytes 20-${fullPayload.length - 1}/${fullPayload.length}`,
					etag: '"v1-test"'
				}
			});
		};

		const mgr = new ShowrunnerDownloadManager({
			intakeRoot: join(dir, 'intake'),
			sessionPath,
			fetchFn: mockFetch,
			maxAttempts: 4,
			retryBaseDelayMs: 25,
			autoResumeOnStartup: false
		});

		const completedEvents: string[] = [];
		mgr.onJobCompleted((j) => completedEvents.push(j.contentDid));

		const enq = mgr.enqueue([
			{
				contentDid: 'did:nexartis:content:virus-reaper-test',
				title: 'Virus Reaper',
				creatorName: 'Test Creator'
			}
		]);
		expect(enq.ok).toBe(true);

		const doneJob = await waitForJobTerminal(mgr, 'did:nexartis:content:virus-reaper-test');
		expect(doneJob.status).toBe('completed');
		expect(doneJob.sha256).toBe(expectedSha);
		expect(doneJob.attempts).toBe(3);
		expect(seenRanges).toEqual([null, null, 'bytes=20-']);
		expect(completedEvents).toEqual(['did:nexartis:content:virus-reaper-test']);
		expect(doneJob.localPath && readFileSync(doneJob.localPath).equals(fullPayload)).toBe(true);
	});

	it('re-queues transient http_502 journal entries on startup while keeping permanent grant failures failed', () => {
		const dir = makeTempDir('studio-dl-journal-');
		const intakeRoot = join(dir, 'intake');
		mkdirSync(intakeRoot, { recursive: true });
		const now = new Date().toISOString();

		writeFileSync(
			join(intakeRoot, 'downloads-journal.json'),
			JSON.stringify({
				schemaVersion: 1,
				jobs: [
					{
						id: 'dl-transient',
						contentDid: 'did:nexartis:content:transient-502',
						mediaDid: 'did:nexartis:media:transient-502',
						title: 'Virus Reaper',
						creatorName: 'Creator',
						creatorEmail: '',
						genre: 'music',
						showrunnerBaseUrl: 'https://musicvideoshow.ai',
						showrunnerName: 'musicvideoshow.ai',
						kind: 'original',
						status: 'failed',
						bytesDownloaded: 0,
						totalBytes: null,
						percent: 0,
						speedBytesPerSec: 0,
						etaSeconds: null,
						sha256: null,
						fileName: null,
						localPath: null,
						errorCode: 'http_502',
						errorMessage: 'Showrunner returned HTTP 502',
						createdAt: now,
						startedAt: now,
						completedAt: null,
						updatedAt: now
					},
					{
						id: 'dl-permanent',
						contentDid: 'did:nexartis:content:perm-grant',
						mediaDid: 'did:nexartis:media:perm-grant',
						title: 'Unshared Track',
						creatorName: 'Creator',
						creatorEmail: '',
						genre: 'music',
						showrunnerBaseUrl: 'https://ocmeco.org',
						showrunnerName: 'ocmeco.org',
						sourceType: 'ocmeco',
						kind: 'original',
						status: 'failed',
						bytesDownloaded: 0,
						totalBytes: null,
						percent: 0,
						speedBytesPerSec: 0,
						etaSeconds: null,
						sha256: null,
						fileName: null,
						localPath: null,
						errorCode: 'ocmeco_showrunner_grant_required',
						errorMessage: 'Not shared to Showrunner yet',
						createdAt: now,
						startedAt: now,
						completedAt: null,
						updatedAt: now
					}
				]
			})
		);

		const mgr = new ShowrunnerDownloadManager({
			intakeRoot,
			autoResumeOnStartup: false
		});
		const snap = mgr.getSnapshot();
		const transientJob = snap.jobs.find((j) => j.id === 'dl-transient');
		const permJob = snap.jobs.find((j) => j.id === 'dl-permanent');
		expect(transientJob?.status).toBe('queued');
		expect(permJob?.status).toBe('failed');
		expect(permJob?.errorDisposition).toBe('permanent');
	});
});

describe('analyzeMediaIntelligence cache-poisoning prevention', () => {
	it('never persists fabricated cache records when FFmpeg fails permanently', async () => {
		const dir = makeTempDir('studio-intel-resilience-');
		const sha = 'a'.repeat(64);
		const cacheFile = intelligenceCachePath(dir, sha);

		await expect(
			analyzeMediaIntelligence({
				filePath: join(dir, 'corrupt.mp4'),
				sha256: sha,
				durationSeconds: 120,
				artifactRoot: dir,
				runText: async () => {
					throw new ClassifiedError({
						disposition: 'permanent',
						code: 'corrupt_or_missing_input',
						message: 'moov atom not found'
					});
				},
				runBuffer: async () => Buffer.alloc(0)
			})
		).rejects.toThrow('moov atom not found');

		expect(existsSync(cacheFile)).toBe(false);
	});

	it('retries once on transient FFmpeg timeout and caches only valid output', async () => {
		const dir = makeTempDir('studio-intel-retry-');
		const sha = 'b'.repeat(64);
		let videoCalls = 0;

		const record = await analyzeMediaIntelligence({
			filePath: join(dir, 'good.mp4'),
			sha256: sha,
			durationSeconds: 60,
			artifactRoot: dir,
			hasAudio: false,
			deepVisual: false,
			runText: async () => {
				videoCalls += 1;
				if (videoCalls === 1) {
					throw new ClassifiedError({
						disposition: 'transient',
						code: 'ffmpeg_timeout',
						message: 'FFmpeg timed out waking external drive'
					});
				}
				return { stdout: '', stderr: 'black_start:0 black_end:0.5 black_duration:0.5' };
			}
		});

		expect(videoCalls).toBe(2);
		expect(record.headBlackSeconds).toBe(0.5);
		expect(existsSync(intelligenceCachePath(dir, sha))).toBe(true);
	});
});

describe('SIGNAL Research Monster frontier retry & verified dossier protection', () => {
	it('re-queues transient frontier fetch failures up to max_attempts and preserves verified dossiers during outage', async () => {
		const dir = makeTempDir('studio-signal-resilience-');
		const db = createBetterSqliteD1(join(dir, 'signal.sqlite'));
		await ensureSignalSchema(db);

		const { topic } = await createOrFindTopic(db, {
			subject: 'Nova Synth',
			topicKind: 'new-creator',
			featuredWork: 'Electric Horizon'
		});

		// Pre-seed a verified dossier that must NOT be wiped by an empty network outage
		await upsertSignalDoc(db, {
			slug: 'creator-nova-synth',
			title: 'Nova Synth',
			category: 'creators',
			sourcePath: 'content/creators/creator-nova-synth.md',
			body: '# Nova Synth\n\nVerified creator dossier with X: @novasynth',
			documentType: 'new-creator',
			researchStatus: 'verified',
			visibility: 'internal',
			subjectKey: 'nova synth'
		});

		const failingFetch: typeof fetch = async () => {
			throw Object.assign(new Error('network down'), { code: 'ECONNRESET' });
		};

		await runTopicResearch(db, topic.id, {
			fetchFn: failingFetch,
			skipNetwork: false,
			deadlineMs: 15_000
		});

		const docAfterOutage = await getSignalDoc(db, 'creator-nova-synth');
		expect(docAfterOutage?.researchStatus).toBe('verified');
		expect(docAfterOutage?.body).toContain('@novasynth');

		// Frontier retry check: failed fetch on attempt 1 stays queued with attempt_count = 1
		await enqueueFrontierUrls(db, {
			topicId: topic.id,
			subject: 'Nova Synth',
			urls: ['https://example.com/nova-synth-bio'],
			depth: 1
		});

		const res = await deepenTopicFrontier(db, topic.id, {
			fetchFn: failingFetch,
			skipNetwork: false
		});
		expect(res.failed).toBe(1);

		const frontierRow = await db
			.prepare(
				`SELECT status, attempt_count, max_attempts, next_retry_at FROM research_url_frontier WHERE topic_id = ? LIMIT 1`
			)
			.bind(topic.id)
			.first<{
				status: string;
				attempt_count: number;
				max_attempts: number;
				next_retry_at: string | null;
			}>();
		expect(frontierRow?.status).toBe('queued');
		expect(frontierRow?.attempt_count).toBe(1);
		expect(frontierRow?.max_attempts).toBe(3);
		expect(frontierRow?.next_retry_at).not.toBeNull();
	});
});
