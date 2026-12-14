// SPDX-License-Identifier: MIT

import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
	appendScreeningMarkerAtomic,
	computeScreeningMarkerSha256,
	parseScreeningMarkerV1,
	readScreeningMarkersForAsset,
	recordVerifiedMasterPullAtomic
} from '../../src/lib/server/omarchy-screening-receiver.ts';

const tempDirs: string[] = [];

afterEach(() => {
	while (tempDirs.length > 0) {
		rmSync(tempDirs.pop()!, { recursive: true, force: true });
	}
});

// Canonical test vector from `omarchy-kit/spec/vectors/media_companion_v1.json`
const CANONICAL_VECTOR_MARKER = {
	schema: 'omarchy.screening-marker/v1',
	v: 1,
	marker_id: 'sm_01JFXMARKER001',
	created_at: '2026-12-14T05:07:00Z',
	author_kid: 'dev_owner_01',
	asset_sha256: 'b9c0b9858b1ca34cfb5e93e89d217826366fedfc1d91e8bfd0aa686d3baa987f',
	take_group_id: 'tg_01JFX9K2ABCDEF',
	linked_playlist_id: 'lp_01JFXTESTPLAYLIST1',
	timecode_ms: 42300,
	range_end_ms: 43800,
	category: 'pacing',
	verdict: 'needs_fix',
	note: 'Trim 1.5s dead air before bass drop',
	target_studio_app: 'open-creator-studio',
	cubicle_thread_id: 'thr_01JFX'
} as const;

const CANONICAL_VECTOR_SHA256 = '137298431ac260b8907a59b1491c40cab23b8d6f35147f29d8fb23943c264d8e';

describe('Showrunner Media Studio inbound omarchy.screening-marker/v1 receiver', () => {
	it('matches the canonical omarchy-kit JCS SHA-256 test vector byte-for-byte', () => {
		const parsed = parseScreeningMarkerV1(CANONICAL_VECTOR_MARKER);
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;
		expect(parsed.markerSha256).toBe(CANONICAL_VECTOR_SHA256);
		expect(computeScreeningMarkerSha256(parsed.marker)).toBe(CANONICAL_VECTOR_SHA256);
	});

	it('rejects markers addressed to another studio, unknown keys, and invalid ranges', () => {
		expect(
			appendScreeningMarkerAtomic('/tmp/unused', CANONICAL_VECTOR_MARKER)
		).toEqual({ ok: false, error: 'target_studio_app_mismatch' });
		expect(parseScreeningMarkerV1({ ...CANONICAL_VECTOR_MARKER, extra: true }).ok).toBe(false);
		expect(parseScreeningMarkerV1({ ...CANONICAL_VECTOR_MARKER, range_end_ms: 42300 }).ok).toBe(false);
	});

	it('persists Showrunner screening markers sorted by timecode with conflict detection', () => {
		const dir = mkdtempSync(join(tmpdir(), 'showrunner-markers-'));
		tempDirs.push(dir);
		const srMarker = { ...CANONICAL_VECTOR_MARKER, target_studio_app: 'showrunner-media-studio' as const };

		const r1 = appendScreeningMarkerAtomic(dir, srMarker);
		expect(r1.ok).toBe(true);
		if (!r1.ok) return;
		expect(r1.duplicate).toBe(false);

		const rDup = appendScreeningMarkerAtomic(dir, srMarker);
		expect(rDup.ok).toBe(true);
		if (!rDup.ok) return;
		expect(rDup.duplicate).toBe(true);

		expect(
			appendScreeningMarkerAtomic(dir, { ...srMarker, note: 'Conflicting edit' })
		).toEqual({ ok: false, error: 'marker_id_conflict' });

		const r0 = appendScreeningMarkerAtomic(dir, {
			...srMarker,
			marker_id: 'sm_01JFXMARKER000',
			timecode_ms: 5000,
			range_end_ms: null,
			verdict: 'approved' as const,
			note: 'Broadcast slate approved'
		});
		expect(r0.ok).toBe(true);

		const stored = readScreeningMarkersForAsset(dir, srMarker.asset_sha256);
		expect(stored.map((s) => s.marker.marker_id)).toEqual(['sm_01JFXMARKER000', 'sm_01JFXMARKER001']);
	});
});

describe('Showrunner Media Studio verified master pull provenance ledger', () => {
	it('verifies on-disk SHA-256 for Voyager Vault & OCME Registry pulls and fails closed on tampered files', () => {
		const root = mkdtempSync(join(tmpdir(), 'showrunner-pulls-'));
		tempDirs.push(root);

		const payload = Buffer.from('showrunner-verified-master-video-bytes');
		const sha = createHash('sha256').update(payload).digest('hex');
		writeFileSync(join(root, 'intake.mp4'), payload);

		const vaultPull = recordVerifiedMasterPullAtomic(root, {
			pull_id: 'pull_sr_vault_001',
			pulled_at: '2026-12-14T09:10:00Z',
			source: 'voyager_vault',
			asset_sha256: sha,
			local_rel_path: 'intake.mp4',
			bundle_id: 'vb_01jxyzshowrun1',
			manifest_sha256: '1'.repeat(64),
			ciphertext_merkle_sha256: '2'.repeat(64),
			ocme_content_did: null,
			ocme_media_did: null,
			license_code: null,
			x402_receipt_hash: null,
			split_sheet_did: null
		});
		expect(vaultPull.ok).toBe(true);

		// Hash mismatch rejected
		const badHash = recordVerifiedMasterPullAtomic(root, {
			pull_id: 'pull_sr_bad_hash',
			pulled_at: '2026-12-14T09:11:00Z',
			source: 'ocme_registry',
			asset_sha256: '0'.repeat(64),
			local_rel_path: 'intake.mp4',
			bundle_id: null,
			manifest_sha256: null,
			ciphertext_merkle_sha256: null,
			ocme_content_did: 'did:webvh:ocmeregistry.com:content:vid-1',
			ocme_media_did: null,
			license_code: 'CC-BY-4.0',
			x402_receipt_hash: null,
			split_sheet_did: null
		});
		expect(badHash).toEqual({ ok: false, error: 'pulled_asset_sha256_mismatch' });

		// Symlink rejected
		symlinkSync(join(root, 'intake.mp4'), join(root, 'sym.mp4'));
		const symPull = recordVerifiedMasterPullAtomic(root, {
			pull_id: 'pull_sr_sym_001',
			pulled_at: '2026-12-14T09:12:00Z',
			source: 'ocme_registry',
			asset_sha256: sha,
			local_rel_path: 'sym.mp4',
			bundle_id: null,
			manifest_sha256: null,
			ciphertext_merkle_sha256: null,
			ocme_content_did: 'did:webvh:ocmeregistry.com:content:vid-1',
			ocme_media_did: null,
			license_code: 'CC-BY-4.0',
			x402_receipt_hash: null,
			split_sheet_did: null
		});
		expect(symPull).toEqual({ ok: false, error: 'pulled_asset_missing_or_symlink' });

		// Intermediate directory symlink escape MUST be rejected
		const outside = mkdtempSync(join(tmpdir(), 'showrunner-outside-'));
		tempDirs.push(outside);
		writeFileSync(join(outside, 'secret.mp4'), payload);
		symlinkSync(outside, join(root, 'linked_dir'), process.platform === 'win32' ? 'junction' : 'dir');
		const escapePull = recordVerifiedMasterPullAtomic(root, {
			pull_id: 'pull_sr_escape_001',
			pulled_at: '2026-12-14T09:13:00Z',
			source: 'ocme_registry',
			asset_sha256: sha,
			local_rel_path: 'linked_dir/secret.mp4',
			bundle_id: null,
			manifest_sha256: null,
			ciphertext_merkle_sha256: null,
			ocme_content_did: 'did:webvh:ocmeregistry.com:content:vid-2',
			ocme_media_did: null,
			license_code: 'CC-BY-4.0',
			x402_receipt_hash: null,
			split_sheet_did: null
		});
		expect(escapePull).toEqual({ ok: false, error: 'local_path_escapes_project_root' });

		// Lone UTF-16 surrogate rejected
		expect(parseScreeningMarkerV1({ ...CANONICAL_VECTOR_MARKER, note: 'bad \uD800 surrogate' }).ok).toBe(false);
	});
});
