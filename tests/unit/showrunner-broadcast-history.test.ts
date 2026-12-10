// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';
import { resolveDefaultChannelOrigin } from '../../src/lib/server/showrunner-broadcast-history';

describe('resolveDefaultChannelOrigin', () => {
	it('maps Channel 1 musicvideoshow.ai hosts to musicvideochannel.ai', () => {
		expect(resolveDefaultChannelOrigin('https://musicvideoshow.ai')).toBe(
			'https://musicvideochannel.ai'
		);
		expect(resolveDefaultChannelOrigin('https://dev.musicvideoshow.ai')).toBe(
			'https://musicvideochannel.ai'
		);
	});

	it('maps Channel 2 Action Sports showrunners to ensenadabeach.link', () => {
		for (const origin of [
			'https://surfingvideos.link',
			'https://redrocksrule.link',
			'https://popfilms.link',
			'https://mythosengine.link'
		]) {
			expect(resolveDefaultChannelOrigin(origin)).toBe('https://ensenadabeach.link');
		}
	});

	it('maps Channel 3 Solunaria and Channel 6 Desert Shack showrunners to their companion broadcasters', () => {
		expect(resolveDefaultChannelOrigin('https://spacetimeengine.link')).toBe(
			'https://solunaria.link'
		);
		expect(resolveDefaultChannelOrigin('https://captainbrak.link')).toBe(
			'https://desertshack.link'
		);
	});

	it('returns empty string for unknown or invalid hosts', () => {
		expect(resolveDefaultChannelOrigin('https://other-showrunner.example')).toBe('');
		expect(resolveDefaultChannelOrigin('')).toBe('');
		expect(resolveDefaultChannelOrigin('not-a-url')).toBe('');
	});
});
