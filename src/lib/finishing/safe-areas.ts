// SPDX-License-Identifier: MIT
import type { FinishingProfile } from './contracts.ts';

export interface SafeAreaGuide {
	id: FinishingProfile['safeArea'];
	label: string;
	box: { x: number; y: number; width: number; height: number };
	note: string;
}

export const SAFE_AREA_GUIDES: readonly SafeAreaGuide[] = [
	{
		id: 'broadcast',
		label: 'Broadcast title safe',
		box: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
		note: 'Keep essential marks and type inside the inner ten percent.'
	},
	{
		id: 'tiktok',
		label: 'TikTok vertical',
		box: { x: 130 / 1080, y: 200 / 1920, width: 700 / 1080, height: 1240 / 1920 },
		note: 'Accounts for the right action rail and bottom engagement controls.'
	},
	{
		id: 'reels',
		label: 'Instagram Reels',
		box: { x: 96 / 1080, y: 250 / 1920, width: 800 / 1080, height: 1160 / 1920 },
		note: 'Accounts for the lower caption and action controls.'
	},
	{
		id: 'shorts',
		label: 'YouTube Shorts',
		box: { x: 60 / 1080, y: 380 / 1920, width: 825 / 1080, height: 1160 / 1920 },
		note: 'Uses the left-shifted clear area between player controls.'
	},
	{
		id: 'none',
		label: 'No guide',
		box: { x: 0, y: 0, width: 1, height: 1 },
		note: 'No platform guide is shown.'
	}
] as const;

export function safeAreaGuide(id: FinishingProfile['safeArea']): SafeAreaGuide {
	return SAFE_AREA_GUIDES.find((guide) => guide.id === id) ?? SAFE_AREA_GUIDES[0];
}

export function safeAreaStyle(guide: SafeAreaGuide): string {
	return `left:${guide.box.x * 100}%;top:${guide.box.y * 100}%;width:${guide.box.width * 100}%;height:${guide.box.height * 100}%`;
}
