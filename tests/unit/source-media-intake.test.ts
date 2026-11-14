import { createHash } from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';

import { createLocalSqliteControlPlaneStore } from '$lib/server/local-sqlite/node';
import { createDefaultFinishingProfile } from '$lib/finishing';
import { POST as postRevision } from '../../src/routes/api/local/generations/[id]/revisions/+server';
import { POST as postSource } from '../../src/routes/api/local/intake/source/+server';

const roots: string[] = [];
const stores: ReturnType<typeof createLocalSqliteControlPlaneStore>[] = [];
const ffmpegAvailable = spawnSync('ffmpeg', ['-version']).status === 0;

afterEach(() => {
	for (const store of stores.splice(0)) {
		if (store.database.open) store.close();
	}
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function renderSource(path: string, color = 'red'): void {
	const result = spawnSync(
		'ffmpeg',
		[
			'-nostdin',
			'-hide_banner',
			'-loglevel',
			'error',
			'-f',
			'lavfi',
			'-i',
			`color=c=${color}:size=320x180:rate=12:duration=8`,
			'-f',
			'lavfi',
			'-i',
			'sine=frequency=440:sample_rate=48000:duration=8',
			'-c:v',
			'libx264',
			'-pix_fmt',
			'yuv420p',
			'-c:a',
			'aac',
			'-shortest',
			'-movflags',
			'+faststart',
			'-threads',
			'1',
			'-y',
			path
		],
		{ encoding: 'utf8', timeout: 30_000 }
	);
	if (result.status !== 0) throw new Error(`test_source_render_failed:${result.stderr}`);
}

function sha256(path: string): string {
	return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function payload(sourcePath: string) {
	return {
		sourcePath,
		submission: {
			mode: 'fixture',
			projectId: 'source-media-project',
			briefRevision: 1,
			prompt: 'Finish the rights-cleared source ident with the approved channel treatment.',
			output: { resolution: '1080p', aspectRatio: '16:9', durationSeconds: 8 },
			referencesRightsComplete: true,
			spendApproval: { approved: true, amountUsd: 0, currency: 'USD' }
		},
		provenance: {
			sourceSystem: 'upload',
			externalId: 'upload-source-1',
			idempotencyKey: 'upload-source-1-v1',
			sourceUpdatedAt: '2026-09-08T08:00:00.000Z',
			title: 'Rights-cleared source'
		}
	};
}

function allowDecision(action: string, risks: readonly string[]) {
	return {
		schemaVersion: 'authority-decision/1',
		decisionId: 'decision-source-media-test',
		grantId: 'grant-source-media-test',
		active: true,
		outcome: 'allow',
		evaluatedAt: new Date().toISOString(),
		policy: { id: 'local-source-media', version: '1', digest: 'source-media-policy' },
		reasonCodes: ['explicit_source_media_approval'],
		obligations: risks.map((riskClass) => ({
			type: 'nexartis.action',
			actions: [action],
			riskClass
		})),
		effectiveChain: ['grant-source-media-test']
	};
}

function event(
	store: ReturnType<typeof createLocalSqliteControlPlaneStore>,
	body: unknown,
	path = '/api/local/intake/source',
	params: Record<string, string> = {}
) {
	const url = new URL(path, 'http://127.0.0.1:5176');
	return {
		url,
		params,
		request: new Request(url, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body)
		}),
		platform: { env: { MEDIA_STUDIO_RUNTIME: 'local' } },
		locals: {
			user: { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['owner'] },
			tenantRef: 'local-musicvideoshow',
			platformServices: {
				localControlPlane: store,
				authority: {
					async resolveDecision(input: { action: string; riskClasses: readonly string[] }) {
						return allowDecision(input.action, input.riskClasses);
					}
				}
			}
		}
	} as never;
}

describe('local source-media intake', () => {
	it.skipIf(!ffmpegAvailable)(
		'streams remote bytes into verified custody and removes refused partials',
		async () => {
			const root = mkdtempSync(join(tmpdir(), 'media-studio-remote-custody-'));
			roots.push(root);
			const sourcePath = join(root, 'upstream.mp4');
			renderSource(sourcePath);
			const bytes = readFileSync(sourcePath);
			const digest = sha256(sourcePath);
			const store = createLocalSqliteControlPlaneStore({
				path: join(root, 'control-plane.db'),
				artifactRoot: join(root, 'artifacts'),
				mediaProcessTimeoutMs: 120_000
			});
			stores.push(store);
			async function* chunks(): AsyncIterable<Uint8Array> {
				const middle = Math.floor(bytes.byteLength / 2);
				yield bytes.subarray(0, middle);
				yield bytes.subarray(middle);
			}

			const custodied = await store.custodyRemoteSourceMedia({
				chunks: chunks(),
				sourceFileName: 'showrunner-source.mp4',
				advertisedByteLength: bytes.byteLength,
				expectedSha256: digest
			});
			expect(custodied).toMatchObject({
				sourceSha256: digest,
				sourceByteLength: bytes.byteLength,
				sourceMediaType: 'video/mp4',
				sourceFileName: 'showrunner-source.mp4'
			});
			expect(readFileSync(custodied.privateLocator)).toEqual(bytes);

			await expect(
				store.custodyRemoteSourceMedia({
					chunks: chunks(),
					sourceFileName: 'showrunner-source.mp4',
					advertisedByteLength: bytes.byteLength,
					expectedSha256: 'f'.repeat(64)
				})
			).rejects.toThrow('source_media_digest_mismatch');
			const temporaryRoot = join(root, 'artifacts', 'sources', 'sha256', '.tmp');
			expect(readdirSync(temporaryRoot)).toEqual([]);
		},
		60_000
	);

	it('refuses a symlink before creating a source job', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-source-symlink-'));
		roots.push(root);
		const inbox = join(root, 'inbox');
		mkdirSync(inbox);
		const target = join(inbox, 'target.mp4');
		const linked = join(inbox, 'linked.mp4');
		writeFileSync(target, 'not-opened');
		symlinkSync(target, linked);
		const store = createLocalSqliteControlPlaneStore({
			path: join(root, 'control-plane.db'),
			artifactRoot: join(root, 'artifacts'),
			sourceRoots: [inbox]
		});
		stores.push(store);

		const response = await postSource(event(store, payload(linked)));
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'source_media_regular_file_required'
		});
		expect(store.listFixtureGenerationJobs()).toHaveLength(0);
	});

	it.skipIf(!ffmpegAvailable)(
		'custodies exact source bytes before job creation and finishes them after restart',
		async () => {
			const root = mkdtempSync(join(tmpdir(), 'media-studio-source-intake-'));
			roots.push(root);
			const inbox = join(root, 'inbox');
			const artifacts = join(root, 'artifacts');
			const database = join(root, 'control-plane.db');
			const sourcePath = join(inbox, 'source.mp4');
			mkdirSync(inbox);
			renderSource(sourcePath);
			const originalSha256 = sha256(sourcePath);
			const first = createLocalSqliteControlPlaneStore({
				path: database,
				artifactRoot: artifacts,
				sourceRoots: [inbox],
				mediaProcessTimeoutMs: 120_000
			});
			stores.push(first);

			const admitted = await postSource(event(first, payload(sourcePath)));
			const admittedJson = await admitted.json();
			expect(admitted.status, JSON.stringify(admittedJson)).toBe(201);
			const admittedBody = admittedJson as {
				data: {
					jobs: Array<{ id: string; rawArtifact: { sha256: string; privateLocator: string } }>;
				};
			};
			const job = admittedBody.data.jobs[0]!;
			expect(job.rawArtifact.sha256).toBe(originalSha256);
			expect(job.rawArtifact.privateLocator).not.toBe(sourcePath);
			expect(job.rawArtifact.privateLocator).toContain('/sources/sha256/');

			const replay = await postSource(event(first, payload(sourcePath)));
			expect(replay.status).toBe(200);
			expect(await replay.json()).toMatchObject({
				data: { receipt: { createdCount: 0, duplicateCount: 1 } }
			});

			renderSource(sourcePath, 'blue');
			const conflict = await postSource(event(first, payload(sourcePath)));
			expect(conflict.status).toBe(409);
			expect(await conflict.json()).toMatchObject({
				ok: false,
				error: 'intake_idempotency_conflict'
			});
			rmSync(sourcePath);
			first.close();
			stores.splice(stores.indexOf(first), 1);

			const restarted = createLocalSqliteControlPlaneStore({
				path: database,
				artifactRoot: artifacts,
				sourceRoots: [inbox],
				mediaProcessTimeoutMs: 120_000
			});
			stores.push(restarted);
			const ready = await restarted.processFixtureGenerationJob(job.id);
			expect(ready.status, JSON.stringify(ready.quality?.findings)).toBe('ready_for_review');
			expect(ready.rawArtifact?.sha256).toBe(originalSha256);
			expect(ready.deliveryArtifact?.sha256).toMatch(/^[a-f0-9]{64}$/u);
			expect(ready.deliveryArtifact?.sha256).not.toBe(originalSha256);
			expect(ready.quality?.provenance).toMatchObject({
				source: 'custodied-source',
				rawSha256: originalSha256,
				sourceEvidence: { sourceSha256: originalSha256, sourceFileName: 'source.mp4' }
			});

			const feedback = restarted.appendFixtureReviewEvent({
				idempotencyKey: 'source-revision-feedback-1',
				jobId: job.id,
				decision: 'needs-work',
				notes: 'Increase the source brightness for the next candidate.',
				actorId: 'local-sidecar-operator',
				authorityDecisionId: 'decision-source-feedback-test'
			});
			const revisedFinishing = createDefaultFinishingProfile();
			revisedFinishing.video.brightness = 0.1;
			revisedFinishing.output = {
				...revisedFinishing.output!,
				preset: 'landscape',
				normalizeAudio: true
			};
			const revisionResponse = await postRevision(
				event(
					restarted,
					{
						feedbackId: feedback.id,
						submission: {
							...payload(sourcePath).submission,
							briefRevision: 2,
							finishing: revisedFinishing
						}
					},
					`/api/local/generations/${job.id}/revisions`,
					{ id: job.id }
				)
			);
			const revisionJson = await revisionResponse.json();
			expect(revisionResponse.status, JSON.stringify(revisionJson)).toBe(201);
			const revision = (
				revisionJson as { data: { job: { id: string; rawArtifact: { sha256: string } } } }
			).data.job;
			expect(revision.rawArtifact.sha256).toBe(originalSha256);
			const revisedReady = await restarted.processFixtureGenerationJob(revision.id);
			expect(revisedReady.status, JSON.stringify(revisedReady.quality?.findings)).toBe(
				'ready_for_review'
			);
			expect(revisedReady.rawArtifact?.sha256).toBe(originalSha256);
			expect(revisedReady.deliveryArtifact?.sha256).not.toBe(ready.deliveryArtifact?.sha256);
			expect(existsSync(sourcePath)).toBe(false);
		},
		180_000
	);
});
