// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';

import { createLocalSqliteControlPlaneStore } from '$lib/server/local-sqlite/node';
import { admitSourceMediaToIncoming } from '$lib/server/intake/source-media-node';
import { checkContainment } from '$lib/server/media-boundary';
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
			const carryOver = admittedBody.data as unknown as {
				incomingPath: string;
				brandingReady: boolean;
			};
			expect(carryOver.brandingReady).toBe(true);
			expect(existsSync(carryOver.incomingPath)).toBe(true);
			expect(readFileSync(carryOver.incomingPath)).toEqual(readFileSync(sourcePath));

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

	it('maps a missing source to a classified 404 instead of a raw ENOENT 500', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-source-missing-'));
		roots.push(root);
		const inbox = join(root, 'inbox');
		mkdirSync(inbox);
		const store = createLocalSqliteControlPlaneStore({
			path: join(root, 'control-plane.db'),
			artifactRoot: join(root, 'artifacts'),
			sourceRoots: [inbox]
		});
		stores.push(store);

		const response = await postSource(event(store, payload(join(inbox, 'missing.mp4'))));
		expect(response.status).toBe(404);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'source_media_missing',
			error_class: 'source_media_missing'
		});
	});

	it.skipIf(process.getuid?.() === 0)(
		'maps an unreadable source to a classified 403 instead of a raw EACCES 500',
		async () => {
			const root = mkdtempSync(join(tmpdir(), 'media-studio-source-unreadable-'));
			roots.push(root);
			const inbox = join(root, 'inbox');
			mkdirSync(inbox);
			const sourcePath = join(inbox, 'locked.mp4');
			writeFileSync(sourcePath, 'locked');
			chmodSync(sourcePath, 0o000);
			const store = createLocalSqliteControlPlaneStore({
				path: join(root, 'control-plane.db'),
				artifactRoot: join(root, 'artifacts'),
				sourceRoots: [inbox]
			});
			stores.push(store);

			const response = await postSource(event(store, payload(sourcePath)));
			expect(response.status).toBe(403);
			expect(await response.json()).toMatchObject({
				ok: false,
				error: 'source_media_unreadable'
			});
			chmodSync(sourcePath, 0o600);
		}
	);

	it('maps a probe failure to a classified 422 and leaves no promoted CAS file', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-source-probe-'));
		roots.push(root);
		const inbox = join(root, 'inbox');
		mkdirSync(inbox);
		const sourcePath = join(inbox, 'not-media.mp4');
		writeFileSync(sourcePath, 'this is not a video container');
		const store = createLocalSqliteControlPlaneStore({
			path: join(root, 'control-plane.db'),
			artifactRoot: join(root, 'artifacts'),
			sourceRoots: [inbox]
		});
		stores.push(store);

		const response = await postSource(event(store, payload(sourcePath)));
		expect(response.status).toBe(422);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'source_media_probe_failed'
		});
		const casRoot = join(root, 'artifacts', 'sources', 'sha256');
		const promoted = existsSync(casRoot)
			? readdirSync(casRoot).filter((name) => name !== '.tmp')
			: [];
		expect(promoted).toEqual([]);
		expect(store.listFixtureGenerationJobs()).toHaveLength(0);
	});

	it('refuses a source that changes between inspection and custody', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-source-drift-'));
		roots.push(root);
		const inbox = join(root, 'inbox');
		mkdirSync(inbox);
		const sourcePath = join(inbox, 'drift.mp4');
		writeFileSync(sourcePath, 'original-source-bytes');
		const store = createLocalSqliteControlPlaneStore({
			path: join(root, 'control-plane.db'),
			artifactRoot: join(root, 'artifacts'),
			sourceRoots: [inbox]
		});
		stores.push(store);

		const driftingEvent = {
			url: new URL('/api/local/intake/source', 'http://127.0.0.1:5176'),
			params: {},
			request: new Request('http://127.0.0.1:5176/api/local/intake/source', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(payload(sourcePath))
			}),
			platform: { env: { MEDIA_STUDIO_RUNTIME: 'local' } },
			locals: {
				user: { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['owner'] },
				tenantRef: 'local-musicvideoshow',
				platformServices: {
					localControlPlane: store,
					authority: {
						async resolveDecision(input: { action: string; riskClasses: readonly string[] }) {
							// Simulate a concurrent edit after inspection authorized
							// the evidence but before custody copies the bytes.
							writeFileSync(sourcePath, 'drifted-source-bytes');
							return allowDecision(input.action, input.riskClasses);
						}
					}
				}
			}
		} as never;

		const response = await postSource(driftingEvent);
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({
			ok: false,
			error_class: 'source_media_changed_after_authorization'
		});
		expect(store.listFixtureGenerationJobs()).toHaveLength(0);
		const casRoot = join(root, 'artifacts', 'sources', 'sha256');
		const promoted = existsSync(casRoot)
			? readdirSync(casRoot).filter((name) => name !== '.tmp')
			: [];
		expect(promoted).toEqual([]);
	});

	it('authorizes before custody so a refused intake leaves no disk write behind', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-source-refused-'));
		roots.push(root);
		const inbox = join(root, 'inbox');
		mkdirSync(inbox);
		const sourcePath = join(inbox, 'refused.mp4');
		writeFileSync(sourcePath, 'refused-before-custody');
		const store = createLocalSqliteControlPlaneStore({
			path: join(root, 'control-plane.db'),
			artifactRoot: join(root, 'artifacts'),
			sourceRoots: [inbox]
		});
		stores.push(store);

		const refusedEvent = {
			url: new URL('/api/local/intake/source', 'http://127.0.0.1:5176'),
			params: {},
			request: new Request('http://127.0.0.1:5176/api/local/intake/source', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(payload(sourcePath))
			}),
			platform: { env: { MEDIA_STUDIO_RUNTIME: 'local' } },
			locals: {
				user: { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['owner'] },
				tenantRef: 'local-musicvideoshow',
				platformServices: {
					localControlPlane: store,
					authority: {
						async resolveDecision() {
							return {
								...allowDecision('media-studio.ingest-source', ['sensitive', 'egress']),
								outcome: 'deny',
								reasonCodes: ['intake_not_authorized']
							};
						}
					}
				}
			}
		} as never;

		const response = await postSource(refusedEvent);
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ ok: false, error: 'authority_denied' });
		expect(existsSync(join(root, 'artifacts', 'sources', 'sha256'))).toBe(false);
		expect(existsSync(sourcePath)).toBe(true);
		expect(store.listFixtureGenerationJobs()).toHaveLength(0);
	});
});

function errorClassOf(run: () => void): string | undefined {
	try {
		run();
	} catch (error) {
		return (error as { errorClass?: string }).errorClass;
	}
	return undefined;
}

describe('incoming hard-link admission', () => {
	it('refuses a symlinked custody locator instead of publishing its target', () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-incoming-symlink-'));
		roots.push(root);
		const target = join(root, 'custody.mp4');
		writeFileSync(target, 'custody-bytes');
		const linked = join(root, 'locator.mp4');
		symlinkSync(target, linked);
		const incoming = join(root, 'incoming');

		expect(
			errorClassOf(() =>
				admitSourceMediaToIncoming({
					sourceMedia: {
						sourceSha256: sha256(target),
						sourceByteLength: statSync(target).size,
						sourceMediaType: 'video/mp4',
						sourceFileName: 'source.mp4',
						privateLocator: linked,
						probe: {}
					} as never,
					incomingRoot: incoming
				})
			)
		).toBe('source_media_regular_file_required');
		expect(existsSync(incoming) ? readdirSync(incoming) : []).toEqual([]);
	});

	it('removes a linked candidate that does not match the admitted size and digest', () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-incoming-size-'));
		roots.push(root);
		const locator = join(root, 'custody.mp4');
		writeFileSync(locator, 'custody-bytes');
		const incoming = join(root, 'incoming');

		expect(
			errorClassOf(() =>
				admitSourceMediaToIncoming({
					sourceMedia: {
						sourceSha256: sha256(locator),
						sourceByteLength: statSync(locator).size + 1,
						sourceMediaType: 'video/mp4',
						sourceFileName: 'source.mp4',
						privateLocator: locator,
						probe: {}
					} as never,
					incomingRoot: incoming
				})
			)
		).toBe('source_media_custody_link_verification_failed');
		expect(readdirSync(incoming)).toEqual([]);
	});
});

describe('media containment casing', () => {
	it('refuses a forbidden segment regardless of case', () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-case-'));
		roots.push(root);
		const gitDir = join(root, '.GIT');
		mkdirSync(gitDir);
		writeFileSync(join(gitDir, 'config'), 'x');

		const verdict = checkContainment(join(gitDir, 'config'), [root]);
		expect(verdict.allowed).toBe(false);
		expect(verdict.allowed === false && verdict.reason).toMatch(/^forbidden_segment:/u);
	});
});
