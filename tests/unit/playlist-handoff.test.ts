// SPDX-License-Identifier: MIT
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
// The validator is a plain ESM CLI script, deliberately dependency-free.
import { validateHandoff } from '../../scripts/playlist-handoff.mjs';

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(prefix = 'handoff-') {
	const root = mkdtempSync(join(tmpdir(), prefix));
	roots.push(root);
	const wheel = join(root, 'wheel.mp4');
	writeFileSync(wheel, 'not a real video');
	return {
		root,
		wheel,
		handoff: {
			schema: 'aimvs-showrunner-playlist-handoff/v1',
			compilation: { artifact: {
				outputPath: wheel,
				sha256: createHash('sha256').update('not a real video').digest('hex'),
				byteLength: Buffer.byteLength('not a real video')
			} },
			saveCompilation: {
				title: 'AIMVS Weekly Broadcast',
				status: 'approved',
				publishToBroadcaster: false,
				idempotencyKey: 'aimvs-wheel-abc123',
				items: [
					{ title: 'Gold Hour', creatorName: 'Blake Brody', order: 1 },
					{ title: 'In The Hours Between', creatorName: 'Veil Of Aurora', order: 2 }
				]
			},
			wheelUpload: {
				kind: 'show_reel',
				filePath: wheel,
				idempotencyKey: 'aimvs-wheel-abc123-wheel'
			}
		}
	};
}

function publicationFixture() {
	const { handoff, root, wheel } = fixture();
	return {
		root,
		wheel,
		handoff: {
			...handoff,
			compilation: { artifact: { ...handoff.compilation.artifact, totalDurationSeconds: 30.5 } },
			wheelUpload: { ...handoff.wheelUpload, localPath: wheel, durationSeconds: 30 },
			publish: {
				operation: 'broadcast.publish_playlist',
				body: { playlistId: '<from saveCompilation response>', channelId: 'channel-dev' },
				idempotencyKey: 'aimvs-wheel-abc123-publish'
			}
		}
	};
}

const broadcastDid = 'did:webvh:dev.ocmeregistry.com:broadcast:fixture';
const playlistId = 'did:webvh:dev.ocmeregistry.com:playlist:fixture';

function receipt() {
	return {
		structuredContent: {
			status: 200,
			data: {
				success: true,
				deferred: false,
				data: {
					playlistId,
					channelId: 'channel-dev',
					broadcast: { id: broadcastDid, broadcastDid, channelId: 'channel-dev' }
				}
			}
		}
	};
}

describe('OCME playlist handoff validation', () => {
	it('accepts the upload path and duration carried by the new handoff and verifies the exact MCP receipt', () => {
		const { handoff, root } = publicationFixture();
		expect(validateHandoff(handoff, { uploadRoots: [root] }).valid).toBe(true);
		expect(validateHandoff(handoff, {
			uploadRoots: [root], playlistId, publicationReceipt: receipt()
		})).toEqual({ valid: true, errors: [], warnings: [] });
	});

	it('refuses conflicting upload aliases and an altered duration', () => {
		const { handoff, root, wheel } = publicationFixture();
		handoff.wheelUpload.localPath = join(root, 'alias.mp4');
		symlinkSync(wheel, handoff.wheelUpload.localPath);
		handoff.wheelUpload.durationSeconds = 31;
		expect(validateHandoff(handoff, { uploadRoots: [root] }).errors).toEqual(
			expect.arrayContaining(['wheel_path_alias_mismatch', 'wheel_duration_invalid'])
		);
	});

	it('refuses inline publication, a deployment-managed override, and execution flags', () => {
		const { handoff, root } = publicationFixture();
		handoff.saveCompilation.publishToBroadcaster = true;
		const override = { ...handoff.publish, body: { ...handoff.publish.body, broadcasterDid: 'legacy' } };
		expect(validateHandoff({ ...handoff, publish: override }, { uploadRoots: [root] }).errors).toEqual(
			expect.arrayContaining(['inline_publish_unsupported', 'publish_descriptor_invalid'])
		);
		expect(validateHandoff({ ...handoff, publish: { ...handoff.publish, confirm: true, dryRun: false } }, {
			uploadRoots: [root]
		}).errors).toContain('publish_descriptor_invalid');
	});

	it('refuses deferred, wrong-scope, and missing canonical publication receipts', () => {
		const { handoff, root } = publicationFixture();
		const options = { uploadRoots: [root], playlistId };
		const badReceipts = [
			receipt(),
			receipt(),
			receipt(),
			receipt()
		];
		badReceipts[0].structuredContent.data.deferred = true;
		badReceipts[1].structuredContent.data.data.playlistId = 'wrong-playlist';
		badReceipts[2].structuredContent.data.data.channelId = 'wrong-channel';
		badReceipts[3].structuredContent.data.data.broadcast.broadcastDid = 'not-a-did';
		for (const publicationReceipt of [...badReceipts, { structuredContent: { status: 200 } }]) {
			expect(validateHandoff(handoff, { ...options, publicationReceipt }).errors)
				.toContain('publication_receipt_invalid');
		}
	});

	it('checks a saved MCP receipt through the CLI without a live session', () => {
		const { handoff, root } = publicationFixture();
		const handoffPath = join(root, 'handoff.json');
		const receiptPath = join(root, 'receipt.json');
		writeFileSync(handoffPath, JSON.stringify(handoff));
		writeFileSync(receiptPath, JSON.stringify(receipt()));
		const script = fileURLToPath(new URL('../../scripts/playlist-handoff.mjs', import.meta.url));
		const run = spawnSync(process.execPath, [
			script, '--handoff', handoffPath, '--publication-receipt', receiptPath, '--playlist-id', playlistId, '--json'
		], { encoding: 'utf8', env: { ...process.env, SHOWRUNNER_UPLOAD_ROOTS: root } });
		expect(run.status).toBe(0);
		expect(JSON.parse(run.stdout).valid).toBe(true);
	});

	it('accepts an ordered, approved handoff with an existing wheel', () => {
		const { handoff, root } = fixture();
		expect(validateHandoff(handoff, { uploadRoots: [root] })).toEqual({
			valid: true,
			errors: [],
			warnings: []
		});
	});

	it('refuses an equal-size wheel replacement after the handoff was emitted', () => {
		const { handoff, root, wheel } = fixture();
		writeFileSync(wheel, 'x'.repeat(handoff.compilation.artifact.byteLength));
		expect(validateHandoff(handoff, { uploadRoots: [root] }).errors).toContain('wheel_artifact_digest_mismatch');
	});

	it('requires artifact evidence and binds the handoff to its original output path', () => {
		const { handoff, root } = fixture();
		const another = join(root, 'another.mp4');
		writeFileSync(another, 'not a real video');
		handoff.wheelUpload.filePath = another;
		expect(validateHandoff(handoff, { uploadRoots: [root] }).errors).toContain('wheel_artifact_path_mismatch');
		handoff.compilation.artifact.sha256 = '';
		expect(validateHandoff(handoff, { uploadRoots: [root] }).errors).toContain('wheel_artifact_evidence_invalid');
	});

	it('refuses a wheel whose size differs from its emitted artifact evidence', () => {
		const { handoff, root, wheel } = fixture();
		writeFileSync(wheel, 'short');
		expect(validateHandoff(handoff, { uploadRoots: [root] }).errors).toContain('wheel_artifact_size_mismatch');
	});

	it('refuses a gap in the playlist order', () => {
		const { handoff, root } = fixture();
		handoff.saveCompilation.items[1].order = 3;
		expect(validateHandoff(handoff, { uploadRoots: [root] }).errors).toContain(
			'item_1_order_invalid'
		);
	});

	it('refuses a non-approved playlist and a missing wheel', () => {
		const { handoff, wheel, root } = fixture();
		handoff.saveCompilation.status = 'pending_approval';
		rmSync(wheel);
		const result = validateHandoff(handoff, { uploadRoots: [root] });
		expect(result.errors).toEqual(
			expect.arrayContaining(['playlist_status_not_approved', 'wheel_file_missing'])
		);
	});

	it('fails closed when the Showrunner upload roots are unset', () => {
		const { handoff } = fixture();
		const result = validateHandoff(handoff);
		expect(result.valid).toBe(false);
		expect(result.errors).toContain('showrunner_upload_roots_unconfigured');
	});

	it('fails closed when the wheel is outside the Showrunner upload roots', () => {
		const { handoff } = fixture();
		const result = validateHandoff(handoff, { uploadRoots: ['/definitely/not/here'] });
		expect(result.valid).toBe(false);
		expect(result.errors).toContain('wheel_outside_showrunner_upload_roots');
	});

	it('refuses a symlink that escapes the configured upload root', () => {
		const { handoff, root } = fixture();
		const outside = mkdtempSync(join(tmpdir(), 'handoff-outside-'));
		roots.push(outside);
		const outsideWheel = join(outside, 'wheel.mp4');
		writeFileSync(outsideWheel, 'not a real video');
		const link = join(root, 'linked-wheel.mp4');
		symlinkSync(outsideWheel, link);
		handoff.wheelUpload.filePath = link;

		const result = validateHandoff(handoff, { uploadRoots: [root] });
		expect(result.valid).toBe(false);
		expect(result.errors).toContain('wheel_outside_showrunner_upload_roots');
	});

	it('runs main() when the handoff path contains spaces', () => {
		const { handoff, root } = fixture('handoff space-');
		const handoffPath = join(root, 'handoff file.json');
		writeFileSync(handoffPath, JSON.stringify(handoff));
		const script = fileURLToPath(new URL('../../scripts/playlist-handoff.mjs', import.meta.url));

		const run = spawnSync(process.execPath, [script, '--handoff', handoffPath, '--json'], {
			encoding: 'utf8',
			env: { ...process.env, SHOWRUNNER_UPLOAD_ROOTS: root }
		});

		expect(run.status).toBe(0);
		expect(JSON.parse(run.stdout).valid).toBe(true);
	});
});
