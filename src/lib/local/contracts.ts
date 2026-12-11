// SPDX-License-Identifier: MIT
import type { FinishingProfile } from '../finishing';
import { createDefaultFinishingProfile, validateFinishingProfile } from '../finishing';

export type ReferenceKind = 'image' | 'video' | 'audio';
export type StudioProjectKind = 'bumper' | 'micro_drama';
export type StudioReferenceUse = 'character' | 'logo' | 'location' | 'style' | 'prop' | 'other';

export interface ReferenceRights {
	ownership: 'owned' | 'licensed' | 'pending';
	territory: 'worldwide' | 'restricted';
	expiresAt?: string;
	trademarkCleared: boolean;
	likenessCleared: boolean;
	voiceCleared: boolean;
	providerDisclosureAllowed: boolean;
}

export interface StudioReference {
	id: string;
	kind: ReferenceKind;
	use?: StudioReferenceUse;
	name: string;
	sourceLabel: string;
	assetId?: string;
	projectId?: string;
	mediaType?: 'image/png' | 'image/jpeg';
	sha256?: string;
	byteLength?: number;
	width?: number;
	height?: number;
	previewUrl?: string;
	rights: ReferenceRights;
}

export interface StudioClipLink {
	id: string;
	clipNumber: number;
	title: string;
}

export interface StudioDraft {
	id: string;
	revision: number;
	projectKind?: StudioProjectKind;
	episodeId?: string;
	episodeTitle?: string;
	clipNumber?: number;
	continuityNotes?: string;
	clipSequence?: StudioClipLink[];
	projectName: string;
	purpose: string;
	brief: string;
	prompt: string;
	settingStyle?: string;
	cameraDirection?: string;
	audioDirection?: string;
	negativeConstraints: string;
	timingBeats: string;
	advancedPromptEnabled?: boolean;
	advancedPromptOverride?: string;
	resolution: '1080p';
	aspectRatio: '16:9';
	durationSeconds: number;
	references: StudioReference[];
	finishing?: FinishingProfile;
	createdAt: string;
	updatedAt: string;
}

export type LocalEffectKind =
	'generation.submit' | 'candidate.approve' | 'candidate.reject' | 'ric.handoff';

export type LocalOutboxState =
	'pending' | 'in_flight' | 'submission_unknown' | 'acknowledged' | 'failed';

export interface LocalOutboxEntry {
	id: string;
	idempotencyKey: string;
	projectId: string;
	kind: LocalEffectKind;
	payload: unknown;
	state: LocalOutboxState;
	attempts: number;
	createdAt: string;
	updatedAt: string;
	effectStartedAt?: string;
	acknowledgedAt?: string;
	providerJobId?: string;
	failureReason?: string;
}

export interface OutboxEnqueueInput {
	idempotencyKey: string;
	projectId: string;
	kind: LocalEffectKind;
	payload: unknown;
}

export interface RecoverySummary {
	pending: number;
	submissionUnknown: number;
	acknowledged: number;
	failed: number;
}

export function referenceRightsAreComplete(reference: StudioReference): boolean {
	const rights = reference.rights;
	return (
		rights.ownership !== 'pending' &&
		rights.territory === 'worldwide' &&
		(!rights.expiresAt || Number.isFinite(Date.parse(rights.expiresAt))) &&
		rights.trademarkCleared &&
		rights.likenessCleared &&
		rights.voiceCleared &&
		rights.providerDisclosureAllowed
	);
}

export function draftIsReady(draft: StudioDraft): boolean {
	return (
		draft.brief.trim().length >= 20 &&
		draft.prompt.trim().length >= 20 &&
		draft.references.length > 0 &&
		draft.references.every(referenceRightsAreComplete) &&
		validateFinishingProfile(draft.finishing ?? createDefaultFinishingProfile()).length === 0
	);
}

export function createFixtureDraft(now = new Date('2026-08-31T12:00:00.000Z')): StudioDraft {
	const timestamp = now.toISOString();
	return {
		id: 'channel-bumper-001',
		revision: 0,
		projectKind: 'bumper',
		episodeId: '',
		episodeTitle: '',
		clipNumber: 1,
		continuityNotes: '',
		clipSequence: [{ id: 'channel-bumper-001', clipNumber: 1, title: 'Midnight signal' }],
		projectName: 'Channel ident · Midnight signal',
		purpose:
			'Open the nightly AI Music Video Channel block with an unmistakable eight-second ident.',
		brief:
			'A luminous broadcast ident that feels precise, musical, premium, and immediately recognizable at a glance.',
		prompt:
			'An electric violet signal blooms, gathers energy, and resolves into the approved AI Music Video Channel ident.',
		settingStyle:
			'Deep black broadcast space, electric violet light, premium graphic clarity, cinematic but restrained.',
		cameraDirection:
			'Begin wide, push slowly through the signal, then settle into a centered hero frame with a clean final hold.',
		audioDirection:
			'A precise electronic pulse drives each transition; finish with the approved signal hit and a controlled ring-out.',
		negativeConstraints:
			'No people, no faces, no logos other than approved channel artwork, no flashing faster than three hertz, no illegible typography.',
		timingBeats: '0–2s signal wake · 2–6s rhythmic build · 6–8s channel resolve and clean hold',
		advancedPromptEnabled: false,
		advancedPromptOverride: '',
		resolution: '1080p',
		aspectRatio: '16:9',
		durationSeconds: 8,
		references: [
			{
				id: 'ref-channel-mark',
				kind: 'image',
				use: 'logo',
				name: 'Channel mark · approved violet',
				sourceLabel: 'Brand library / revision 7',
				rights: {
					ownership: 'owned',
					territory: 'worldwide',
					trademarkCleared: true,
					likenessCleared: true,
					voiceCleared: true,
					providerDisclosureAllowed: true
				}
			},
			{
				id: 'ref-signal-hit',
				kind: 'audio',
				name: 'Signal hit · 120 BPM',
				sourceLabel: 'Channel sound library / stem 14',
				rights: {
					ownership: 'owned',
					territory: 'worldwide',
					trademarkCleared: true,
					likenessCleared: true,
					voiceCleared: true,
					providerDisclosureAllowed: true
				}
			}
		],
		finishing: createDefaultFinishingProfile(),
		createdAt: timestamp,
		updatedAt: timestamp
	};
}
