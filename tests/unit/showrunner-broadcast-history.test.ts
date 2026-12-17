// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';
import { resolveDefaultChannelOrigin } from '../../src/lib/server/showrunner-broadcast-history';

describe('resolveDefaultChannelOrigin', () => {
	it('maps Channel 1 musicvideoshow.ai hosts to musicvideochannel.ai', () => {
		expect(resolveDefaultChannelOrigin('https://musicvideoshow.ai')).toBe(
			'https://musicvideochannel.ai'
		);
		expect(resolveDefaultChannelOrigin('https://dev.musicvideoshow.ai')).toBe(
			'https://dev.musicvideochannel.ai'
		);
	});

	it('maps Channel 2 Action! Dirt, Surf, Snow showrunners to dirtsurfsnow.com', () => {
		for (const origin of [
			'https://surfingvideos.link',
			'https://redrocksrule.link',
			'https://popfilms.link',
			'https://mythosengine.link',
			'https://boutscout.link'
		]) {
			expect(resolveDefaultChannelOrigin(origin)).toBe('https://dirtsurfsnow.com');
		}
	});

	it('maps CH 04–CH 09 showrunners and Topology Pattern B upload.<apex> hosts to their companion broadcasters', () => {
		expect(resolveDefaultChannelOrigin('https://upload.thesoundroom.link')).toBe(
			'https://thesoundroom.link'
		);
		expect(resolveDefaultChannelOrigin('https://spacetimeengine.link')).toBe(
			'https://solunaria.link'
		);
		expect(resolveDefaultChannelOrigin('https://captainbrak.link')).toBe(
			'https://desertshack.link'
		);
		expect(resolveDefaultChannelOrigin('https://futureshow.link')).toBe('https://eacc.tv');
		expect(resolveDefaultChannelOrigin('https://showrunner.link')).toBe(
			'https://broadcastcubi.link'
		);
		expect(resolveDefaultChannelOrigin('https://upload.eacc.tv')).toBe('https://eacc.tv');
		expect(resolveDefaultChannelOrigin('https://upload.livewellchannel.com')).toBe(
			'https://livewellchannel.com'
		);
	});

	it('returns empty string for unknown or invalid hosts', () => {
		expect(resolveDefaultChannelOrigin('https://other-showrunner.example')).toBe('');
		expect(resolveDefaultChannelOrigin('')).toBe('');
		expect(resolveDefaultChannelOrigin('not-a-url')).toBe('');
	});
});
