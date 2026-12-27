// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// DRY Workspace Layout, Density, Typography Scale & Panel Visibility Store.
// Shared across the Studio shell and station workspaces (starting with Show
// Compiler) so operator preferences stay unified, reactive, and persisted.

export type UiDensityPreset = 'minimal' | 'compact' | 'studio' | 'expanded';
export type UiFontScale = 0.92 | 1 | 1.08 | 1.16;
export type CompilerMonitorMode = 'mini' | 'standard' | 'theater';
export type CompilerOrderView = 'list' | 'strip';

export interface CompilerLayoutPrefs {
	monitorMode: CompilerMonitorMode;
	monitorHeight: number;
	orderView: CompilerOrderView;
	timelineZoom: number;
	scrubberOpen: boolean;
	nightOpen: boolean;
	conceptExpanded: boolean;
	insightsVisible: boolean;
	catalogOpen: boolean;
	catalogWidth: number;
	showAllBoundaries: boolean;
	showCueRationales: boolean;
}

export interface StudioWorkspacePrefsSnapshot {
	preset: UiDensityPreset;
	uiScale: UiFontScale;
	focusMode: boolean;
	previousPresetBeforeFocus: UiDensityPreset;
	sidebarExpanded: boolean;
	compiler: CompilerLayoutPrefs;
}

const STORAGE_KEY = 'aimvs.studio.layout.v3';
const PREV_STORAGE_KEY = 'aimvs.studio.layout.v2';

export const DEFAULT_STUDIO_MONITOR_HEIGHT = 430;
export const DEFAULT_THEATER_MONITOR_HEIGHT = 540;
export const DEFAULT_COMPACT_MONITOR_HEIGHT = 320;
export const DEFAULT_CATALOG_WIDTH = 360;
export const MIN_MONITOR_HEIGHT = 180;
export const MAX_MONITOR_HEIGHT = 680;
export const MIN_TIMELINE_ZOOM = 0.5;
export const MAX_TIMELINE_ZOOM = 2.5;
export const DEFAULT_TIMELINE_ZOOM = 1;

export const UI_FONT_SCALES: readonly { value: UiFontScale; label: string }[] = [
	{ value: 0.92, label: '92%' },
	{ value: 1, label: '100%' },
	{ value: 1.08, label: '108%' },
	{ value: 1.16, label: '116%' }
];

export const UI_DENSITY_PRESETS: readonly {
	id: UiDensityPreset;
	label: string;
	shortLabel: string;
	hint: string;
}[] = [
	{
		id: 'minimal',
		label: 'Focus',
		shortLabel: 'Focus',
		hint: 'Distraction-free running order · mini transport · library hidden'
	},
	{
		id: 'compact',
		label: 'Compact',
		shortLabel: 'Compact',
		hint: 'High-density editing · slim monitor · compact rows'
	},
	{
		id: 'studio',
		label: 'Studio',
		shortLabel: 'Studio',
		hint: 'Balanced default · standard monitor · timeline & library open'
	},
	{
		id: 'expanded',
		label: 'Expanded',
		shortLabel: 'Expanded',
		hint: 'Review & pitch · theater monitor · rationales & boundaries shown'
	}
];

export function presetCompilerDefaults(preset: UiDensityPreset): CompilerLayoutPrefs {
	switch (preset) {
		case 'minimal':
			return {
				monitorMode: 'mini',
				monitorHeight: DEFAULT_COMPACT_MONITOR_HEIGHT,
				orderView: 'list',
				timelineZoom: DEFAULT_TIMELINE_ZOOM,
				scrubberOpen: false,
				nightOpen: false,
				conceptExpanded: false,
				insightsVisible: false,
				catalogOpen: false,
				catalogWidth: 320,
				showAllBoundaries: false,
				showCueRationales: false
			};
		case 'compact':
			return {
				monitorMode: 'standard',
				monitorHeight: DEFAULT_COMPACT_MONITOR_HEIGHT,
				orderView: 'strip',
				timelineZoom: DEFAULT_TIMELINE_ZOOM,
				scrubberOpen: false,
				nightOpen: false,
				conceptExpanded: false,
				insightsVisible: false,
				catalogOpen: true,
				catalogWidth: 320,
				showAllBoundaries: false,
				showCueRationales: false
			};
		case 'expanded':
			return {
				monitorMode: 'theater',
				monitorHeight: DEFAULT_THEATER_MONITOR_HEIGHT,
				orderView: 'strip',
				timelineZoom: 1.2,
				scrubberOpen: true,
				nightOpen: true,
				conceptExpanded: true,
				insightsVisible: true,
				catalogOpen: true,
				catalogWidth: 380,
				showAllBoundaries: true,
				showCueRationales: true
			};
		case 'studio':
		default:
			return {
				monitorMode: 'standard',
				monitorHeight: DEFAULT_STUDIO_MONITOR_HEIGHT,
				orderView: 'strip',
				timelineZoom: DEFAULT_TIMELINE_ZOOM,
				scrubberOpen: false,
				nightOpen: false,
				conceptExpanded: false,
				insightsVisible: false,
				catalogOpen: true,
				catalogWidth: DEFAULT_CATALOG_WIDTH,
				showAllBoundaries: false,
				showCueRationales: false
			};
	}
}

function clamp(val: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, Math.round(val)));
}

function clampZoom(val: number): number {
	return Math.round(Math.min(MAX_TIMELINE_ZOOM, Math.max(MIN_TIMELINE_ZOOM, val)) * 20) / 20;
}

function isValidOrderView(v: unknown): v is CompilerOrderView {
	return v === 'list' || v === 'strip';
}

function isValidPreset(v: unknown): v is UiDensityPreset {
	return v === 'minimal' || v === 'compact' || v === 'studio' || v === 'expanded';
}

function isValidScale(v: unknown): v is UiFontScale {
	return v === 0.92 || v === 1 || v === 1.08 || v === 1.16;
}

function isValidMonitorMode(v: unknown): v is CompilerMonitorMode {
	return v === 'mini' || v === 'standard' || v === 'theater';
}

function defaultSnapshot(): StudioWorkspacePrefsSnapshot {
	return {
		preset: 'studio',
		uiScale: 1,
		focusMode: false,
		previousPresetBeforeFocus: 'studio',
		sidebarExpanded: typeof window !== 'undefined' && window.innerWidth >= 1280,
		compiler: presetCompilerDefaults('studio')
	};
}

function readPersistedSnapshot(): StudioWorkspacePrefsSnapshot {
	const fallback = defaultSnapshot();
	if (typeof window === 'undefined') return fallback;
	try {
		const rawV3 = window.localStorage.getItem(STORAGE_KEY);
		const migratingFromV2 = !rawV3;
		const raw = rawV3 ?? window.localStorage.getItem(PREV_STORAGE_KEY);
		if (!raw) return fallback;
		const parsed = JSON.parse(raw) as Partial<StudioWorkspacePrefsSnapshot>;
		const preset: UiDensityPreset = isValidPreset(parsed.preset) ? parsed.preset : fallback.preset;
		const baseComp = presetCompilerDefaults(preset);
		const inc = (parsed.compiler ?? {}) as Partial<CompilerLayoutPrefs>;
		// On v2 -> v3 upgrade, adopt the larger video-first default monitorHeight
		// while preserving operator preferences (scale, sidebar, pane toggles).
		const resolvedMonitorHeight =
			!migratingFromV2 &&
			typeof inc.monitorHeight === 'number' &&
			Number.isFinite(inc.monitorHeight)
				? clamp(inc.monitorHeight, MIN_MONITOR_HEIGHT, MAX_MONITOR_HEIGHT)
				: baseComp.monitorHeight;
		const migrated: StudioWorkspacePrefsSnapshot = {
			preset,
			uiScale: isValidScale(parsed.uiScale) ? parsed.uiScale : fallback.uiScale,
			focusMode: typeof parsed.focusMode === 'boolean' ? parsed.focusMode : preset === 'minimal',
			previousPresetBeforeFocus: isValidPreset(parsed.previousPresetBeforeFocus)
				? parsed.previousPresetBeforeFocus
				: 'studio',
			sidebarExpanded:
				typeof parsed.sidebarExpanded === 'boolean'
					? parsed.sidebarExpanded
					: fallback.sidebarExpanded,
			compiler: {
				monitorMode: isValidMonitorMode(inc.monitorMode) ? inc.monitorMode : baseComp.monitorMode,
				monitorHeight: resolvedMonitorHeight,
				orderView: isValidOrderView(inc.orderView) ? inc.orderView : baseComp.orderView,
				timelineZoom:
					typeof inc.timelineZoom === 'number' && Number.isFinite(inc.timelineZoom)
						? clampZoom(inc.timelineZoom)
						: baseComp.timelineZoom,
				scrubberOpen:
					typeof inc.scrubberOpen === 'boolean' ? inc.scrubberOpen : baseComp.scrubberOpen,
				nightOpen: typeof inc.nightOpen === 'boolean' ? inc.nightOpen : baseComp.nightOpen,
				conceptExpanded:
					typeof inc.conceptExpanded === 'boolean' ? inc.conceptExpanded : baseComp.conceptExpanded,
				insightsVisible:
					typeof inc.insightsVisible === 'boolean' ? inc.insightsVisible : baseComp.insightsVisible,
				catalogOpen: typeof inc.catalogOpen === 'boolean' ? inc.catalogOpen : baseComp.catalogOpen,
				catalogWidth:
					typeof inc.catalogWidth === 'number' && Number.isFinite(inc.catalogWidth)
						? clamp(inc.catalogWidth, 260, 540)
						: baseComp.catalogWidth,
				showAllBoundaries:
					typeof inc.showAllBoundaries === 'boolean'
						? inc.showAllBoundaries
						: baseComp.showAllBoundaries,
				showCueRationales:
					typeof inc.showCueRationales === 'boolean'
						? inc.showCueRationales
						: baseComp.showCueRationales
			}
		};
		if (migratingFromV2) {
			window.localStorage.setItem(STORAGE_KEY, JSON.stringify(migrated));
			window.localStorage.removeItem(PREV_STORAGE_KEY);
		}
		return migrated;
	} catch {
		return fallback;
	}
}

class StudioWorkspacePreferences {
	preset = $state<UiDensityPreset>('studio');
	uiScale = $state<UiFontScale>(1);
	focusMode = $state(false);
	previousPresetBeforeFocus = $state<UiDensityPreset>('studio');
	sidebarExpanded = $state(false);
	compiler = $state<CompilerLayoutPrefs>(presetCompilerDefaults('studio'));

	private hydrated = false;

	hydrate(): void {
		if (this.hydrated || typeof window === 'undefined') return;
		this.hydrated = true;
		const loaded = readPersistedSnapshot();
		this.preset = loaded.preset;
		this.uiScale = loaded.uiScale;
		this.focusMode = loaded.focusMode;
		this.previousPresetBeforeFocus = loaded.previousPresetBeforeFocus;
		this.sidebarExpanded = loaded.sidebarExpanded;
		this.compiler = loaded.compiler;
	}

	private persist(): void {
		if (typeof window === 'undefined') return;
		try {
			const snapshot: StudioWorkspacePrefsSnapshot = {
				preset: this.preset,
				uiScale: this.uiScale,
				focusMode: this.focusMode,
				previousPresetBeforeFocus: this.previousPresetBeforeFocus,
				sidebarExpanded: this.sidebarExpanded,
				compiler: { ...this.compiler }
			};
			window.localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
		} catch {
			// Ignore quota / private browsing storage refusals
		}
	}

	applyPreset(next: UiDensityPreset): void {
		if (next === 'minimal' && this.preset !== 'minimal') {
			this.previousPresetBeforeFocus = this.preset;
		}
		this.preset = next;
		this.focusMode = next === 'minimal';
		if (next === 'minimal') {
			this.sidebarExpanded = false;
		}
		this.compiler = presetCompilerDefaults(next);
		this.persist();
	}

	toggleSidebar(): void {
		this.sidebarExpanded = !this.sidebarExpanded;
		this.persist();
	}

	setSidebarExpanded(expanded: boolean): void {
		this.sidebarExpanded = expanded;
		this.persist();
	}

	toggleFocusMode(): void {
		if (this.focusMode || this.preset === 'minimal') {
			const restore =
				this.previousPresetBeforeFocus === 'minimal' ? 'compact' : this.previousPresetBeforeFocus;
			this.applyPreset(restore);
		} else {
			this.previousPresetBeforeFocus = this.preset;
			this.applyPreset('minimal');
		}
	}

	setScale(next: UiFontScale): void {
		this.uiScale = next;
		this.persist();
	}

	stepScale(delta: -1 | 1): void {
		const idx = UI_FONT_SCALES.findIndex((s) => s.value === this.uiScale);
		const safeIdx = idx === -1 ? 1 : idx;
		const nextIdx = Math.min(UI_FONT_SCALES.length - 1, Math.max(0, safeIdx + delta));
		this.setScale(UI_FONT_SCALES[nextIdx].value);
	}

	patchCompiler(patch: Partial<CompilerLayoutPrefs>): void {
		const next: CompilerLayoutPrefs = {
			...this.compiler,
			...patch
		};
		next.monitorHeight = clamp(next.monitorHeight, MIN_MONITOR_HEIGHT, MAX_MONITOR_HEIGHT);
		next.catalogWidth = clamp(next.catalogWidth, 260, 540);
		next.timelineZoom = clampZoom(next.timelineZoom);
		this.compiler = next;
		this.persist();
	}

	cycleMonitorMode(): void {
		const order: CompilerMonitorMode[] = ['mini', 'standard', 'theater'];
		const next = order[(order.indexOf(this.compiler.monitorMode) + 1) % order.length];
		this.patchCompiler({
			monitorMode: next,
			...(next === 'theater' && this.compiler.monitorHeight < DEFAULT_THEATER_MONITOR_HEIGHT
				? { monitorHeight: DEFAULT_THEATER_MONITOR_HEIGHT }
				: {}),
			...(next === 'standard' ? { monitorHeight: DEFAULT_STUDIO_MONITOR_HEIGHT } : {})
		});
	}

	reset(): void {
		const fresh = defaultSnapshot();
		this.preset = fresh.preset;
		this.uiScale = fresh.uiScale;
		this.focusMode = fresh.focusMode;
		this.previousPresetBeforeFocus = fresh.previousPresetBeforeFocus;
		this.sidebarExpanded = fresh.sidebarExpanded;
		this.compiler = fresh.compiler;
		this.persist();
	}
}

export const studioLayout = new StudioWorkspacePreferences();
