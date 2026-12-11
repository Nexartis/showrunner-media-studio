// SPDX-License-Identifier: MIT
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { ControlPlaneConflictError } from '$lib/server/local-sqlite/errors';
import { createLocalSqliteControlPlaneStore } from '$lib/server/local-sqlite/node';
import { resolveCaptionModelPath } from '$lib/server/local-sqlite/node-media';
import { createDefaultFinishingProfile } from '$lib/finishing';

const roots: string[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('local measured media QC', () => {
	it('routes each caption quality choice to its explicit model and preserves the legacy base path', () => {
		expect(
			resolveCaptionModelPath(
				{
					whisperModelPath: '/models/legacy-base.bin',
					whisperModelPaths: {
						base: '/models/base.bin',
						small: '/models/small.bin'
					}
				},
				'base'
			)
		).toBe('/models/base.bin');
		expect(
			resolveCaptionModelPath(
				{ whisperModelPath: '/models/legacy-base.bin', whisperModelPaths: {} },
				'base'
			)
		).toBe('/models/legacy-base.bin');
		expect(
			resolveCaptionModelPath({ whisperModelPath: '/models/legacy-base.bin' }, 'small')
		).toBeUndefined();
	});

	it('fails closed when the measured raw fixture does not match the channel profile', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-qc-failure-'));
		roots.push(root);
		const store = createLocalSqliteControlPlaneStore({
			path: join(root, 'control-plane.db'),
			artifactRoot: join(root, 'artifacts'),
			fixtureSourceWidth: 640,
			fixtureSourceHeight: 360
		});
		const created = store.createFixtureGenerationJob({
			id: 'fixture-measured-qc-failure',
			projectId: 'channel-bumper-qc',
			briefRevision: 1,
			prompt: 'A rights-cleared fixture intentionally measures below the channel profile.',
			resolution: '1080p',
			aspectRatio: '16:9',
			durationSeconds: 8,
			specDigest: 'a'.repeat(64),
			submittedBy: 'local-sidecar-operator',
			authorityDecisionId: 'decision-qc-failure'
		});

		const processed = await store.processFixtureGenerationJob(created.id);
		expect(processed).toMatchObject({
			status: 'failed',
			quality: { status: 'failed' },
			rawArtifact: { probe: { width: 640, height: 360 } }
		});
		expect(processed.deliveryArtifact).toBeUndefined();
		expect(processed.quality?.findings.map((finding) => finding.code)).toContain('raw_dimensions');
		expect(() =>
			store.recordFixtureApproval({
				jobId: created.id,
				decision: 'approve',
				actorId: 'local-sidecar-operator',
				authorityDecisionId: 'decision-forged-approval'
			})
		).toThrow(ControlPlaneConflictError);
		store.close();
	}, 60_000);

	it('fails by name when captions are requested without an explicit model', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-captions-refusal-'));
		roots.push(root);
		const store = createLocalSqliteControlPlaneStore({
			path: join(root, 'control-plane.db'),
			artifactRoot: join(root, 'artifacts')
		});
		const finishing = createDefaultFinishingProfile();
		finishing.output = { ...finishing.output!, autoCaptions: true };
		const created = store.createFixtureGenerationJob({
			id: 'fixture-captions-missing-model',
			projectId: 'channel-bumper-captions',
			briefRevision: 1,
			prompt: 'A captioned channel ident.',
			resolution: '1080p',
			aspectRatio: '16:9',
			durationSeconds: 8,
			finishing,
			specDigest: 'b'.repeat(64),
			submittedBy: 'local-sidecar-operator',
			authorityDecisionId: 'decision-captions-refusal'
		});

		const processed = await store.processFixtureGenerationJob(created.id);
		expect(processed).toMatchObject({
			status: 'failed',
			failureReason: 'finishing_captions_model_required'
		});
		expect(processed.deliveryArtifact).toBeUndefined();
		store.close();
	}, 60_000);
});
