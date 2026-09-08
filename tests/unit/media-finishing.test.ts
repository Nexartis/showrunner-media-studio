import { describe, expect, it } from 'vitest';
import {
	canonicalFinishingSnapshot,
	createDefaultFinishingProfile,
	validateFinishingProfile
} from '$lib/finishing';

describe('media finishing contract', () => {
	it('creates a valid deterministic broadcast profile', () => {
		const profile = createDefaultFinishingProfile();
		expect(validateFinishingProfile(profile)).toEqual([]);
		expect(canonicalFinishingSnapshot(profile)).toContain('aimvs-media-finishing/v1');
	});

	it('rejects unsafe geometry and invalid timing', () => {
		const profile = createDefaultFinishingProfile();
		profile.overlays.push({
			kind: 'logo',
			id: 'mark',
			assetId: 'asset-mark',
			anchor: 'top-right',
			margin: 1.2,
			opacity: 1,
			width: 0.15,
			timing: { startSeconds: 8, endSeconds: 2, fadeInSeconds: 0, fadeOutSeconds: 0 }
		});
		expect(validateFinishingProfile(profile)).toEqual([
			'overlay 0: margin must be within 0..1',
			'overlay 0: end time precedes start time'
		]);
	});

	it('canonicalizes equivalent profiles for approval and receipt hashing', () => {
		const profile = createDefaultFinishingProfile();
		const reordered = {
			name: profile.name,
			id: profile.id,
			schema: profile.schema,
			video: profile.video,
			overlays: profile.overlays,
			safeArea: profile.safeArea
		};
		expect(canonicalFinishingSnapshot(profile)).toBe(canonicalFinishingSnapshot(reordered));
	});
});
