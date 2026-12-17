// SPDX-License-Identifier: MIT
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';

import { createLocalSqliteControlPlaneStore } from '$lib/server/local-sqlite/node';
import { canonicalJson, probeMedia, sha256Text } from '$lib/server/local-sqlite/node-media';
import { createDefaultFinishingProfile } from '$lib/finishing';
import { GET as getGeneration } from '../../src/routes/api/generations/[id]/+server';
import { POST as decideCandidate } from '../../src/routes/api/approvals/+server';
import { POST as registerCandidate } from '../../src/routes/api/register/+server';
import { GET as getLocalMedia } from '../../src/routes/api/local/media/[jobId]/[role]/+server';
import {
	GET as listGenerations,
	POST as submitGeneration
} from '../../src/routes/api/generations/+server';

const roots: string[] = [];
const stores: ReturnType<typeof createLocalSqliteControlPlaneStore>[] = [];
const ffmpegAvailable = spawnSync('ffmpeg', ['-version']).status === 0;

afterEach(() => {
	for (const store of stores.splice(0)) {
		if (store.database.open) store.close();
	}
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function allowDecision(action: string, risks: readonly string[]) {
	return {
		schemaVersion: 'authority-decision/1',
		decisionId: 'decision-local-restart',
		grantId: 'grant-local-restart',
		active: true,
		outcome: 'allow',
		evaluatedAt: new Date().toISOString(),
		policy: { id: 'local-fixture', version: '1', digest: 'fixture-policy' },
		reasonCodes: ['explicit_fixture_approval'],
		obligations: risks.map((riskClass) => ({
			type: 'nexartis.action',
			actions: [action],
			riskClass
		})),
		effectiveChain: ['grant-local-restart']
	};
}

function localEvent(
	store: ReturnType<typeof createLocalSqliteControlPlaneStore>,
	path: string,
	init?: RequestInit,
	params: Record<string, string> = {}
) {
	const url = new URL(path, 'http://127.0.0.1:5176');
	return {
		url,
		params,
		request: new Request(url, init),
		platform: { env: { MEDIA_STUDIO_RUNTIME: 'local' } },
		locals: {
			user: {
				isAuthenticated: true,
				id: 'local-sidecar-operator',
				email: 'local-operator@localhost.invalid',
				roles: ['owner', 'showrunner']
			},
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

describe('local fixture generation restart bridge', () => {
	it('restores project-scoped jobs and review progress from SQLite after restart', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-generation-restart-'));
		roots.push(root);
		const path = join(root, 'control-plane.db');
		const first = createLocalSqliteControlPlaneStore({ path });
		stores.push(first);
		const finishing = createDefaultFinishingProfile();
		finishing.video.brightness = 0.05;
		finishing.output = {
			...finishing.output!,
			normalizeAudio: true,
			metadataTitle: 'Durable channel ident'
		};
		const submitted = await submitGeneration(
			localEvent(first, '/api/generations', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					mode: 'fixture',
					projectId: 'channel-bumper-restart',
					briefRevision: 2,
					prompt: 'A rights-cleared violet signal resolves into the durable channel ident.',
					output: { resolution: '1080p', aspectRatio: '16:9', durationSeconds: 8 },
					finishing,
					referencesRightsComplete: true,
					spendApproval: { approved: true, amountUsd: 0, currency: 'USD' }
				})
			})
		);
		const submittedBody = (await submitted.json()) as { data: { job: { id: string } } };
		const jobId = submittedBody.data.job.id;
		expect(submitted.status).toBe(201);
		first.close();
		stores.splice(stores.indexOf(first), 1);

		const restarted = createLocalSqliteControlPlaneStore({ path });
		stores.push(restarted);
		const restored = await listGenerations(
			localEvent(restarted, '/api/generations?projectId=channel-bumper-restart')
		);
		expect((await restored.json()) as object).toMatchObject({
			data: {
				mode: 'fixture',
				jobs: [
					{
						id: jobId,
						projectId: 'channel-bumper-restart',
						status: 'queued',
						finishing,
						progress: 0,
						pollCount: 0
					}
				]
			}
		});

		const observed = await getGeneration(
			localEvent(restarted, `/api/generations/${jobId}`, undefined, { id: jobId })
		);
		const observedBody = (await observed.json()) as {
			data: {
				job: {
					id: string;
					status: string;
					deliveryArtifact: { sha256: string; mediaUrl: string; byteLength: number };
					quality: { status: string; qualityReportSha256: string; provenanceSha256: string };
				};
			};
		};
		const delivery = observedBody.data.job.deliveryArtifact;
		expect(observedBody).toMatchObject({
			data: {
				job: {
					id: jobId,
					status: 'ready_for_review',
					pollCount: 1,
					progress: 1,
					quality: { status: 'passed' }
				}
			}
		});
		expect(delivery.sha256).toMatch(/^[a-f0-9]{64}$/);
		expect(delivery.byteLength).toBeGreaterThan(0);
		expect(delivery.mediaUrl).toBe(`/api/local/media/${jobId}/delivery`);
		const persistedProvenance = restarted.getFixtureReviewEvidence(jobId)!.quality.provenance as {
			rawSha256: string;
			deliverySha256: string;
			derivativeManifest: {
				signedC2paClaim: false;
				ingredient: { sha256: string };
				successor: { sha256: string };
			};
			derivativeManifestSha256: string;
			renderPlan: { schema: string; profileSnapshot: string; audio: { normalize: boolean } };
			renderPlanSha256: string;
		};
		expect(persistedProvenance.derivativeManifest).toMatchObject({
			signedC2paClaim: false,
			ingredient: { sha256: persistedProvenance.rawSha256 },
			successor: { sha256: delivery.sha256 }
		});
		expect(persistedProvenance.deliverySha256).toBe(delivery.sha256);
		expect(persistedProvenance.derivativeManifestSha256).toBe(
			sha256Text(canonicalJson(persistedProvenance.derivativeManifest))
		);
		expect(persistedProvenance.renderPlan).toMatchObject({
			schema: 'aimvs-media-render-plan/v1',
			audio: { normalize: true }
		});
		expect(persistedProvenance.renderPlanSha256).toBe(
			sha256Text(canonicalJson(persistedProvenance.renderPlan))
		);
		expect(
			statSync(restarted.getFixtureMediaArtifact(jobId, 'raw')!.privateLocator).mode & 0o777
		).toBe(0o400);
		expect(() =>
			restarted.database
				.prepare('UPDATE fixture_media_artifacts SET sha256 = ? WHERE job_id = ?')
				.run('b'.repeat(64), jobId)
		).toThrow(/fixture media artifacts are immutable/);
		const rangedMedia = await getLocalMedia(
			localEvent(
				restarted,
				delivery.mediaUrl,
				{ headers: { range: 'bytes=0-1023' } },
				{ jobId, role: 'delivery' }
			)
		);
		expect(rangedMedia.status).toBe(206);
		expect(rangedMedia.headers.get('content-range')).toBe(`bytes 0-1023/${delivery.byteLength}`);
		expect((await rangedMedia.arrayBuffer()).byteLength).toBe(1024);

		const forged = await decideCandidate(
			localEvent(restarted, '/api/approvals', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					jobId,
					outputSha256: 'f'.repeat(64),
					choice: {
						requestId: `approval:${'f'.repeat(64)}`,
						kind: 'option',
						selection: ['approve']
					}
				})
			})
		);
		expect(forged.status).toBe(409);
		expect(await forged.json()).toMatchObject({ error_class: 'approval_output_digest_mismatch' });

		const approved = await decideCandidate(
			localEvent(restarted, '/api/approvals', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					jobId,
					choice: {
						requestId: `approval:${delivery.sha256}`,
						kind: 'option',
						selection: ['approve']
					}
				})
			})
		);
		expect(approved.status).toBe(201);
		expect(await approved.json()).toMatchObject({ ok: true, outputSha256: delivery.sha256 });

		const fabricatedDid = await registerCandidate(
			localEvent(restarted, '/api/register', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ jobId, contentDid: `did:webvh:local-did.ocmeregistry.com:content:${jobId}` })
			})
		);
		expect(fabricatedDid.status).toBe(400);
		expect(await fabricatedDid.json()).toMatchObject({
			error_class: 'registration_server_managed_identifiers_required'
		});

		const registered = await registerCandidate(
			localEvent(restarted, '/api/register', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ jobId })
			})
		);
		expect(registered.status).toBe(200);
		expect(await registered.json()).toMatchObject({
			ok: true,
			projection: 'visible',
			outputSha256: delivery.sha256
		});
		restarted.close();
		stores.splice(stores.indexOf(restarted), 1);

		const restartedAgain = createLocalSqliteControlPlaneStore({ path });
		stores.push(restartedAgain);
		const reviewRestored = await listGenerations(
			localEvent(restartedAgain, '/api/generations?projectId=channel-bumper-restart')
		);
		expect((await reviewRestored.json()) as object).toMatchObject({
			data: {
				jobs: [
					{
						id: jobId,
						status: 'approved',
						pollCount: 1,
						deliveryArtifact: { sha256: delivery.sha256 },
						quality: { status: 'passed' }
					}
				]
			}
		});
	}, 120_000);

	it.skipIf(!ffmpegAvailable)(
		'claims a queued fixture job exactly once under concurrent processing',
		async () => {
			const root = mkdtempSync(join(tmpdir(), 'media-studio-generation-claim-'));
			roots.push(root);
			const artifacts = join(root, 'artifacts');
			const store = createLocalSqliteControlPlaneStore({
				path: join(root, 'control-plane.db'),
				artifactRoot: artifacts,
				mediaProcessTimeoutMs: 120_000
			});
			stores.push(store);
			const created = store.createFixtureGenerationJob({
				id: 'fixture-concurrent-claim',
				projectId: 'channel-bumper-concurrent',
				briefRevision: 1,
				prompt: 'A rights-cleared concurrent fixture proves one pipeline execution per queued job.',
				resolution: '1080p',
				aspectRatio: '16:9',
				durationSeconds: 8,
				specDigest: 'c'.repeat(64),
				submittedBy: 'local-sidecar-operator',
				authorityDecisionId: 'decision-concurrent-claim'
			});

			const [left, right] = await Promise.all([
				store.processFixtureGenerationJob(created.id),
				store.processFixtureGenerationJob(created.id)
			]);
			for (const job of [left, right]) {
				expect(['running', 'ready_for_review']).toContain(job.status);
			}
			const settled = store.getFixtureGenerationJob(created.id)!;
			expect(settled.status, JSON.stringify(settled.quality?.findings)).toBe('ready_for_review');
			const claims = store.database
				.prepare(
					"SELECT COUNT(*) AS count FROM fixture_generation_state_revisions WHERE job_id = ? AND reason = 'fixture_media_generation_started'"
				)
				.get(created.id) as { count: number };
			expect(claims.count).toBe(1);

			const delivery = store.getFixtureMediaArtifact(created.id, 'delivery')!;
			const probe = await probeMedia(
				'ffprobe',
				'ffmpeg',
				delivery.privateLocator,
				120_000,
				false
			);
			expect(probe.durationSeconds).toBeGreaterThan(0);
			expect(probe.width).toBeGreaterThan(0);
			expect(probe.videoCodec).toBeTruthy();
			expect(
				readdirSync(join(artifacts, created.id)).filter((name) => name.endsWith('.tmp.mp4'))
			).toEqual([]);
			store.close();
		},
		120_000
	);
});
