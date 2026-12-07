// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';
import {
	chooseTickStep,
	clampSeconds,
	formatTimelineTime,
	generateTicks,
	percentForSeconds,
	secondsAtClientX
} from '../../src/lib/components/shared/timeline-ticks';

describe('shared timeline primitives', () => {
	it('clamps seconds to the programme duration', () => {
		expect(clampSeconds(-3, 10)).toBe(0);
		expect(clampSeconds(4.5, 10)).toBe(4.5);
		expect(clampSeconds(30, 10)).toBe(10);
		expect(clampSeconds(Number.NaN, 10)).toBe(0);
		expect(clampSeconds(5, 0)).toBe(0);
		expect(clampSeconds(5, Number.POSITIVE_INFINITY)).toBe(0);
	});

	it('converts seconds to a bounded percentage', () => {
		expect(percentForSeconds(5, 10)).toBe(50);
		expect(percentForSeconds(-1, 10)).toBe(0);
		expect(percentForSeconds(12, 10)).toBe(100);
		expect(percentForSeconds(5, 0)).toBe(0);
	});

	it('chooses a readable tick step for the zoom level', () => {
		expect(chooseTickStep(100)).toBe(1);
		expect(chooseTickStep(10)).toBe(10);
		expect(chooseTickStep(1)).toBe(120);
		expect(chooseTickStep(0.1)).toBe(900);
		expect(chooseTickStep(Number.NaN)).toBe(120);
	});

	it('formats times as padded minutes and seconds', () => {
		expect(formatTimelineTime(0)).toBe('00:00');
		expect(formatTimelineTime(65)).toBe('01:05');
		expect(formatTimelineTime(3661)).toBe('61:01');
		expect(formatTimelineTime(-4)).toBe('00:00');
		expect(formatTimelineTime(Number.NaN)).toBe('00:00');
		expect(formatTimelineTime(1.25, 1)).toBe('00:01.3');
		expect(formatTimelineTime(59.9, 1)).toBe('00:59.9');
	});

	it('generates ascending ticks with positions, labels, and majors', () => {
		const ticks = generateTicks(10, 10);

		expect(ticks.map((tick) => tick.seconds)).toEqual([0, 10]);
		expect(ticks.map((tick) => tick.x)).toEqual([0, 100]);
		expect(ticks.map((tick) => tick.label)).toEqual(['00:00', '00:10']);
		expect(ticks[0]?.major).toBe(true);
		expect(ticks[1]?.major).toBe(false);
	});

	it('uses sub-second labels when zoomed in', () => {
		const ticks = generateTicks(1, 200);

		expect(ticks.map((tick) => tick.seconds)).toEqual([0, 0.5, 1]);
		expect(ticks.map((tick) => tick.label)).toEqual(['00:00.0', '00:00.5', '00:01.0']);
	});

	it('adds a terminal tick when the duration is not on the step grid', () => {
		const ticks = generateTicks(30, Number.NaN);

		expect(ticks.map((tick) => tick.seconds)).toEqual([0, 30]);
		expect(ticks[1]?.major).toBe(true);
	});

	it('returns no ticks for an empty timeline', () => {
		expect(generateTicks(0, 10)).toEqual([]);
		expect(generateTicks(-5, 10)).toEqual([]);
	});

	it('maps a client x coordinate onto the timeline', () => {
		const rect = { left: 100, width: 200 };

		expect(secondsAtClientX(200, rect, 10)).toBe(5);
		expect(secondsAtClientX(0, rect, 10)).toBe(0);
		expect(secondsAtClientX(400, rect, 10)).toBe(10);
		expect(secondsAtClientX(200, { left: 0, width: 0 }, 10)).toBe(0);
	});
});
