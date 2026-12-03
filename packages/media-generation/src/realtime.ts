// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Absorbed from ClipSmith P6: real-time previs lane descriptors (interactive world
// models and near-realtime offline passes; never treated as final quality).

export type RealtimeKind = 'interactive-world' | 'near-realtime-offline';

export interface RealtimeLane {
	id: string;
	label: string;
	kind: RealtimeKind;
	note: string;
	envHint: string;
	configured: boolean;
}

export function realtimeLanes(env: Record<string, string | undefined> = process.env): RealtimeLane[] {
	return [
		{
			id: 'decart-lucy',
			label: 'Decart Lucy',
			kind: 'interactive-world',
			note: 'Interactive world model for steerable live previs.',
			envHint: 'DECART_API_KEY',
			configured: Boolean(env.DECART_API_KEY)
		},
		{
			id: 'runway-gwm-worlds-2',
			label: 'Runway GWM Worlds 2',
			kind: 'interactive-world',
			note: 'Interactive world generation for exploratory previs passes.',
			envHint: 'RUNWAY_API_KEY',
			configured: Boolean(env.RUNWAY_API_KEY)
		},
		{
			id: 'krea-realtime',
			label: 'Krea Realtime',
			kind: 'interactive-world',
			note: 'Low-latency interactive preview for shot blocking.',
			envHint: 'KREA_API_KEY',
			configured: Boolean(env.KREA_API_KEY)
		},
		{
			id: 'ltx-2-5-fast',
			label: 'LTX 2.5 Fast',
			kind: 'near-realtime-offline',
			note: 'Fast offline render for near-realtime previs, not final quality.',
			envHint: 'FAL_KEY',
			configured: Boolean(env.FAL_KEY)
		}
	];
}

export function configuredRealtime(env: Record<string, string | undefined> = process.env): RealtimeLane[] {
	return realtimeLanes(env).filter((lane) => lane.configured);
}

export function previsHint(): string {
	return 'Previs is a real-time preview that you then promote to an offline final render; never treat previs as final quality.';
}
