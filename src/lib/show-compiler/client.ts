// SPDX-License-Identifier: MIT

import { compositeClock } from '../../../scripts/dj-sets-runtime.mjs';
import type {
	BroadcastTransitionTemplate,
	BroadcastTransitionTemplateId,
	CueTransitionSpec,
	EndingCadence,
	EnergyBand,
	OpeningCadence,
	TransitionSuggestion
} from './transition-templates';

export type {
	BroadcastTransitionTemplate,
	BroadcastTransitionTemplateId,
	CueTransitionSpec,
	EndingCadence,
	EnergyBand,
	OpeningCadence,
	TransitionSuggestion
};

import type {
	AdvisoryDisposition,
	CrossShowOverlap,
	NightAnalyticsReport,
	ProgrammingInsight,
	ShowAnalyticsReport
} from './analytics';
export type {
	AdvisoryDisposition,
	CrossShowOverlap,
	NightAnalyticsReport,
	ProgrammingInsight,
	ShowAnalyticsReport
};

import type {
	AssetCustodyInfo,
	AssetCustodyStatus,
	BuilderPoolConfig,
	BuilderPoolEvaluation,
	BuilderPoolExcludedSample,
	ColorSaturation,
	CompilationConceptMetadata,
	ConceptArcStyle,
	ConceptDraftProposal,
	ConceptDraftRequest,
	ContextualAvailability,
	ContextualCatalogItem,
	ContextualCatalogStore,
	DominantPalette,
	ExplicitLevel,
	NarrativeFormat,
	RefinementRoundSummary,
	RefinementSwapRecord,
	RefinementTrace,
	RemotePendingItem,
	ScoredContextualItem,
	SpeechVsMusicHint,
	UnplayableReason,
	VisualPacing,
	VisualTone
} from './concept-drafter';
export type {
	AssetCustodyInfo,
	AssetCustodyStatus,
	BuilderPoolConfig,
	BuilderPoolEvaluation,
	BuilderPoolExcludedSample,
	ColorSaturation,
	CompilationConceptMetadata,
	ConceptArcStyle,
	ConceptDraftProposal,
	ConceptDraftRequest,
	ContextualAvailability,
	ContextualCatalogItem,
	ContextualCatalogStore,
	DominantPalette,
	ExplicitLevel,
	NarrativeFormat,
	RefinementRoundSummary,
	RefinementSwapRecord,
	RefinementTrace,
	RemotePendingItem,
	ScoredContextualItem,
	SpeechVsMusicHint,
	UnplayableReason,
	VisualPacing,
	VisualTone
};
export { analyzeNightLineup, analyzeShow, computeAutoSeparatedCueIndex } from './analytics';

export const SHOW_COMPILER_API_BASE = '/api/local/show-compiler';
const WORKING_CRATE_KEY = 'dj-sets-working-crates';
const ORDER_DRAFTS_KEY = 'aimvs-operator-order-drafts-v1';

export type CueKind = 'clip' | 'bumper';
export type CueRole = 'intro' | 'end' | 'premiere';

export interface CompItemRef {
	id: string;
	kind: CueKind;
	role?: CueRole;
	transitionToNext?: CueTransitionSpec;
}

export interface CompilationRecord {
	id: string;
	name: string;
	title: string;
	clipIds: string[];
	items?: CompItemRef[];
	explicitStationCues?: boolean;
	targetMinutes?: number;
	bookends?: { intro: string | null; end: string | null };
	premiereChoices?: Record<string, string>;
	defaultTransitionTemplate?: BroadcastTransitionTemplateId;
	advisoryDispositions?: Record<string, AdvisoryDisposition>;
	concept?: CompilationConceptMetadata;
}

export interface CatalogItem {
	id: string;
	path: string;
	name: string;
	title?: string;
	artist?: string;
	creatorName?: string;
	creatorDid?: string;
	contentDid?: string;
	mediaDid?: string;
	label?: string;
	genre?: string;
	tags?: string[];
	isPremiere?: boolean;
	kind: CueKind;
	durationSeconds: number;
	sha256?: string;
	cloudKey?: string;
	width?: number;
	height?: number;
	fps?: number;
	videoCodec?: string;
	audioCodec?: string;
	audioChannels?: number;
	audioSampleRate?: number;
	hasAudio?: boolean;
	integratedLufs?: number;
	truePeakDbtp?: number;
	safetyStatus?: string;
	safety?: string;
	safetyConfidence?: number | null;
	safetyProvider?: string | null;
	safetyReasons?: string[];
	handle?: string;
	description?: string;
	brandingLabel?: string;
	brandingCatalog?: string;
	brandingStation?: string;
	brandingCredits?: string;
	isrc?: string;
	bpm?: number;
	key?: string;
	energy?: number;
	energyBand?: EnergyBand;
	openingCadence?: OpeningCadence;
	endingCadence?: EndingCadence;
	headSilenceSeconds?: number;
	tailSilenceSeconds?: number;
	headBlackSeconds?: number;
	tailBlackSeconds?: number;
	recommendedExitTemplate?: BroadcastTransitionTemplateId;
	intelligenceAnalyzedAt?: string;
	seasonalTags?: string[];
	moods?: string[];
	themes?: string[];
	airingCount?: number;
	playlistAppearances?: number;
	lastAiredAt?: string | null;
	daysSinceLastAired?: number | null;
	neverAired?: boolean;
	isFavorite?: boolean;
	priorEpisodes?: string[];
	uploadedAt?: string;
	publishedAt?: string;
	approvalUpdatedAt?: string;
	browserPreview?: { path: string; bytes: number; mtimeMs: number; ctimeMs: number } | null;
	programmingIssue?: { code: string; message: string } | null;
	localAvailable?: boolean;
	playableOnDisk?: boolean;
	cloudBacked?: boolean;
	playable?: boolean;
	availability?: 'local' | 'cloud' | 'offline_drive' | 'offline_missing';
	offlineVolume?: string | null;
}

export type ShowrunnerAssetType =
	| 'music_video'
	| 'bumper'
	| 'premiere_drop'
	| 'opening'
	| 'signoff'
	| 'promo'
	| 'movie';

export interface ShowrunnerCloudEntry {
	key: string;
	name: string;
	title: string;
	creatorName: string;
	creatorDid: string;
	contentDid: string;
	mediaDid?: string;
	genre: string;
	description?: string;
	kind: CueKind;
	assetType?: ShowrunnerAssetType;
	durationSeconds: number | null;
	cachedLocally?: boolean;
}

export interface ExternalDriveEntry {
	path: string;
	relPath: string;
	fileName: string;
	folder: string;
	title: string;
	artist: string;
	kind: CueKind;
	bytes: number;
	modifiedAt: string;
	admittedId: string | null;
}

export interface ExternalDriveVolumeInfo {
	id?: string;
	name: string;
	root: string;
	kind?: 'local' | 'external' | 'nas';
	totalFiles: number;
	truncated?: boolean;
	folders: Array<{ name: string; count: number }>;
}

export interface ShowrunnerDownloadJob {
	key: string;
	phase: 'queued' | 'downloading' | 'verifying' | 'preparing-preview' | 'complete' | 'failed';
	received: number;
	bytes: number | null;
	item?: CatalogItem;
	error?: string;
	message?: string;
}

export interface CorrectionEntry {
	sha256?: string;
	creatorName?: string;
	creatorDid?: string;
	contentDid?: string;
	label?: string;
	artist?: string;
	genre?: string;
	tags?: string[];
	note?: string;
	flaggedForReview?: boolean;
	review?: { state: 'sent_back' | 'resolved'; reason?: string; at: string } | null;
	updatedAt?: string;
}

export interface CorrectionsState {
	schema: string;
	revision: number;
	updatedAt: string | null;
	entries: Record<string, CorrectionEntry>;
}

export interface PlanSegment {
	id: string;
	kind: string;
	role?: string;
	name?: string;
	startFrame: number;
	frameCount: number;
	transitionOut?: { visualEffect?: string; xfadeFrames?: number };
	durationSeconds?: number;
	pauseAfterSeconds?: number;
}

export interface CompilationPlan {
	digest: string;
	title: string;
	fps: number;
	totalFrames: number;
	targetFrames?: number;
	sourceSeconds?: number;
	productionMedia?: boolean;
	segments: PlanSegment[];
	warnings?: string[];
}

export interface ProgrammingIssue {
	code: string;
	message: string;
	severity?: 'blocker' | 'warning';
	compIds?: string[];
	id?: string;
}

export interface CompPlanSummary {
	compId: string;
	name: string;
	title: string;
	runtimeSeconds: number | null;
	targetSeconds: number | null;
	plan: CompilationPlan | null;
	refusal: { code: string; message: string; detail?: Record<string, unknown> } | null;
	rendered: boolean;
	renderedPlan: CompilationPlan | null;
	technicalIssues: Array<{ code: string; id: string; message: string }>;
	deliveryReadiness: {
		ok: boolean;
		ready?: boolean;
		issues?: Array<{ code: string; message: string; id?: string }>;
	};
	renderJob: { log: string | null; status: string } | null;
	reviewRender: {
		plan: CompilationPlan;
		matchesCurrent: boolean;
		master: { integratedLufs: number; truePeakDbtp: number; bound: boolean } | null;
	} | null;
	broadcastMaster: {
		integratedLufs: number;
		truePeakDbtp: number;
		profileCurrent: boolean;
		bound: boolean;
	} | null;
	matchesRender: boolean;
	planned: boolean;
	exact: boolean | null;
}

export interface PlanStatusResponse {
	schema: string;
	revision: number;
	fps: number;
	reviewOnly: boolean;
	approvalPending: boolean;
	comps: CompPlanSummary[];
	programming: {
		ok: boolean;
		issues: ProgrammingIssue[];
		planRefusals?: Array<{ compId: string; code: string; message: string }>;
	};
}

export interface RenderQueueJob {
	log: string;
	at: string;
	comps: string[];
	purpose?: 'broadcast' | 'review';
	status: 'running' | 'complete' | 'failed';
	detail?: string;
	digests?: Record<string, string>;
}

export interface DeliveryPackageResult {
	ok: boolean;
	revision: number;
	planDigest: string;
	version: string;
	masterPath: string;
	playlistUrl: string;
	cuesUrl: string;
	brandedLibraryUpload?: {
		started: boolean;
		jobId?: string;
		total?: number;
		reason?: string;
	};
}

export interface BroadcastChannelSummary {
	id: string;
	name: string;
	broadcasterDID: string;
	broadcasterDid?: string;
	status: string;
	createdAt?: string;
}

export interface CompilationBroadcastRecord {
	compId: string;
	title: string;
	planDigest: string;
	masterSha256: string;
	masterPath: string;
	phase:
		| 'idle'
		| 'registering_playlist'
		| 'probing_master'
		| 'uploading_wheel'
		| 'publishing_registry'
		| 'linking_wheel'
		| 'encoding_hls'
		| 'attaching_channel'
		| 'ready_for_broadcast'
		| 'published_to_broadcaster'
		| 'failed';
	percent: number;
	message: string;
	error: string | null;
	playlistId: string | null;
	playlistDid: string | null;
	wheelContentDid: string | null;
	wheelMediaDid: string | null;
	wheelStorageKey: string | null;
	hlsStatus: string | null;
	hlsPercent: number | null;
	hlsStageLabel: string | null;
	hlsEtaLabel: string | null;
	channelId: string | null;
	channelName: string | null;
	attachmentGeneration?: string;
	attachmentOwner?: string;
	channelAttachStatus: 'none' | 'deferred_pending_hls' | 'published' | 'failed';
	broadcastDid?: string;
	channelAttachLastErrorCode?: string | null;
	channelAttachRetryable?: boolean;
	channelAttachRetryMode?: 'post' | 'reconcile_only' | null;
	channelAttachAttempts?: number;
	channelAttachNextRetryAt?: string | null;
	channelAttachRemoteState?: 'not-channel-published' | 'published-never-aired' | 'aired' | null;
	showrunnerBaseUrl: string | null;
	startedAt: string;
	updatedAt: string;
	completedAt: string | null;
}

/**
 * Handoffs require an exact plan digest. A matching local render can also
 * display a legacy failure message, never an unverified publication.
 */
export function isBroadcastRecordCurrent(
	record: CompilationBroadcastRecord | null | undefined,
	compDigest: string | null | undefined,
	options?: { matchesRender?: boolean }
): record is CompilationBroadcastRecord {
	if (!record || !compDigest?.trim()) return false;
	if (record.planDigest) return record.planDigest === compDigest;
	return record.phase === 'failed' && options?.matchesRender === true;
}

export interface ShowrunnerPlaylistResult {
	ok: boolean;
	compId: string;
	revision: number;
	title: string;
	planDigest: string;
	entries: Array<{ order: number; title: string; creatorName: string; contentDid: string; creatorDid: string }>;
	omitted: Array<{ title: string; creatorName: string; missing?: string[]; reason?: string }>;
	timecodedProgramme?: unknown[];
	wheel?: {
		path: string;
		sha256: string;
		bytes: number;
		integratedLufs: number;
		truePeakDbtp: number;
	};
}

async function apiJson<T>(path: string, init?: RequestInit): Promise<{ status: number; ok: boolean; data: T }> {
	const response = await fetch(`${SHOW_COMPILER_API_BASE}/${path.replace(/^\/+/u, '')}`, {
		cache: 'no-store',
		...init
	});
	const data = (await response.json().catch(() => ({ ok: false, error: `http_${response.status}` }))) as T;
	return { status: response.status, ok: response.ok, data };
}

export const showCompilerApi = {
	fetchCatalog: () =>
		apiJson<{
			items: CatalogItem[];
			programmeMedia?: unknown;
			offlineCount?: number;
			offlineVolumes?: string[];
		}>('catalog'),
	pruneOfflineCatalog: () =>
		apiJson<{
			ok: boolean;
			prunedCount?: number;
			skippedReferencedCount?: number;
			remainingCount?: number;
			error?: string;
			message?: string;
		}>('catalog/prune-offline', { method: 'POST' }),
	fetchState: () =>
		apiJson<{ schema: string; revision: number; out?: string; comps: CompilationRecord[]; error?: string }>('state'),
	fetchPlan: () => apiJson<PlanStatusResponse>('plan'),
	fetchAudit: () => apiJson<{ ok: boolean; issues: ProgrammingIssue[]; revision: number }>('programming-audit'),
	fetchCorrections: () => apiJson<CorrectionsState>('corrections'),
	fetchRenderQueue: () => apiJson<{ ok: boolean; jobs: RenderQueueJob[] }>('render-queue'),
	fetchRenderJob: (log: string) =>
		apiJson<{ ok: boolean; status: 'running' | 'complete' | 'failed'; detail?: string }>(
			`render-job?log=${encodeURIComponent(log)}`
		),
	createCompilation: (title: string, revision: number, targetMinutes?: number) =>
		apiJson<{ ok: boolean; revision?: number; compilation?: CompilationRecord; error?: string; message?: string }>(
			'compilations',
			{
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ title, revision, ...(targetMinutes !== undefined ? { targetMinutes } : {}) })
			}
		),
	deleteCompilation: (compId: string, revision: number) =>
		apiJson<{ ok: boolean; revision?: number; deletedCompId?: string; comps?: CompilationRecord[]; error?: string; message?: string }>(
			`compilations?compId=${encodeURIComponent(compId)}&revision=${revision}`,
			{ method: 'DELETE' }
		),
	reorderCompilations: (revision: number, order: string[]) =>
		apiJson<{ ok: boolean; revision?: number; comps?: CompilationRecord[]; error?: string; message?: string }>(
			'compilations/reorder',
			{
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ revision, order })
			}
		),
	moveCueAcrossCompilations: (payload: {
		revision: number;
		fromCompId: string;
		fromIndex: number;
		toCompId: string;
		toIndex?: number;
	}) =>
		apiJson<{ ok: boolean; revision?: number; comps?: CompilationRecord[]; error?: string; message?: string }>(
			'compilations/move-cue',
			{
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(payload)
			}
		),
	fetchBroadcastChannels: () =>
		apiJson<{
			ok: boolean;
			channels: BroadcastChannelSummary[];
			defaultChannelId: string | null;
			showrunnerBaseUrl: string | null;
			status?: number;
			code?: string;
			needsReconnect?: boolean;
			error?: string;
		}>('broadcast/channels'),
	fetchBroadcastStatus: (opts?: { compId?: string; poll?: boolean; signal?: AbortSignal }) => {
		const qs = new URLSearchParams();
		if (opts?.compId) qs.set('compId', opts.compId);
		if (opts?.poll) qs.set('poll', '1');
		const suffix = qs.toString() ? `?${qs.toString()}` : '';
		return apiJson<{ ok: boolean; records: Record<string, CompilationBroadcastRecord> }>(
			`broadcast/status${suffix}`,
			opts?.signal ? { signal: opts.signal } : undefined
		);
	},
	publishToBroadcast: (payload: {
		compId: string;
		revision: number;
		expectedDigest?: string;
		channelId?: string | null;
		channelName?: string | null;
		publishToBroadcaster?: boolean;
		syncBrandedLibrary?: boolean;
		description?: string;
	}) =>
		apiJson<{
			ok: boolean;
			record?: CompilationBroadcastRecord;
			package?: DeliveryPackageResult;
			error?: string;
			needsReconnect?: boolean;
			message?: string;
		}>('broadcast/publish', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(payload)
		}),
	attachBroadcastChannel: (payload: {
		compId: string;
		revision: number;
		generation: string;
		broadcasterDid: string;
		channelId: string;
		confirmAttachment: true;
	}) =>
		apiJson<{
			ok: boolean;
			record?: CompilationBroadcastRecord;
			error?: string;
			needsReconnect?: boolean;
			message?: string;
		}>(
			'broadcast/attach-channel',
			{
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(payload),
				redirect: 'error'
			}
		),
	saveStateUpdates: (revision: number, updates: Array<{ before: CompilationRecord; after: CompilationRecord }>) =>
		apiJson<{
			ok: boolean;
			revision?: number;
			saved?: CompilationRecord[];
			conflicts?: Array<{ id: string; latest: CompilationRecord }>;
			error?: string;
		}>('state', {
			method: 'PUT',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ revision, updates })
		}),
	previewPlan: (
		comp: CompilationRecord & { rotateBumpers?: boolean },
		opts?: {
			expectedRevision?: number;
			expectedCompilation?: CompilationRecord;
			signal?: AbortSignal;
		}
	) => {
		const { signal, ...bodyOpts } = opts ?? {};
		return apiJson<{
			plan: CompilationPlan | null;
			refusal: { code: string; message: string } | null;
			revision: number;
			technicalIssues: Array<{ code: string; id: string; message: string }>;
			programming: { ok: boolean; issues: ProgrammingIssue[] };
			deliveryReadiness: { ok: boolean; issues?: Array<{ code: string; message: string }> };
			error?: string;
		}>('plan', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ ...comp, ...bodyOpts }),
			...(signal ? { signal } : {})
		});
	},
	saveCorrections: (revision: number, entries: Record<string, CorrectionEntry | null>) =>
		apiJson<CorrectionsState & { ok: boolean; error?: string }>('corrections', {
			method: 'PUT',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ revision, entries })
		}),
	searchShowrunnerLibrary: ({
		q = '',
		kind = '',
		offset = 0,
		cache = false,
		published = false,
		signal
	}: {
		q?: string;
		kind?: string;
		offset?: number;
		cache?: boolean;
		published?: boolean;
		signal?: AbortSignal;
	}) => {
		const params = new URLSearchParams({
			q,
			kind,
			offset: String(offset),
			cache: cache ? '1' : '0',
			published: published ? '1' : '0'
		});
		return apiJson<{
			ok: boolean;
			source: 'live' | 'published' | 'cached';
			items: ShowrunnerCloudEntry[];
			total: number;
			nextOffset: number | null;
			notice?: string;
			error?: string;
			message?: string;
		}>(`showrunner-library?${params}`, signal ? { signal } : undefined);
	},
	startShowrunnerDownload: (key: string) =>
		apiJson<{ ok: boolean; job?: ShowrunnerDownloadJob; error?: string; message?: string }>(
			`showrunner-library/download?key=${encodeURIComponent(key)}`,
			{ method: 'POST' }
		),
	pollShowrunnerDownload: (key: string) =>
		apiJson<{ ok: boolean; job?: ShowrunnerDownloadJob; error?: string }>(
			`showrunner-library/download?key=${encodeURIComponent(key)}`
		),
	listExternalDrive: ({
		q = '',
		folder = '',
		kind = '',
		volume = '',
		offset = 0,
		limit = 60,
		refresh = false
	}: {
		q?: string;
		folder?: string;
		kind?: string;
		volume?: string;
		offset?: number;
		limit?: number;
		refresh?: boolean;
	} = {}) => {
		const params = new URLSearchParams({
			q,
			folder,
			kind,
			...(volume ? { volume } : {}),
			offset: String(offset),
			limit: String(limit),
			...(refresh ? { refresh: '1' } : {})
		});
		return apiJson<{
			ok: boolean;
			connected: boolean;
			volume: ExternalDriveVolumeInfo | null;
			volumes?: Array<{ id: string; name: string; root: string; kind: 'local' | 'external' | 'nas' }>;
			items: ExternalDriveEntry[];
			total: number;
			nextOffset: number | null;
			error?: string;
			message?: string;
		}>(`external-drive?${params}`);
	},
	admitExternalDriveFile: (path: string) =>
		apiJson<{
			ok: boolean;
			alreadyAdmitted?: boolean;
			item?: CatalogItem;
			error?: string;
			message?: string;
		}>('external-drive/admit', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ path })
		}),
	startRender: (payload: {
		comps: string[];
		revision: number;
		expectedDigests: Record<string, string>;
		purpose?: 'broadcast' | 'review';
		audio?: boolean;
		video?: boolean;
		target?: 'broadcast' | 'publication';
		autoPublish?: boolean;
		channelId?: string | null;
		channelName?: string | null;
		dryRun?: boolean;
	}) =>
		apiJson<{
			ok: boolean;
			started?: boolean;
			current?: boolean;
			autoPublish?: boolean;
			log?: string;
			error?: string;
			message?: string;
			comps?: string[];
			refreshedDigests?: Record<string, string>;
		}>('render', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(payload)
		}),
	removeRenderJob: (log: string) =>
		apiJson<{ ok: boolean; error?: string; message?: string }>(
			`render-queue?log=${encodeURIComponent(log)}`,
			{ method: 'DELETE' }
		),
	fetchShowrunnerPlaylist: ({
		compId,
		revision,
		digest,
		handoff = false
	}: {
		compId: string;
		revision: number;
		digest: string;
		handoff?: boolean;
	}) =>
		apiJson<ShowrunnerPlaylistResult & { error?: string; message?: string }>(
			`showrunner-playlist?compId=${encodeURIComponent(compId)}&revision=${revision}&digest=${encodeURIComponent(digest)}&format=json${handoff ? '&handoff=1' : ''}`
		),
	showrunnerCsvUrl: (compId: string, revision: number, digest: string) =>
		`${SHOW_COMPILER_API_BASE}/showrunner-playlist?compId=${encodeURIComponent(compId)}&revision=${revision}&digest=${encodeURIComponent(digest)}&format=csv`,
	prepareDeliveryPackage: (payload: {
		compId: string;
		revision: number;
		expectedDigest?: string;
		syncBrandedLibrary?: boolean;
	}) =>
		apiJson<DeliveryPackageResult & { error?: string; message?: string }>('delivery-package', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(payload)
		}),
	initWorkspace: () =>
		apiJson<{
			ok: boolean;
			initialized: boolean;
			alreadyExists: boolean;
			out: string;
			revision: number;
			error?: string;
		}>('init', { method: 'POST' }),
	syncLocalMedia: () =>
		apiJson<{ ok: boolean; synced: number; total: number; out: string; error?: string }>(
			'sync-local',
			{ method: 'POST' }
		),
	fetchContextualCatalog: (params: {
		q?: string;
		refresh?: boolean;
		availability?: string;
		format?: string;
		mood?: string;
		theme?: string;
		season?: string;
		energyBand?: string;
		neverAiredOnly?: boolean;
		favoritesOnly?: boolean;
		limit?: number;
	} = {}) => {
		const qs = new URLSearchParams();
		if (params.q) qs.set('q', params.q);
		if (params.refresh) qs.set('refresh', '1');
		if (params.availability && params.availability !== 'all') qs.set('availability', params.availability);
		if (params.format && params.format !== 'all') qs.set('format', params.format);
		if (params.mood) qs.set('mood', params.mood);
		if (params.theme) qs.set('theme', params.theme);
		if (params.season) qs.set('season', params.season);
		if (params.energyBand && params.energyBand !== 'all') qs.set('energyBand', params.energyBand);
		if (params.neverAiredOnly) qs.set('neverAiredOnly', '1');
		if (params.favoritesOnly) qs.set('favoritesOnly', '1');
		if (params.limit) qs.set('limit', String(params.limit));
		const query = qs.toString();
		return apiJson<{
			ok: boolean;
			schema: string;
			syncedAt: string;
			broadcastHistorySyncedAt: string | null;
			sources: ContextualCatalogStore['sources'];
			totals: ContextualCatalogStore['totals'];
			matchCount: number;
			matches: ScoredContextualItem[];
			error?: string;
		}>(`contextual-catalog${query ? `?${query}` : ''}`);
	},
	syncContextualCatalog: () =>
		apiJson<{
			ok: boolean;
			syncedAt: string;
			totals: ContextualCatalogStore['totals'];
			sources: ContextualCatalogStore['sources'];
			error?: string;
		}>('contextual-catalog/sync', { method: 'POST' }),
	getBuilderConfig: () =>
		apiJson<{ ok: boolean; config: BuilderPoolConfig; error?: string }>('builder-config'),
	saveBuilderConfig: (config: Partial<BuilderPoolConfig>) =>
		apiJson<{ ok: boolean; config: BuilderPoolConfig; error?: string }>('builder-config', {
			method: 'PUT',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ config })
		}),
	evaluateBuilderPool: (
		payload: Partial<BuilderPoolConfig> & {
			concept?: string;
			excludeCompIds?: string[] | 'all_existing';
			excludeCatalogIds?: string[];
			includeRemoteCandidates?: boolean;
			minDurationSeconds?: number;
			maxDurationSeconds?: number;
			persistConfig?: boolean;
			refreshCatalog?: boolean;
			revealSourceLocations?: boolean;
		} = {}
	) =>
		apiJson<
			{
				ok: boolean;
				config: BuilderPoolConfig;
				catalogSyncedAt: string;
				catalogTotals: ContextualCatalogStore['totals'];
				sources: ContextualCatalogStore['sources'];
				eligibleCount: number;
				remoteEligibleCount: number;
				error?: string;
			} & BuilderPoolEvaluation
		>('builder-pool', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(payload)
		}),
	deepAnalyzeCatalog: (payload: {
		scope?: 'showrunner_cloud' | 'on_disk' | 'all';
		sortOrder?: 'chronological_asc' | 'newest_first' | 'shortest_first';
		sourceFilter?: string;
		limit?: number;
		concurrency?: number;
		includeWhisper?: boolean;
		includeContactSheet?: boolean;
		syncSources?: boolean;
		force?: boolean;
		itemKeys?: string[];
	}) =>
		apiJson<{
			ok: boolean;
			processedCount?: number;
			succeededCount?: number;
			failedCount?: number;
			remainingCount?: number;
			whisperModel?: string | null;
			error?: string;
		}>('deep-analyze-catalog', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(payload)
		}),
	draftFromConcept: (
		payload: ConceptDraftRequest & {
			mode?: 'preview' | 'create' | 'apply';
			compId?: string;
			excludeCompIds?: string[] | 'all_existing';
			refreshCatalog?: boolean;
		}
	) =>
		apiJson<{
			ok: boolean;
			mode: 'preview' | 'create' | 'apply';
			revision?: number;
			compilation?: CompilationRecord;
			proposal?: ConceptDraftProposal;
			error?: string;
		}>('concept-draft', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(payload)
		}),
	refineConceptV4: (
		payload: Partial<ConceptDraftRequest> & {
			mode?: 'preview' | 'create' | 'apply';
			compId?: string;
			excludeCompIds?: string[] | 'all_existing';
			refreshCatalog?: boolean;
			challengersPerRound?: number;
			maxAnalyzePerRound?: number;
			freshSeed?: boolean;
		}
	) =>
		apiJson<{
			ok: boolean;
			mode: 'preview' | 'create' | 'apply';
			revision?: number;
			compilation?: CompilationRecord;
			proposal?: ConceptDraftProposal;
			refinementTrace?: RefinementTrace;
			enrichedLibraryStats?: {
				totalEntries: number;
				withVisualAnalysis: number;
				writesThisRun: number;
			};
			error?: string;
		}>('concept-refine', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(payload)
		}),
	fetchEnrichedMetadata: (limit = 50) =>
		apiJson<{
			ok: boolean;
			updatedAt: string;
			totalEntries: number;
			withVisualAnalysis: number;
			entries: Array<Record<string, unknown>>;
		}>(`enriched-metadata?limit=${limit}`),
	pullRemoteClips: (payload: {
		compId?: string;
		contentDids?: string[];
		items?: RemotePendingItem[];
	}) =>
		apiJson<{
			ok: boolean;
			added: number;
			skipped: number;
			requestedCount?: number;
			titles?: string[];
			code?: string;
			message?: string;
		}>('pull-remote', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(payload)
		}),
	mediaUrlForComp: (compId: string, profile: 'draft' | 'broadcast' | 'review' = 'broadcast') =>
		`${SHOW_COMPILER_API_BASE}/media?comp=${encodeURIComponent(compId)}&profile=${profile}`,
	mediaUrlForPath: (filePath: string) =>
		`${SHOW_COMPILER_API_BASE}/media?path=${encodeURIComponent(filePath)}`
};

export function stageLocalDelivery(payload: { compId: string; revision: number; expectedDigest?: string }) {
	return showCompilerApi.prepareDeliveryPackage({ ...payload, syncBrandedLibrary: false });
}

export function canConfirmAttachment(record: CompilationBroadcastRecord | null | undefined) {
	return Boolean(record?.attachmentGeneration && record.phase === 'ready_for_broadcast' &&
		record.hlsStatus === 'ready' && record.channelAttachStatus === 'none' && !record.broadcastDid);
}

export function deliveryChannelStatus(
	record: Pick<CompilationBroadcastRecord, 'phase' | 'channelAttachStatus' | 'channelId'> | null,
	channels: BroadcastChannelSummary[],
	selectedId: string
) {
	const isLive = Boolean(
		record?.phase === 'published_to_broadcaster' &&
			record.channelAttachStatus === 'published' &&
			record.channelId?.trim()
	);
	return {
		isLive,
		needsAttachment: record?.phase === 'ready_for_broadcast' ||
			(record?.phase === 'published_to_broadcaster' && !isLive),
		channel: channels.find((ch) => ch.id?.trim() && ch.id === selectedId) ?? null
	};
}

export function masterReviewStatus(
	comp: Pick<CompPlanSummary, 'matchesRender' | 'broadcastMaster'>,
	bothApproved: boolean
) {
	if (!comp.matchesRender) return { current: false, label: 'Draft' };
	if (!comp.broadcastMaster?.profileCurrent) return { current: false, label: 'Needs master' };
	return { current: true, label: bothApproved ? 'Dual QC approved' : 'Ready for sign-off' };
}

export function formatDuration(seconds: number | null | undefined): string {
	if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '--:--';
	const total = Math.round(seconds);
	const mins = Math.floor(total / 60);
	const secs = total % 60;
	return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatTimecode(seconds: number | null | undefined): string {
	if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '0:00.0';
	const mins = Math.floor(seconds / 60);
	const rem = seconds - mins * 60;
	return `${mins}:${rem.toFixed(1).padStart(4, '0')}`;
}

function normalizeSearchText(value: string): string {
	return value
		.normalize('NFKD')
		.replace(/\p{Diacritic}/gu, '')
		.toLowerCase();
}

export function effectiveCatalogItem(
	item: CatalogItem,
	correction?: CorrectionEntry | null
): CatalogItem {
	if (!correction) return item;
	if (correction.sha256 && item.sha256 && correction.sha256 !== item.sha256) return item;
	return {
		...item,
		...(correction.creatorName ? { creatorName: correction.creatorName } : {}),
		...(correction.creatorDid ? { creatorDid: correction.creatorDid } : {}),
		...(correction.contentDid ? { contentDid: correction.contentDid } : {}),
		...(correction.label ? { label: correction.label } : {}),
		...(correction.artist ? { artist: correction.artist } : {}),
		...(correction.genre ? { genre: correction.genre } : {}),
		...(Array.isArray(correction.tags) && correction.tags.length ? { tags: correction.tags } : {})
	};
}

export function synthesizedTags(item: CatalogItem): string[] {
	const set = new Set<string>();
	for (const t of item.tags ?? []) {
		if (t && t.trim()) set.add(t.trim());
	}
	if (item.genre?.trim()) set.add(item.genre.trim());
	if (item.height && item.height >= 2160) set.add('4K');
	else if (item.height && item.height >= 1080) set.add('1080p');
	if (item.videoCodec?.trim()) set.add(item.videoCodec.trim());
	if (item.hasAudio) set.add('Has audio');
	return [...set];
}

export function missingMetadataFields(
	item: CatalogItem,
	correction?: CorrectionEntry | null
): string[] {
	if (item.kind !== 'clip') return [];
	const eff = effectiveCatalogItem(item, correction);
	const missing: string[] = [];
	if (!(eff.creatorName || eff.artist || '').trim()) missing.push('creator');
	if (!(eff.creatorDid || '').trim()) missing.push('creator DID');
	if (!(eff.contentDid || '').trim()) missing.push('content DID');
	return missing;
}

export function hydrateCompilationRecord(comp: CompilationRecord): CompilationRecord {
	if (Array.isArray(comp.items) && comp.items.length > 0) {
		return comp;
	}
	const items: CompItemRef[] = [];
	if (comp.bookends?.intro) {
		items.push({ id: comp.bookends.intro, kind: 'bumper', role: 'intro' });
	}
	const premieres = comp.premiereChoices ?? {};
	for (const clipId of comp.clipIds ?? []) {
		if (premieres[clipId]) {
			items.push({ id: premieres[clipId], kind: 'bumper', role: 'premiere' });
		}
		items.push({ id: clipId, kind: 'clip' });
	}
	if (comp.bookends?.end) {
		items.push({ id: comp.bookends.end, kind: 'bumper', role: 'end' });
	}
	return items.length > 0 ? { ...comp, items } : comp;
}

export function humanAssetTypeLabel(assetType?: string, kind?: CueKind): string {
	switch (assetType) {
		case 'premiere_drop':
			return 'Premiere drop';
		case 'opening':
			return 'Intro / Opening';
		case 'signoff':
			return 'Sign-off';
		case 'bumper':
			return 'Bumper';
		case 'promo':
			return 'Promo';
		case 'movie':
			return 'Movie / Short';
		case 'music_video':
			return 'Music video';
		default:
			return kind === 'bumper' ? 'Bumper' : 'Video';
	}
}

export function humanCueRoleLabel(role?: string): string {
	switch (role) {
		case 'intro':
			return 'Opening';
		case 'premiere':
			return 'World Premiere ident';
		case 'end':
			return 'Show sign-off';
		default:
			return role ?? '';
	}
}

// Drafts may describe a target slot longer than the current programme.
// Project the edit for display. Render and delivery still require exact evidence.
function previewClock({ fps, segments }: CompilationPlan) {
	try {
		return compositeClock({ fps, segments });
	} catch {
		return null;
	}
}

export function programmeRuntimeSeconds(plan: CompilationPlan): number | null {
	const clock = previewClock(plan);
	if (!clock) return null;
	return clock.totalFrames / plan.fps;
}

export function programmeMediaSegments(plan: CompilationPlan | null | undefined): PlanSegment[] {
	if (!plan?.segments) return [];
	// Both playback surfaces use composite time. Keep the saved edit and its gain keys intact.
	const clock = previewClock(plan);
	if (!clock) return [];
	return clock.media.flatMap(({ index, startFrame }) => {
		const segment = plan.segments[index];
		return segment.kind === 'clip' || segment.kind === 'bumper'
			? [{ ...segment, startFrame }]
			: [];
	});
}

// One ruler interval per playable cue. During a dissolve the incoming cue owns the seek.
export function programmeRuler(
	items: { id: string; durationSeconds?: number }[],
	segments: PlanSegment[],
	fps: number,
	totalSeconds: number
) {
	const matches = fps > 0 && items.length === segments.length &&
		items.every((item, i) => segments[i].id === item.id);
	let cursor = 0;
	return items.map((item, i) => {
		const duration = matches ? segments[i].frameCount / fps : Math.max(1, item.durationSeconds ?? 10);
		const start = matches ? segments[i].startFrame / fps : cursor;
		cursor = start + duration;
		const end = matches
			? (segments[i + 1] ? segments[i + 1].startFrame / fps : totalSeconds)
			: cursor;
		return { start, duration, span: Math.max(0, end - start) };
	});
}

export function programmeSeek(ruler: ReturnType<typeof programmeRuler>, time: number) {
	if (!ruler.length) return null;
	let index = ruler.length - 1;
	while (index > 0 && ruler[index].start > time) index--;
	const { start, duration } = ruler[index];
	return { index, offset: Math.max(0, Math.min(duration, time - start)) };
}

export function matchesCatalogSearch(
	item: CatalogItem,
	query: string,
	correction?: CorrectionEntry | null
): boolean {
	const trimmed = query.trim();
	if (!trimmed) return true;
	const eff = effectiveCatalogItem(item, correction);
	const haystack = normalizeSearchText(
		[
			eff.name,
			eff.title,
			eff.artist,
			eff.creatorName,
			eff.creatorDid,
			eff.contentDid,
			eff.handle,
			eff.label,
			eff.brandingLabel,
			eff.brandingStation,
			eff.genre,
			eff.description,
			eff.sha256,
			eff.safetyStatus,
			eff.safety,
			eff.bpm !== undefined ? String(eff.bpm) : '',
			eff.key,
			eff.energyBand,
			eff.endingCadence,
			eff.openingCadence,
			...(eff.seasonalTags ?? []),
			...(eff.moods ?? []),
			...(eff.themes ?? []),
			...(eff.priorEpisodes ?? []),
			...synthesizedTags(eff)
		]
			.filter(Boolean)
			.join(' ')
	);
	return normalizeSearchText(trimmed)
		.split(/\s+/u)
		.filter(Boolean)
		.every((term) => haystack.includes(term));
}

export function loadWorkingCrates(): Record<string, string[]> {
	if (typeof localStorage === 'undefined') return {};
	try {
		const raw = localStorage.getItem(WORKING_CRATE_KEY);
		const parsed = raw ? JSON.parse(raw) : {};
		// Compatible with BOTH prior standalone Map-entries array `[[compId, entries[]]]`
		// and desktop `Record<string, string[]>` format!
		if (Array.isArray(parsed)) {
			const migrated: Record<string, string[]> = {};
			for (const pair of parsed) {
				if (!Array.isArray(pair) || typeof pair[0] !== 'string' || !Array.isArray(pair[1])) continue;
				migrated[pair[0]] = pair[1]
					.map((entry) => (typeof entry === 'string' ? entry : entry?.id || entry?.key || ''))
					.filter(Boolean);
			}
			return migrated;
		}
		return parsed && typeof parsed === 'object' ? (parsed as Record<string, string[]>) : {};
	} catch {
		return {};
	}
}

export function saveWorkingCrates(crates: Record<string, string[]>): void {
	if (typeof localStorage === 'undefined') return;
	try {
		localStorage.setItem(WORKING_CRATE_KEY, JSON.stringify(crates));
	} catch {
		// ignore quota errors
	}
}

export function loadSessionDrafts(): Array<{ before: CompilationRecord; after: CompilationRecord }> {
	try {
		const raw =
			(typeof localStorage !== 'undefined' ? localStorage.getItem(ORDER_DRAFTS_KEY) : null) ??
			(typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(ORDER_DRAFTS_KEY) : null);
		const parsed = raw ? JSON.parse(raw) : [];
		return Array.isArray(parsed) ? parsed : [];
	} catch {
		return [];
	}
}

export function saveSessionDrafts(drafts: Array<{ before: CompilationRecord; after: CompilationRecord }>): void {
	try {
		if (typeof localStorage !== 'undefined') {
			if (!drafts.length) localStorage.removeItem(ORDER_DRAFTS_KEY);
			else localStorage.setItem(ORDER_DRAFTS_KEY, JSON.stringify(drafts));
		}
		if (typeof sessionStorage !== 'undefined') {
			sessionStorage.removeItem(ORDER_DRAFTS_KEY);
		}
	} catch {
		// ignore quota errors
	}
}

export interface BroadcastHistoryCandidate {
	id: string | null;
	contentDid: string | null;
	title: string;
	creatorName: string;
	inLocalCatalog: boolean;
	durationSeconds: number | null;
	airingCount: number | null;
	playlistAppearances: number;
	lastAiredAt: string | null;
	daysSinceLastAired: number | null;
	neverAired: boolean | null;
	isFavorite: boolean;
	seasonalTags: string[];
	episodeTitles: string[];
}

export interface BroadcastHistoryReportResponse {
	ok: boolean;
	fetchedAt: string;
	source: 'live' | 'cache' | 'offline';
	showrunnerBaseUrl: string;
	warnings: string[];
	totals: {
		episodes: number;
		publishedEpisodes: number;
		uniqueTrackedContentDids: number;
		totalVerifiedAirings: number | null;
		favorites: number;
		localClips: number;
		localUnplayedGems: number;
		localWithHistory: number;
	};
	greatestHits: BroadcastHistoryCandidate[];
	unplayedGems: BroadcastHistoryCandidate[];
	restedClassics: BroadcastHistoryCandidate[];
	favorites: BroadcastHistoryCandidate[];
	seasonalMatches: BroadcastHistoryCandidate[];
	recentEpisodes: Array<{
		id: string;
		title: string;
		description: string;
		status: string;
		createdAt: string | null;
		trackCount: number;
		airingCount: number | null;
		seasonalTags: string[];
		sampleTracks: string[];
	}>;
}

export interface TransitionSuggestionsResponse {
	ok: boolean;
	compId: string;
	revision: number;
	defaultTransitionTemplate: BroadcastTransitionTemplateId;
	cueCount: number;
	analyzedCueCount: number;
	templates: BroadcastTransitionTemplate[];
	suggestions: TransitionSuggestion[];
	recommendedChanges: TransitionSuggestion[];
	totalRuntimeDeltaSeconds: number;
	summary: string;
}

async function requestCompilerEndpoint<T>(path: string, init?: RequestInit): Promise<T> {
	const res = await fetch(`${SHOW_COMPILER_API_BASE}${path}`, {
		cache: 'no-store',
		...init
	});
	const data = (await res.json().catch(() => ({}))) as T & { error?: string; message?: string };
	if (!res.ok) {
		throw new Error(data?.message || data?.error || `Show Compiler request failed (HTTP ${res.status})`);
	}
	return data;
}

export function clearPlaylistMetadata(item: CatalogItem): CatalogItem {
	return {
		...item, priorEpisodes: [], playlistAppearances: undefined, seasonalTags: [],
		airingCount: undefined, lastAiredAt: null, daysSinceLastAired: null,
		neverAired: undefined, isFavorite: undefined
	};
}

export async function fetchBroadcastHistory(
	options: { refresh?: boolean; season?: string; restedMinDays?: number; limit?: number } = {}
): Promise<BroadcastHistoryReportResponse> {
	const params = new URLSearchParams();
	if (options.refresh) params.set('refresh', '1');
	if (options.season) params.set('season', options.season);
	if (options.restedMinDays) params.set('restedMinDays', String(options.restedMinDays));
	if (options.limit) params.set('limit', String(options.limit));
	const qs = params.toString();
	return requestCompilerEndpoint<BroadcastHistoryReportResponse>(
		`/broadcast-history${qs ? `?${qs}` : ''}`
	);
}

export async function analyzeCatalogIntelligence(
	options: { compId?: string; ids?: string[]; limit?: number; force?: boolean } = {}
): Promise<{
	ok: boolean;
	analyzedCount: number;
	failedCount: number;
	analyzed: Array<Record<string, unknown>>;
	failed: Array<{ id: string; error: string }>;
}> {
	return requestCompilerEndpoint('/analyze-intelligence', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(options)
	});
}

export async function fetchTransitionSuggestions(compId: string): Promise<TransitionSuggestionsResponse> {
	return requestCompilerEndpoint<TransitionSuggestionsResponse>(
		`/transition-suggestions?compId=${encodeURIComponent(compId)}`
	);
}

export interface ProgrammingAnalyticsResponse extends NightAnalyticsReport {
	ok: boolean;
	schema: string;
	revision: number;
	generatedAt: string;
	activeShow: ShowAnalyticsReport | null;
}

export async function fetchProgrammingAnalytics(compId?: string): Promise<ProgrammingAnalyticsResponse> {
	const qs = compId ? `?compId=${encodeURIComponent(compId)}` : '';
	return requestCompilerEndpoint<ProgrammingAnalyticsResponse>(`/analytics${qs}`);
}

export async function keepAdvisoryChoice(options: {
	compId: string;
	insightId: string;
	keep?: boolean;
	reason?: string;
}): Promise<{
	ok: boolean;
	compId: string;
	insightId: string;
	kept: boolean;
	revision: number;
	advisoryDispositions: Record<string, AdvisoryDisposition>;
}> {
	return requestCompilerEndpoint('/advisories/keep', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(options)
	});
}

export interface DirectorDossierRecord {
	itemKey: string;
	contentDid: string | null;
	sha256: string | null;
	localCatalogId: string | null;
	title: string;
	creatorName: string;
	handle: string | null;
	kind: 'clip' | 'bumper';
	genre: string;
	durationSeconds: number | null;
	bpm: number | null;
	energyBand: string | null;
	visualTone: string | null;
	dominantPalette: string | null;
	visualPacing: string | null;
	contactSheetPath: string | null;
	transcriptText: string | null;
	transcriptLanguage: string | null;
	transcriptWordCount: number;
	transcriptModel: string | null;
	transcriptSegments: Array<{ startSec: number; endSec: number; text: string }>;
	dossierTier: string;
	artStyle: string | null;
	oneLinePitch: string | null;
	emotionalArc: string | null;
	explicitFlag: 'clean' | 'mild' | 'viewer_discretion';
	explicitReasons: string[];
	idealShowSlots: string[];
	recommendedTransitionsIn: string[];
	recommendedTransitionsOut: string[];
	visualMotifs: string[];
	lyricalThemes: string[];
	hookQuote: string | null;
	bestTrailerWindow: { startSec: number; endSec: number; reason: string } | null;
	signalDossierSlug: string | null;
	signalSummary: string | null;
}

export interface KnowledgeGraphVideoHit {
	itemKey: string;
	localCatalogId: string | null;
	contentDid: string | null;
	sha256: string | null;
	title: string;
	creatorName: string;
	kind: 'clip' | 'bumper';
	durationSeconds: number | null;
	bpm: number | null;
	energyBand: string | null;
	visualTone: string | null;
	dominantPalette: string | null;
	explicitFlag: 'clean' | 'mild' | 'viewer_discretion';
	transcriptLanguage: string | null;
	transcriptWordCount: number;
	oneLinePitch: string | null;
	hookQuote: string | null;
	idealShowSlots: string[];
	recommendedTransitionsOut: string[];
	contactSheetPath: string | null;
	signalDossierSlug: string | null;
	detectedTools: string[];
	scores: {
		final: number;
		rrf: number;
		semanticVector: number;
		visualClip: number;
		lexicalRank: number | null;
		graphBoost: number;
		reranker: number | null;
	};
	matchReasons: string[];
}

export interface KnowledgeGraphSearchResponse {
	ok: boolean;
	query: string;
	modelsUsed: {
		textEmbedding: string;
		visualSearch: string | null;
		reranker: string | null;
	};
	totalCatalogCandidates: number;
	videoHits: KnowledgeGraphVideoHit[];
	signalDossierHits: Array<{
		chunkId: string;
		docSlug: string | null;
		topicId: string | null;
		sourceKind: string;
		excerpt: string;
		rrfScore: number;
	}>;
	connectedEntities: Array<{
		id: string;
		canonicalName: string;
		entityType: string;
		summary: string;
	}>;
	elapsedMs: number;
}

export interface KnowledgeGraphRelatedResponse {
	ok: boolean;
	anchorVideo: {
		itemKey: string;
		title: string;
		creatorName: string;
		bpm: number | null;
		energyBand: string | null;
		visualTone: string | null;
		dominantPalette: string | null;
		idealShowSlots: string[];
	} | null;
	visuallySimilarClips: Array<{
		itemKey: string;
		localCatalogId: string | null;
		contentDid: string | null;
		title: string;
		creatorName: string;
		score: number;
		reason: string;
		visualTone: string | null;
		dominantPalette: string | null;
		bpm: number | null;
	}>;
	semanticallyRelatedClips: Array<{
		itemKey: string;
		localCatalogId: string | null;
		contentDid: string | null;
		title: string;
		creatorName: string;
		score: number;
		reason: string;
		oneLinePitch: string | null;
	}>;
	sonicFlowMatches: Array<{
		itemKey: string;
		localCatalogId: string | null;
		contentDid: string | null;
		title: string;
		creatorName: string;
		score: number;
		reason: string;
		bpm: number | null;
		energyBand: string | null;
		recommendedTransitionsOut: string[];
	}>;
	blendedNextClips: Array<{
		itemKey: string;
		localCatalogId: string | null;
		contentDid: string | null;
		title: string;
		creatorName: string;
		score: number;
		reason: string;
	}>;
	signalEntityCard: {
		entity: { id: string; canonicalName: string; entityType: string; summary: string };
		documents: Array<{ slug: string; title: string; role: string; researchStatus: string }>;
	} | null;
	signalGraphNeighbors: Array<{
		relationshipType: string;
		direction: 'outbound' | 'inbound';
		targetName: string;
		targetType: string;
		context: string;
		confidence: number;
	}>;
}

export interface SignalCreatorGapEntry {
	creatorName: string;
	normalizedKey: string;
	handles: string[];
	showrunnerVideoCount: number;
	totalVideoCount: number;
	deepAnalyzedCount: number;
	totalBroadcastAirings: number;
	totalTranscriptWords: number;
	languages: string[];
	detectedTools: string[];
	sampleTitles: string[];
	signalStatus: 'unresearched' | 'topic_queued' | 'researched';
	signalDocSlug: string | null;
	signalTopicId: string | null;
	priorityScore: number;
	rationale: string;
}

export interface SignalResearchGapsResponse {
	ok: boolean;
	totalCreatorsEvaluated: number;
	unresearchedCount: number;
	alreadyQueuedCount: number;
	researchedCount: number;
	queuedNowCount: number;
	queuedTopicIds: string[];
	gaps: SignalCreatorGapEntry[];
}

export function contactSheetUrl(key: string): string {
	return `${SHOW_COMPILER_API_BASE}/contact-sheet?key=${encodeURIComponent(key)}`;
}

export async function fetchDirectorDossier(
	key: string
): Promise<{ ok: boolean; record: DirectorDossierRecord } | null> {
	try {
		return await requestCompilerEndpoint<{ ok: boolean; record: DirectorDossierRecord }>(
			`/director-dossier?key=${encodeURIComponent(key)}`
		);
	} catch {
		return null;
	}
}

export async function runDeepAnalyzeCatalogItem(
	itemKey: string
): Promise<{ ok: boolean; succeededCount: number; failedCount: number }> {
	return requestCompilerEndpoint('/deep-analyze-catalog', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			scope: 'all',
			limit: 1,
			concurrency: 1,
			includeWhisper: true,
			includeContactSheet: true,
			itemKeys: [itemKey]
		})
	});
}

export async function knowledgeGraphSearch(options: {
	query: string;
	limit?: number;
	includeVisualSearch?: boolean;
	includeSignalSearch?: boolean;
	rerank?: boolean;
	onlyShowrunnerCloud?: boolean;
	kind?: 'clip' | 'bumper';
	energyBand?: string;
	visualTone?: string;
	dominantPalette?: string;
	explicitFlag?: 'clean' | 'mild' | 'viewer_discretion';
	language?: string;
}): Promise<KnowledgeGraphSearchResponse> {
	return requestCompilerEndpoint<KnowledgeGraphSearchResponse>('/knowledge-graph/search', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(options)
	});
}

export async function fetchKnowledgeGraphRelated(options: {
	key?: string;
	creatorName?: string;
	limit?: number;
}): Promise<KnowledgeGraphRelatedResponse | null> {
	const qs = new URLSearchParams();
	if (options.key) qs.set('key', options.key);
	if (options.creatorName) qs.set('creatorName', options.creatorName);
	if (options.limit) qs.set('limit', String(options.limit));
	try {
		return await requestCompilerEndpoint<KnowledgeGraphRelatedResponse>(
			`/knowledge-graph/related?${qs.toString()}`
		);
	} catch {
		return null;
	}
}

export async function syncKnowledgeGraph(
	options: {
		includeTextEmbeddings?: boolean;
		includeVisualEmbeddings?: boolean;
		projectToSignalOntology?: boolean;
	} = {}
): Promise<{
	ok: boolean;
	textEmbedded: number;
	visualEmbedded: number;
	similarityEdgesWritten: number;
	signalEntitiesProjected: number;
	signalRelationshipsLinked: number;
	elapsedMs: number;
}> {
	return requestCompilerEndpoint('/knowledge-graph/sync', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(options)
	});
}

export async function discoverSignalResearchGaps(
	options: {
		onlyShowrunnerCloud?: boolean;
		minVideos?: number;
		limit?: number;
		queueTopN?: number;
	} = {}
): Promise<SignalResearchGapsResponse> {
	return requestCompilerEndpoint<SignalResearchGapsResponse>('/knowledge-graph/signal-gaps', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(options)
	});
}
