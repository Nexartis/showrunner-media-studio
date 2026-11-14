// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// The validator is a plain ESM CLI script, deliberately dependency-free.
import { validateHandoff } from '../../scripts/playlist-handoff.mjs';

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
	const root = mkdtempSync(join(tmpdir(), 'handoff-'));
	roots.push(root);
	const wheel = join(root, 'wheel.mp4');
	writeFileSync(wheel, 'not a real video');
	return {
		root,
		wheel,
		handoff: {
			schema: 'aimvs-showrunner-playlist-handoff/v1',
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

	it('refuses a gap in the playlist order', () => {
		const { handoff } = fixture();
		handoff.saveCompilation.items[1].order = 3;
		expect(validateHandoff(handoff).errors).toContain('item_1_order_invalid');
	});

	it('refuses a non-approved playlist and a missing wheel', () => {
		const { handoff, wheel } = fixture();
		handoff.saveCompilation.status = 'pending_approval';
		rmSync(wheel);
		const result = validateHandoff(handoff);
		expect(result.errors).toEqual(
			expect.arrayContaining(['playlist_status_not_approved', 'wheel_file_missing'])
		);
	});

	it('warns when the wheel is outside the Showrunner upload roots', () => {
		const { handoff } = fixture();
		const result = validateHandoff(handoff, { uploadRoots: ['/definitely/not/here'] });
		expect(result.valid).toBe(true);
		expect(result.warnings).toContain('wheel_outside_showrunner_upload_roots');
	});
});
