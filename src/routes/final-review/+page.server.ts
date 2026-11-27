// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary

/**
 * Final Review page data.
 *
 * The review is a read model over the two artifacts the renderer already
 * writes — `compilation-summary.json` (show review) and `manifest-v2.json`
 * (segment truth, leftover, skipped) — plus a bounded stat of the rendered
 * files. It never recomputes the plan and never writes the build artifacts.
 *
 * Delivery is intentionally a thin client of the existing lanes:
 *   POST /api/local/dj-mix/deliver  -> Showrunner upload + playlist handoff
 *   POST /api/local/dj-mix/submit   -> Showrunner /api/showrunner-delivery/submit
 * This page only reports which credentials are present. It never holds, logs,
 * or forwards a token value.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import * as env from '$app/env/private';

import type { PageServerLoad } from './$types';
import {
	_readFinalRenderStatus,
	_resolveFinalRenderPaths,
	type FinalRenderStatus
} from '../api/local/final-render/+server';

export type { FinalRenderStatus } from '../api/local/final-render/+server';

export interface FinalReviewSummaryClip {
	name?: string;
	creator?: string | null;
	uploadedAt?: string | null;
	premiere?: boolean;
	durationSeconds?: number;
}

export interface FinalReviewSummaryComp {
	index?: number;
	title?: string;
	clipCount?: number;
	bumperCount?: number;
	premieres?: number;
	generatedSeconds?: number;
	exact?: boolean;
	noTrim?: boolean;
	clips?: FinalReviewSummaryClip[];
}

export interface FinalReviewSummary {
	schema?: string;
	targetSeconds?: number;
	cleanClips?: number;
	flagged?: number;
	premieres?: number;
	endBumper?: string | null;
	premiereBumper?: string | null;
	comps?: FinalReviewSummaryComp[];
	flaggedVideos?: Array<{ name?: string; issues?: string[] }>;
}

export interface DjSetsManifestSegment {
	kind?: string;
	id?: string;
	startFrame?: number;
	frameCount?: number;
	durationSeconds?: number;
}

export interface DjSetsManifestComp extends FinalReviewSummaryComp {
	totalFrames?: number;
	endBumper?: string | null;
	premiereBumper?: string | null;
	segments?: DjSetsManifestSegment[];
}

export interface DjSetsManifest {
	schema?: string;
	targetSeconds?: number;
	skipped?: Array<{ path?: string; durationSeconds?: number }>;
	leftover?: Array<{ path?: string; durationSeconds?: number }>;
	flagged?: Array<{
		path?: string;
		name?: string;
		issues?: string[];
		matched?: boolean;
		uploadedAt?: string | null;
		premiere?: boolean;
	}>;
	comps?: DjSetsManifestComp[];
}

export interface FinalReviewArtifact {
	exists: boolean;
	bytes: number;
	modifiedAt: string | null;
	path: string;
}

export interface FinalReviewClip {
	name: string;
	creator: string;
	uploadedAt: string | null;
	uploadedAtLabel: string;
	premiere: boolean;
	durationSeconds: number | null;
}

export interface FinalReviewShow {
	id: string;
	index: number;
	title: string;
	clipCount: number;
	bumperCount: number;
	premieres: number;
	introSeconds: number | null;
	exact: boolean;
	noTrim: boolean;
	totalFrames: number | null;
	endBumper: string | null;
	premiereBumper: string | null;
	bumpers: string[];
	clips: FinalReviewClip[];
	artifacts: { render: FinalReviewArtifact; master: FinalReviewArtifact };
	preferredArtifactPath: string;
}

export interface FinalReviewFlagged {
	name: string;
	issues: string[];
	uploadedAt: string | null;
	uploadedAtLabel: string;
	premiere: boolean;
	matched: boolean;
	excluded: boolean;
	excludedReason: string | null;
}

export interface FinalReviewLeftover {
	name: string;
	durationSeconds: number | null;
}

export interface DeliveryEnvRow {
	name: string;
	purpose: string;
	present: boolean;
}

export interface DeliveryContext {
	projectId: string;
	revision: string;
	expectedSha256: string;
	playlistId: string;
	channelId: string;
	comps: Record<string, Partial<DeliveryContextValues>>;
	source: string | null;
}

export interface DeliveryContextValues {
	projectId: string;
	revision: string;
	expectedSha256: string;
	playlistId: string;
	channelId: string;
}

export interface FinalReviewPageData {
	available: boolean;
	reason: string | null;
	generatedAt: string | null;
	summaryPath: string;
	outDir: string;
	statusPath: string;
	logPath: string;
	targetSeconds: number;
	cleanClips: number;
	flaggedCount: number;
	premieres: number;
	endBumper: string | null;
	premiereBumper: string | null;
	shows: FinalReviewShow[];
	flagged: FinalReviewFlagged[];
	leftover: FinalReviewLeftover[];
	skipped: FinalReviewLeftover[];
	render: FinalRenderStatus;
	delivery: {
		deliverRoute: string;
		submitRoute: string;
		showrunnerUploadsRoute: string;
		showrunnerSubmitRoute: string;
		showrunnerAddToChannelRoute: string;
		channelHref: string;
		env: DeliveryEnvRow[];
		context: DeliveryContext;
	};
}

const DELIVERY_ENV: ReadonlyArray<{ name: string; purpose: string }> = [
	{ name: 'SHOWRUNNER_BASE_URL', purpose: 'Showrunner API origin for delivery + submit' },
	{ name: 'SHOWRUNNER_SERVICE_TOKEN', purpose: 'Machine delivery auth (upload + submit)' },
	{ name: 'REGISTRY_SYSTEM_TOKEN', purpose: 'Unattended Registry broadcast create' },
	{ name: 'CUBE_CHANNEL_ID', purpose: 'Default broadcaster channel (or pass channelId)' }
];

const EMPTY_CONTEXT: DeliveryContext = {
	projectId: '',
	revision: '',
	expectedSha256: '',
	playlistId: '',
	channelId: '',
	comps: {},
	source: null
};

function runtimeEnv(platform: App.Platform | undefined): Record<string, string | undefined> {
	const nodeEnv = typeof process !== 'undefined' ? process.env : {};
	return {
		...(env as unknown as Record<string, string | undefined>),
		...nodeEnv,
		...(platform?.env as unknown as Record<string, string | undefined>)
	};
}

function baseNameOf(value: string | null | undefined): string {
	if (!value) return '';
	return value.split(/[\\/]/u).filter(Boolean).at(-1) ?? value;
}

/** Deterministic UTC label so SSR and hydration cannot disagree. */
export function _formatUploadedAt(value: string | null | undefined): string {
	if (!value) return 'unknown';
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return 'unknown';
	return `${new Intl.DateTimeFormat('en-US', {
		month: 'short',
		day: 'numeric',
		year: 'numeric',
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: 'h23',
		timeZone: 'UTC'
	}).format(date)} UTC`;
}

function artifactAt(path: string): FinalReviewArtifact {
	try {
		const info = statSync(path);
		if (!info.isFile()) throw new Error('not_a_file');
		return {
			exists: info.size > 0,
			bytes: info.size,
			modifiedAt: info.mtime.toISOString(),
			path
		};
	} catch {
		return { exists: false, bytes: 0, modifiedAt: null, path };
	}
}

function artifactPaths(outDir: string, id: string) {
	return {
		render: join(outDir, id, `dj-sets-${id}-v2.mp4`),
		master: join(outDir, id, `dj-sets-${id}-mastered.mp4`)
	};
}

function uniqueBumpers(comp: DjSetsManifestComp | undefined): string[] {
	if (!comp?.segments) return [];
	const seen = new Set<string>();
	const names: string[] = [];
	for (const segment of comp.segments) {
		if (segment.kind !== 'bumper') continue;
		const name = baseNameOf(segment.id);
		if (!name || seen.has(name)) continue;
		seen.add(name);
		names.push(name);
	}
	return names;
}

function mapClips(comp: FinalReviewSummaryComp | undefined): FinalReviewClip[] {
	return (comp?.clips ?? []).map((clip) => {
		const uploadedAt = clip.uploadedAt ?? null;
		return {
			name: clip.name ?? 'unknown',
			creator: clip.creator ?? 'unknown',
			uploadedAt,
			uploadedAtLabel: _formatUploadedAt(uploadedAt),
			premiere: clip.premiere === true,
			durationSeconds: Number.isFinite(clip.durationSeconds)
				? Number(clip.durationSeconds)
				: null
		};
	});
}

/** Pure merge: summary is the review truth, manifest is the segment truth. */
export function _mergeFinalReviewShows(
	summary: FinalReviewSummary,
	manifest: DjSetsManifest | null,
	outDir: string
): FinalReviewShow[] {
	const manifestByIndex = new Map<number, DjSetsManifestComp>();
	for (const comp of manifest?.comps ?? []) {
		if (Number.isSafeInteger(comp.index)) manifestByIndex.set(Number(comp.index), comp);
	}
	const indices = new Set<number>();
	for (const comp of summary.comps ?? []) {
		if (Number.isSafeInteger(comp.index)) indices.add(Number(comp.index));
	}
	for (const index of manifestByIndex.keys()) indices.add(index);

	return [...indices]
		.sort((left, right) => left - right)
		.map((index) => {
			const summaryComp = (summary.comps ?? []).find(
				(comp) => Number(comp.index) === index
			) as FinalReviewSummaryComp | undefined;
			const manifestComp = manifestByIndex.get(index);
			const id = `comp-${String(index).padStart(2, '0')}`;
			const paths = artifactPaths(outDir, id);
			const render = artifactAt(paths.render);
			const master = artifactAt(paths.master);
			return {
				id,
				index,
				title: summaryComp?.title ?? manifestComp?.title ?? id,
				clipCount: summaryComp?.clipCount ?? manifestComp?.clipCount ?? 0,
				bumperCount: summaryComp?.bumperCount ?? manifestComp?.bumperCount ?? 0,
				premieres: summaryComp?.premieres ?? manifestComp?.premieres ?? 0,
				introSeconds:
					typeof (summaryComp?.generatedSeconds ?? manifestComp?.generatedSeconds) === 'number'
						? Number(summaryComp?.generatedSeconds ?? manifestComp?.generatedSeconds)
						: null,
				exact: summaryComp?.exact ?? manifestComp?.exact ?? false,
				noTrim: summaryComp?.noTrim ?? manifestComp?.noTrim ?? false,
				totalFrames:
					typeof manifestComp?.totalFrames === 'number' ? manifestComp.totalFrames : null,
				endBumper: manifestComp?.endBumper ?? summary.endBumper ?? null,
				premiereBumper: manifestComp?.premiereBumper ?? summary.premiereBumper ?? null,
				bumpers: uniqueBumpers(manifestComp),
				clips: mapClips(summaryComp ?? manifestComp),
				artifacts: { render, master },
				preferredArtifactPath: master.exists ? paths.master : paths.render
			};
		});
}

export function _buildFlaggedRows(
	summary: FinalReviewSummary,
	manifest: DjSetsManifest | null
): FinalReviewFlagged[] {
	const byName = new Map<string, NonNullable<DjSetsManifest['flagged']>[number]>();
	for (const row of manifest?.flagged ?? []) {
		const name = row.name ?? baseNameOf(row.path);
		if (name) byName.set(name, row);
	}
	const names = new Set<string>();
	for (const row of summary.flaggedVideos ?? []) names.add(row.name ?? 'unknown');
	for (const name of byName.keys()) names.add(name);
	const skippedNames = new Set(
		(manifest?.skipped ?? []).map((row) => baseNameOf(row.path)).filter(Boolean)
	);
	const rows: FinalReviewFlagged[] = [];
	for (const name of names) {
		const summaryRow = (summary.flaggedVideos ?? []).find((row) => (row.name ?? 'unknown') === name);
		const detail = byName.get(name);
		const issues = summaryRow?.issues ?? detail?.issues ?? [];
		const uploadedAt = detail?.uploadedAt ?? null;
		const excluded = issues.length > 0 || skippedNames.has(name);
		rows.push({
			name,
			issues,
			uploadedAt,
			uploadedAtLabel: _formatUploadedAt(uploadedAt),
			premiere: detail?.premiere === true,
			matched: detail?.matched === true,
			excluded,
			excludedReason: issues[0] ?? (skippedNames.has(name) ? 'excluded' : null)
		});
	}
	return rows.sort((left, right) => left.name.localeCompare(right.name));
}

export function _buildLeftoverRows(
	rows: Array<{ path?: string; durationSeconds?: number }> | undefined
): FinalReviewLeftover[] {
	return (rows ?? []).map((row) => ({
		name: baseNameOf(row.path) || 'unknown',
		durationSeconds: Number.isFinite(row.durationSeconds) ? Number(row.durationSeconds) : null
	}));
}

function readJson<T>(path: string): T | null {
	try {
		return JSON.parse(readFileSync(path, 'utf8')) as T;
	} catch {
		return null;
	}
}

function readDeliveryContext(outDir: string): DeliveryContext {
	const path = join(outDir, 'delivery-context.json');
	const raw = readJson<Record<string, unknown>>(path);
	if (!raw) return EMPTY_CONTEXT;
	const scalar = (value: unknown): string =>
		typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
	const compsRaw =
		raw.comps && typeof raw.comps === 'object'
			? (raw.comps as Record<string, Record<string, unknown>>)
			: {};
	const comps: Record<string, Partial<DeliveryContextValues>> = {};
	for (const [id, values] of Object.entries(compsRaw)) {
		if (!values || typeof values !== 'object') continue;
		comps[id] = {
			...(scalar(values.projectId) ? { projectId: scalar(values.projectId) } : {}),
			...(scalar(values.revision) ? { revision: scalar(values.revision) } : {}),
			...(scalar(values.expectedSha256)
				? { expectedSha256: scalar(values.expectedSha256) }
				: {}),
			...(scalar(values.playlistId) ? { playlistId: scalar(values.playlistId) } : {}),
			...(scalar(values.channelId) ? { channelId: scalar(values.channelId) } : {})
		};
	}
	return {
		projectId: scalar(raw.projectId),
		revision: scalar(raw.revision),
		expectedSha256: scalar(raw.expectedSha256),
		playlistId: scalar(raw.playlistId),
		channelId: scalar(raw.channelId),
		comps,
		source: path
	};
}

function deliveryEnv(runtime: Record<string, string | undefined>): DeliveryEnvRow[] {
	return DELIVERY_ENV.map((row) => ({
		...row,
		present:
			typeof runtime[row.name] === 'string' && (runtime[row.name] as string).trim().length > 0
	}));
}

export const load: PageServerLoad = async ({ platform }): Promise<FinalReviewPageData> => {
	const runtime = runtimeEnv(platform);
	const paths = _resolveFinalRenderPaths(runtime);
	const render = _readFinalRenderStatus(paths.statusPath);
	const delivery = {
		deliverRoute: '/api/local/dj-mix/deliver',
		submitRoute: '/api/local/dj-mix/submit',
		showrunnerUploadsRoute: '/api/showrunner-delivery/uploads',
		showrunnerSubmitRoute: '/api/showrunner-delivery/submit',
		showrunnerAddToChannelRoute: '/api/showrunner/playlists/add-to-channel',
		channelHref: '/studio',
		env: deliveryEnv(runtime),
		context: readDeliveryContext(paths.outDir)
	};

	const summary = readJson<FinalReviewSummary>(paths.summaryPath);
	if (!summary) {
		return {
			available: false,
			reason: existsSync(paths.summaryPath)
				? 'The compilation summary is unreadable. Re-run the final render.'
				: 'No compilation summary yet. Run Final Render & Master to produce the review.',
			generatedAt: null,
			summaryPath: paths.summaryPath,
			outDir: paths.outDir,
			statusPath: paths.statusPath,
			logPath: paths.logPath,
			targetSeconds: 1800,
			cleanClips: 0,
			flaggedCount: 0,
			premieres: 0,
			endBumper: null,
			premiereBumper: null,
			shows: [],
			flagged: [],
			leftover: [],
			skipped: [],
			render,
			delivery
		};
	}

	const manifest = readJson<DjSetsManifest>(paths.manifestPath);
	const generatedAt = (() => {
		try {
			return statSync(paths.summaryPath).mtime.toISOString();
		} catch {
			return null;
		}
	})();

	return {
		available: true,
		reason: null,
		generatedAt,
		summaryPath: paths.summaryPath,
		outDir: paths.outDir,
		statusPath: paths.statusPath,
		logPath: paths.logPath,
		targetSeconds: summary.targetSeconds ?? manifest?.targetSeconds ?? 1800,
		cleanClips: summary.cleanClips ?? 0,
		flaggedCount: summary.flagged ?? summary.flaggedVideos?.length ?? 0,
		premieres: summary.premieres ?? 0,
		endBumper: summary.endBumper ?? null,
		premiereBumper: summary.premiereBumper ?? null,
		shows: _mergeFinalReviewShows(summary, manifest, paths.outDir),
		flagged: _buildFlaggedRows(summary, manifest),
		leftover: _buildLeftoverRows(manifest?.leftover),
		skipped: _buildLeftoverRows(manifest?.skipped),
		render,
		delivery
	};
};
