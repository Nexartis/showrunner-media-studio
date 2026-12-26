// SPDX-License-Identifier: MIT
/**
 * The station registry — the single source of truth for order, labels,
 * hotkeys and the Alt+N mapping. The nav, the keyboard handler, the
 * deep-link validator and other operator surfaces (HomeDashboard) read it.
 */
export type ShowrunnerStation =
	| 'inbox'
	| 'branding'
	| 'compiler'
	| 'master'
	| 'signal'
	| 'settings'
	| 'dj-mix'
	// Legacy aliases preserved for bookmarks, deep links, and protocol handlers
	| 'home'
	| 'command'
	| 'library'
	| 'compilation'
	| 'curation'
	| 'studio'
	| 'intake'
	| 'downloads'
	| 'review'
	| 'splitsheets'
	| 'final-review';

export interface ShowrunnerStationDef {
	id: ShowrunnerStation;
	label: string;
	title: string;
	hotkey: string;
}

/** Primary 5-station Showrunner Media Studio navigation + Settings (contiguous Alt+1..6). */
export const STATIONS: ShowrunnerStationDef[] = [
	{
		id: 'inbox',
		label: 'Inbox & Sync',
		title: 'Preview submissions, track downloads and import local media',
		hotkey: 'Alt+1'
	},
	{
		id: 'branding',
		label: 'Brand & Label',
		title: 'Check creator credits and review branding',
		hotkey: 'Alt+2'
	},
	{
		id: 'compiler',
		label: 'Show Compiler',
		title: 'Review clips, add bumpers and build the running order',
		hotkey: 'Alt+3'
	},
	{
		id: 'master',
		label: 'Master & Deliver',
		title: 'Check the master, sign off and prepare delivery',
		hotkey: 'Alt+4'
	},
	{
		id: 'signal',
		label: 'Research & SIGNAL',
		title: 'Research creators and edit the SIGNAL magazine',
		hotkey: 'Alt+5'
	},
	{
		id: 'settings',
		label: 'Settings',
		title: 'Manage hourly checks, storage, connections and desktop preferences',
		hotkey: 'Alt+6'
	}
];

const VALID_STATION_IDS = new Set<string>([
	'inbox',
	'branding',
	'compiler',
	'master',
	'signal',
	'settings',
	'dj-mix',
	'home',
	'command',
	'library',
	'compilation',
	'curation',
	'studio',
	'intake',
	'downloads',
	'review',
	'splitsheets',
	'final-review'
]);

/** KeyboardEvent.code → station. Option+digit yields ¡™£… on macOS, so the
 * physical code is the only reliable selector. Numpad codes are accepted. */
export const STATION_BY_CODE = new Map<string, ShowrunnerStation>(
	STATIONS.flatMap((station) => {
		if (!station.hotkey) return [];
		const digit = station.hotkey.replace(/^Alt\+/, '');
		return [
			[`Digit${digit}`, station.id] as [string, ShowrunnerStation],
			[`Numpad${digit}`, station.id] as [string, ShowrunnerStation]
		];
	})
);

export function isShowrunnerStation(value: string): value is ShowrunnerStation {
	return VALID_STATION_IDS.has(value);
}

export const SHOWRUNNER_TAB_IDS = [
	'submissions',
	'downloads',
	'ingest',
	'team',
	'splitsheets'
] as const;

export type ShowrunnerTabId = (typeof SHOWRUNNER_TAB_IDS)[number];

export function isShowrunnerTab(value: string): value is ShowrunnerTabId {
	return (SHOWRUNNER_TAB_IDS as readonly string[]).includes(value);
}
