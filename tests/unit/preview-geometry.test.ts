// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';
import {
	clearExplicitPlacement,
	overlayAxisExplicit,
	overlayOpacityAtTime,
	overlayPositionAtTime,
	placeDraggedOverlay,
	placeDraggedOverlayAxis,
	pointerFraction,
	type LogoOverlay
} from '$lib/finishing';

function logo(patch: Partial<LogoOverlay> = {}): LogoOverlay {
	return {
		kind: 'logo',
		id: 'mark',
		assetId: 'asset-mark',
		anchor: 'top-right',
		margin: 0.04,
		opacity: 1,
		width: 0.15,
		timing: { startSeconds: 0, endSeconds: 10, fadeInSeconds: 0, fadeOutSeconds: 0 },
		...patch
	};
}

describe('finishing preview geometry', () => {
	it('interpolates a dragged keyframe and holds the ends', () => {
		const overlay = logo({
			keyframes: [
				{ timeSeconds: 0, x: 0.1, y: 0.2 },
				{ timeSeconds: 10, x: 0.9, y: 0.6 }
			]
		});
		expect(overlayPositionAtTime(overlay, 5)).toEqual({ x: 0.5, y: 0.4 });
		expect(overlayPositionAtTime(overlay, -1)).toEqual({ x: 0.1, y: 0.2 });
		expect(overlayPositionAtTime(overlay, 12)).toEqual({ x: 0.9, y: 0.6 });
	});

	it('resolves each missing axis from the anchor independently', () => {
		expect(overlayPositionAtTime(logo(), 0)).toEqual({ x: 0.96, y: 0.04 });
		expect(overlayPositionAtTime(logo({ x: 0.2 }), 0)).toEqual({ x: 0.2, y: 0.04 });
		expect(overlayPositionAtTime(logo({ y: 0.8 }), 0)).toEqual({ x: 0.96, y: 0.8 });
		expect(overlayPositionAtTime(logo({ x: 0.2, y: 0.3 }), 0)).toEqual({ x: 0.2, y: 0.3 });
	});

	it('tracks which axes carry an explicit point', () => {
		expect(overlayAxisExplicit(logo(), 'x')).toBe(false);
		expect(overlayAxisExplicit(logo(), 'y')).toBe(false);
		expect(overlayAxisExplicit(logo({ x: 0.4 }), 'x')).toBe(true);
		expect(overlayAxisExplicit(logo({ x: 0.4 }), 'y')).toBe(false);
		expect(
			overlayAxisExplicit(logo({ keyframes: [{ timeSeconds: 0, x: 0.1, y: 0.2 }] }), 'y')
		).toBe(true);
	});

	it('scales preview opacity by the editable fade', () => {
		const overlay = logo({
			opacity: 0.5,
			timing: { startSeconds: 1, endSeconds: 9, fadeInSeconds: 2, fadeOutSeconds: 2 }
		});
		expect(overlayOpacityAtTime(overlay, 0, 10)).toBe(0);
		expect(overlayOpacityAtTime(overlay, 2, 10)).toBeCloseTo(0.25);
		expect(overlayOpacityAtTime(overlay, 5, 10)).toBe(0.5);
		expect(overlayOpacityAtTime(overlay, 8, 10)).toBeCloseTo(0.25);
		expect(overlayOpacityAtTime(overlay, 5, 0)).toBe(0);
	});

	it('clamps a pointer to the preview and refuses a zero extent', () => {
		expect(pointerFraction(-10, 0, 100)).toBe(0);
		expect(pointerFraction(250, 0, 100)).toBe(1);
		expect(pointerFraction(25, 0, 100)).toBe(0.25);
		expect(pointerFraction(25, 0, 0)).toBeUndefined();
	});

	it('writes a center point, or replaces the playhead keyframe when one exists', () => {
		expect(placeDraggedOverlay(logo(), 0.4, 0.35, 1)).toEqual({ x: 0.4, y: 0.35 });
		expect(
			placeDraggedOverlay(
				logo({
					keyframes: [
						{ timeSeconds: 1, x: 0.1, y: 0.1 },
						{ timeSeconds: 4, x: 0.8, y: 0.2 }
					]
				}),
				0.55,
				0.66,
				1.02
			)
		).toEqual({
			keyframes: [
				{ timeSeconds: 1, x: 0.55, y: 0.66 },
				{ timeSeconds: 4, x: 0.8, y: 0.2 }
			]
		});
		expect(() => placeDraggedOverlay(logo(), 1.2, 0.2, 0)).toThrow('finishing_drag_point_invalid');
	});

	it('edits one axis without converting the other from its anchor', () => {
		expect(placeDraggedOverlayAxis(logo(), 'x', 0.3, 0)).toEqual({ x: 0.3 });
		expect(placeDraggedOverlayAxis(logo({ x: 0.2 }), 'y', 0.7, 0)).toEqual({ y: 0.7 });
		expect(() => placeDraggedOverlayAxis(logo(), 'x', 1.2, 0)).toThrow(
			'finishing_drag_point_invalid'
		);
	});

	it('multiplies overlapping logo fades and keeps text on the minimum', () => {
		const timing = { startSeconds: 0, endSeconds: 10, fadeInSeconds: 6, fadeOutSeconds: 6 };
		expect(overlayOpacityAtTime(logo({ opacity: 1, timing }), 5, 10)).toBeCloseTo(
			(5 / 6) * (5 / 6)
		);
		expect(
			overlayOpacityAtTime(
				{
					kind: 'text',
					opacity: 1,
					timing
				},
				5,
				10
			)
		).toBeCloseTo(5 / 6);
	});

	it('clears keyframes when the operator picks an anchor', () => {
		const overlay = logo({
			x: 0.2,
			y: 0.3,
			keyframes: [{ timeSeconds: 1, x: 0.4, y: 0.5 }]
		});
		clearExplicitPlacement(overlay);
		expect(overlay.x).toBeUndefined();
		expect(overlay.y).toBeUndefined();
		expect(overlay.keyframes).toBeUndefined();
	});

	it('writes a keyframe holding the untouched axis at the playhead', () => {
		const overlay = logo({
			keyframes: [
				{ timeSeconds: 0, x: 0.1, y: 0.2 },
				{ timeSeconds: 10, x: 0.9, y: 0.6 }
			]
		});
		expect(placeDraggedOverlayAxis(overlay, 'x', 0.7, 5)).toEqual({
			keyframes: [
				{ timeSeconds: 0, x: 0.1, y: 0.2 },
				{ timeSeconds: 5, x: 0.7, y: 0.4 },
				{ timeSeconds: 10, x: 0.9, y: 0.6 }
			]
		});
	});
});
