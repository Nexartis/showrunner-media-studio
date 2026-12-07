// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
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

describe('OCME playlist handoff validation', () => {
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
