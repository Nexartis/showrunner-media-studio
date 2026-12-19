// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';
import { buildShortEpisodicArgs } from '../../scripts/brand-showrunner-video.mjs';

describe('Short Film / Episodic Short bottom-center sliding lower-third', () => {
	it('formats Creator | Title | Handle centered at bottom with 0.6s right-in, 7.0s hold, 0.6s left-out on intro and outro', () => {
		const built = buildShortEpisodicArgs({
			source: '/tmp/in.mp4',
			outputFile: '/tmp/out.mp4',
			durationSeconds: 120,
			logoPath: '',
			fontPath: '/tmp/poppins-500-normal.ttf',
			encoder: 'software-h264',
			attribution: {
				creator: 'Joe Green',
				title: '001 FP',
				handles: 'YT: @FP_n9j',
				platform: 'YT'
			}
		});

		const filterIdx = built.args.indexOf('-filter_complex');
		expect(filterIdx).toBeGreaterThan(-1);
		const filter = built.args[filterIdx + 1];

		// Exact single-line format: Creator name | Video Title | social handle
		expect(filter).toContain("text='Joe Green | 001 FP | YT\\: @FP_n9j'");
		// Bottom-center alignment & baseline
		expect(filter).toContain('(w-tw)/2');
		expect(filter).toContain('y=1032-ascent');
		// Intro window: 0.000 -> 0.600 (slide in from right) -> 7.600 (7.0s hold) -> 8.200 (slide out left)
		expect(filter).toContain('between(t,0,8.200)');
		expect(filter).toContain('lt(t,0.600)');
		expect(filter).toContain('lt(t,7.600)');
		// Outro window: 111.800 -> 112.400 (slide in from right) -> 119.400 (7.0s hold) -> 120.000 (slide out left)
		expect(filter).toContain('between(t,111.800,120.000)');
		expect(filter).toContain('lt(t,112.400)');
		expect(filter).toContain('lt(t,119.400)');
		expect(built.overlays).toContain('showrunner-short-episodic-opening-slide');
		expect(built.overlays).toContain('showrunner-short-episodic-closing-slide');
	});

	it('auto-scales font size down for long single-line credits and prepends platform prefix when unprefixed', () => {
		const built = buildShortEpisodicArgs({
			source: '/tmp/in.mp4',
			outputFile: '/tmp/out.mp4',
			durationSeconds: 60,
			logoPath: '',
			fontPath: '/tmp/poppins-500-normal.ttf',
			encoder: 'software-h264',
			attribution: {
				creator: 'Lyghtmare Studios Collective',
				title: 'The Weed Wizards of Antioch Episode One: Rotarrans Tower',
				handles: '@lyghtmarestudios',
				platform: 'YT'
			}
		});

		const filter = built.args[built.args.indexOf('-filter_complex') + 1];
		expect(filter).toContain('YT\\: @lyghtmarestudios');
		const fsMatch = filter.match(/fontsize=(\d+)/);
		expect(fsMatch).not.toBeNull();
		const fs = Number(fsMatch![1]);
		expect(fs).toBeGreaterThanOrEqual(24);
		expect(fs).toBeLessThan(44);
	});
});
