// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

export type StationKey = 'inbox' | 'branding' | 'compiler' | 'master' | 'signal' | 'settings';

interface QuickAction {
	label: string;
	text: string;
}

export const STATION_DISPLAY_NAME: Record<StationKey, string> = {
	inbox: 'Inbox & Sync',
	branding: 'Brand & Label',
	compiler: 'Show Compiler',
	master: 'Master & Deliver',
	signal: 'SIGNAL',
	settings: 'Settings'
};

export const STATION_CONFIG: Record<StationKey, { placeholder: string; actions: QuickAction[] }> = {
	inbox: {
		placeholder: 'Poll Showrunner, check downloads, or triage inbox…',
		actions: [
			{ label: 'Poll Showrunner', text: 'Poll Showrunner' },
			{ label: 'Check downloads', text: 'Check downloads' },
			{ label: 'Missing handles', text: 'Check missing handles' },
			{ label: 'Open Brand & Label', text: 'Open Brand & Label' }
		]
	},
	branding: {
		placeholder: 'Check outro, research handle, run QC, or re-brand…',
		actions: [
			{ label: 'Check outro', text: 'Check outro' },
			{ label: 'Run QC', text: 'Run QC' },
			{ label: 'Find handle', text: 'Research creator handle for this clip' },
			{ label: 'Re-brand clip', text: 'Re-brand this clip' }
		]
	},
	compiler: {
		placeholder: 'Draft a V4 show, analyze flow, or control playback…',
		actions: [
			{ label: 'Draft V4 from concept', text: 'Draft a V4 show from concept' },
			{ label: 'Analyze show flow', text: 'Analyze show flow and pacing' },
			{ label: 'Suggest transitions', text: 'Suggest transitions for this show' },
			{ label: 'What do you see?', text: 'What do you see?' }
		]
	},
	master: {
		placeholder: 'Check broadcast readiness, HLS status, or jump stations…',
		actions: [
			{ label: 'Broadcast status', text: 'Check broadcast readiness and HLS status' },
			{ label: 'Night overview', text: 'Show night overview' },
			{ label: 'Open Compiler', text: 'Open Show Compiler' },
			{ label: 'Open SIGNAL', text: 'Open SIGNAL' }
		]
	},
	signal: {
		placeholder: 'Research cast, inspect ontology, sync handles, or open Flipper…',
		actions: [
			{ label: 'SIGNAL overview', text: 'Inspect SIGNAL overview' },
			{ label: 'Entity ontology', text: 'Inspect SIGNAL entity ontology' },
			{ label: 'Sync handles → Brand', text: 'Sync verified SIGNAL handles to Brand Review' },
			{ label: 'Open Flipper', text: 'Open SIGNAL Flipper' }
		]
	},
	settings: {
		placeholder: 'Inspect system health, MCP status, or switch stations…',
		actions: [
			{ label: 'System health', text: 'Inspect system health and MCP status' },
			{ label: 'Poll Showrunner', text: 'Poll Showrunner' },
			{ label: 'Missing handles', text: 'Check missing handles' },
			{ label: 'Open Compiler', text: 'Open Show Compiler' }
		]
	}
};

const quickCommands = new Set(
	Object.values(STATION_CONFIG).flatMap((station) =>
		station.actions.map((action) => action.text.toLowerCase())
	)
);

export function isQuickCommand(message: string): boolean {
	return quickCommands.has(message.trim().toLowerCase());
}
