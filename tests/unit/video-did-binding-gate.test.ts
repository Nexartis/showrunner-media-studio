// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { djMixDraftSchema } from '../../src/lib/dj-mix/contracts.ts';
import { computeDjMixSplitSheet } from '../../src/lib/dj-mix/split-sheet.ts';
import type { DeliverableSplitSheet } from '../../src/lib/dj-mix/split-sheet-export.ts';
import { ensureVideoBinding } from '../../src/lib/server/showrunner-delivery/did-gate.ts';
import {
	readVideoDidBindingRecord,
	writeVideoDidBindingRecord
} from '../../src/lib/did/video-did-binding-store.ts';
import {
	buildVideoDidBindingRecord,
	VideoDidBindingError
} from '../../src/lib/did/video-did-binding.ts';

const CONTENT_DID = 'did:webvh:dev.ocmeregistry.com:content:0000000000000001';
const CREATOR_DID = 'did:webvh:dev.ocmeregistry.com:creator:0000000000823738';

function draft() {
	return djMixDraftSchema.parse({
		schemaVersion: 1,
		state: 'draft',
		title: 'Finalize fixture',
		artist: 'DJ Squircle',
		audio: {
			normalize: false,
			sources: [
				{
					id: 'source-1',
					filePath: '/tmp/source-1.wav',
					sha256: 'a'.repeat(64),
					byteLength: 1000,
					durationSeconds: 600,
					sampleRate: 44100,
					channels: 2,
					bitDepth: 16,
					codec: 'pcm_s16le',
					startOffsetSeconds: 0
				}
			]
		},
		tracks: [
			{
				id: 't1',
				index: 1,
				startSeconds: 0,
				endSeconds: 600,
				title: 'One',
				artist: 'Aster',
				splits: [
					{ creatorName: 'Aster', role: 'artist', sharePercent: 33.3333 },
					{ creatorName: 'Borealis', role: 'producer', sharePercent: 33.3333 },
					{ creatorName: 'Cyan', role: 'vocalist', sharePercent: 33.3334 }
				]
			}
		],
		branding: {},
		output: {}
	});
}

function declaredSheet(): DeliverableSplitSheet {
	return { ...computeDjMixSplitSheet(draft()), status: 'declared' };
}

describe('delivery video DID binding gate', () => {
	let root: string;
	let artifactPath: string;
	let artifactSha: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), 'did-binding-gate-'));
		artifactPath = join(root, 'master.mp4');
		const bytes = Buffer.from('rendered-master-fixture');
		writeFileSync(artifactPath, bytes);
		artifactSha = createHash('sha256').update(bytes).digest('hex');
	});
	afterEach(() => rmSync(root, { recursive: true, force: true }));

	it('generates and persists a pending binding at the moment the sha256 is known', async () => {
		const result = await ensureVideoBinding({
			artifactPath,
			artifactSha256: artifactSha,
			projectId: 'p',
			revision: 1,
			splitSheet: declaredSheet(),
			artifactRoot: root
		});
		expect(result.effect).toBe('created');
		expect(result.state).toBe('pending');
		expect(result.record.binding.sha256).toBe(artifactSha);
		expect(result.record.binding.splits.totalIntegerShares).toBe(100);
		const stored = await readVideoDidBindingRecord(root, artifactSha);
		expect(stored?.bindingDigest).toBe(result.digest);
		expect(readFileSync(result.path, 'utf8')).toContain('ocme-video-did-binding-record/v1');
	});

	it('is idempotent for unchanged bytes, split sheet and revision', async () => {
		const input = {
			artifactPath,
			artifactSha256: artifactSha,
			projectId: 'p',
			revision: 1,
			splitSheet: declaredSheet(),
			artifactRoot: root
		};
		const first = await ensureVideoBinding(input);
		const second = await ensureVideoBinding(input);
		expect(first.effect).toBe('created');
		expect(second.effect).toBe('noop');
		expect(second.digest).toBe(first.digest);
	});

	it('refuses a split sheet that no longer matches the recorded binding', async () => {
		await ensureVideoBinding({
			artifactPath,
			artifactSha256: artifactSha,
			projectId: 'p',
			revision: 1,
			splitSheet: declaredSheet(),
			artifactRoot: root
		});
		const changed = declaredSheet();
		changed.entries = changed.entries.map((entry, index) => ({
			...entry,
			creatorName: index === 0 ? `${entry.creatorName} (renamed)` : entry.creatorName
		}));
		await expect(
			ensureVideoBinding({
				artifactPath,
				artifactSha256: artifactSha,
				projectId: 'p',
				revision: 1,
				splitSheet: changed,
				artifactRoot: root
			})
		).rejects.toMatchObject({
			refusals: [expect.objectContaining({ code: 'did_doc_split_mismatch' })]
		});
	});

	it('refuses a record whose subject sha disagrees with its binding', async () => {
		const created = await ensureVideoBinding({
			artifactPath,
			artifactSha256: artifactSha,
			projectId: 'p',
			revision: 1,
			splitSheet: declaredSheet(),
			artifactRoot: root
		});
		writeFileSync(
			created.path,
			JSON.stringify({
				...created.record,
				subject: { ...created.record.subject, sha256: 'b'.repeat(64) }
			})
		);
		await expect(
			ensureVideoBinding({
				artifactPath,
				artifactSha256: artifactSha,
				projectId: 'p',
				revision: 1,
				splitSheet: declaredSheet(),
				artifactRoot: root
			})
		).rejects.toMatchObject({
			refusals: [expect.objectContaining({ code: 'did_doc_sha_mismatch' })]
		});
	});

	it('rebinds a pending record to the content and creator DID as a revision bump', async () => {
		await ensureVideoBinding({
			artifactPath,
			artifactSha256: artifactSha,
			projectId: 'p',
			revision: 1,
			splitSheet: declaredSheet(),
			artifactRoot: root
		});
		const bound = await ensureVideoBinding({
			artifactPath,
			artifactSha256: artifactSha,
			projectId: 'p',
			revision: 1,
			splitSheet: declaredSheet(),
			contentDid: CONTENT_DID,
			creatorDid: CREATOR_DID,
			artifactRoot: root
		});
		expect(bound.state).toBe('bound');
		expect(bound.record.binding.revision).toBe(2);
		expect(bound.record.subject.contentDid).toBe(CONTENT_DID);
	});

	it('refuses a stale revision on write', async () => {
		const base = await buildVideoDidBindingRecord({
			draftDid: 'dj-sets:p:r5',
			sha256: artifactSha,
			title: 'Finalize fixture',
			artist: 'DJ Squircle',
			durationSeconds: 300,
			revision: 5,
			boundAt: '2026-11-26T12:00:00.000Z',
			provenance: {
				pipeline: 'dj-sets',
				source: 'render',
				generatedBy: 'media-studio',
				generatedAt: '2026-11-26T12:00:00.000Z'
			},
			allocations: [{ creatorName: 'Aster', roles: ['artist'], integerShare: 100, percent: 100 }]
		});
		await writeVideoDidBindingRecord({ artifactRoot: root, record: base });
		const older = await buildVideoDidBindingRecord({
			draftDid: 'dj-sets:p:r3',
			sha256: artifactSha,
			title: 'Finalize fixture',
			artist: 'DJ Squircle',
			durationSeconds: 300,
			revision: 3,
			boundAt: '2026-11-26T11:00:00.000Z',
			provenance: {
				pipeline: 'dj-sets',
				source: 'render',
				generatedBy: 'media-studio',
				generatedAt: '2026-11-26T11:00:00.000Z'
			},
			allocations: [{ creatorName: 'Aster', roles: ['artist'], integerShare: 100, percent: 100 }]
		});
		await expect(
			writeVideoDidBindingRecord({ artifactRoot: root, record: older })
		).rejects.toBeInstanceOf(VideoDidBindingError);
	});
});
