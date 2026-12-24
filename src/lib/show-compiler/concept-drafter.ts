// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Pure Contextual Catalog data model, narrative/cinematic facet extraction,
// multi-source relevance scoring, and Concept-to-Compilation Drafting Engine.
// Shared cleanly by the Show Compiler server, Agent OS MCP tools, and UI.

import type {
	BroadcastTransitionTemplateId,
	EndingCadence,
	EnergyBand,
	OpeningCadence
} from './transition-templates.ts';

export const CONTEXTUAL_CATALOG_SCHEMA = 'aimvs-contextual-catalog/v1' as const;

export type ContextualAvailability =
	| 'local_ready'
	| 'local_pending_approval'
	| 'remote_downloadable'
	| 'remote_grant_required';

export type NarrativeFormat =
	| 'short_film'
	| 'narrative'
	| 'music_video'
	| 'visualizer'
	| 'trailer'
	| 'bumper'
	| 'documentary'
	| 'spoken_word'
	| 'performance';

export type ConceptArcStyle =
	| 'movie_night_preshow'
	| 'narrative_feature_companion'
	| 'midnight_afterglow'
	| 'premiere_showcase'
	| 'high_voltage_peak'
	| 'balanced_journey'
	| 'custom';

export type VisualPacing = 'contemplative' | 'measured' | 'kinetic' | 'frenetic';
export type VisualTone = 'noir_dark' | 'moody_twilight' | 'balanced_cinema' | 'vivid_bright';
export type ColorSaturation = 'monochrome' | 'muted' | 'rich' | 'neon_vivid';
export type DominantPalette =
	| 'noir_slate'
	| 'warm_amber'
	| 'cool_cyan'
	| 'neon_magenta'
	| 'golden_earth'
	| 'balanced';
export type SpeechVsMusicHint = 'spoken_narrative' | 'balanced_vocal' | 'dense_electronic';

export type UnplayableReason =
	| 'offline_drive'
	| 'evicted_cache'
	| 'held'
	| 'needs_correction'
	| 'unbranded'
	| 'missing_file';

export type AssetCustodyStatus =
	| 'complete'
	| 'cloud_only'
	| 'local_only_needs_ocme'
	| 'missing_cloud_backup'
	| 'missing_local_backup'
	| 'offline';

export interface AssetCustodyInfo {
	status: AssetCustodyStatus;
	inCloud: boolean;
	cloudBranded: boolean;
	hasContentDid: boolean;
	onDiskPlayable: boolean;
	needsCloudSync: boolean;
	needsOcmeRegistration: boolean;
}

export type ExplicitLevel = 'clean' | 'mild' | 'viewer_discretion';

export interface BuilderPoolConfig {
	/** Only include verified on-disk playable files (default true). */
	onlyPlayableOnDisk?: boolean;
	/** Only include Brand & Label approved items for local drafting (default true). */
	requireApproved?: boolean;
	/** Require full deep analysis (Visual v2 + Whisper/Dossier) before drafting. */
	requireDeepAnalyzed?: boolean;
	/** Restrict to specific source IDs (e.g. `showrunner:aimv`, `local:show-compiler`). */
	sourceIds?: string[];
	/** Include only videos uploaded on or after this ISO date/timestamp (e.g. `2026-12-21`). */
	uploadedAfter?: string | null;
	/** Include only videos uploaded on or before this ISO date/timestamp. */
	uploadedBefore?: string | null;
	/** Maximum allowed explicitness (`clean`, `mild`, or `all`). */
	explicitMax?: 'clean' | 'mild' | 'all';
	/** Exclude trailers/teasers from music video slots (default false in legacy calls, true in Builder UI). */
	excludeTrailers?: boolean;
	/** Moods to strictly exclude (e.g. `['dark']`). */
	excludeMoods?: string[];
	/** Tags/themes to strictly exclude (e.g. `['horror_mythos', 'apocalyptic']`). */
	excludeTags?: string[];
	/** Creators to strictly exclude (e.g. `['Paradox']`). */
	excludeCreators?: string[];
	/** Required minimum counts per narrative format (e.g. `{ short_film: 1 }`). */
	requiredFormats?: Partial<Record<NarrativeFormat, number>>;
	/** Local catalog IDs or contentDids pinned as Must-Include anchors. */
	mustIncludeIds?: string[];
	/** UI preference: hide raw filesystem/NAS source locations from operator views (default true). */
	hideSourceLocations?: boolean;
}

export interface BuilderPoolExcludedSample {
	key: string;
	localCatalogId: string | null;
	title: string;
	creatorName: string;
	reason: string;
	detail: string;
}

export interface BuilderPoolEvaluation {
	eligible: ContextualCatalogItem[];
	remoteEligible: ContextualCatalogItem[];
	excludedCounts: Record<string, number>;
	excludedSample: BuilderPoolExcludedSample[];
	deepCoverage: {
		totalEligible: number;
		deepAnalyzed: number;
		withTranscript: number;
		withVisualV2: number;
		withContactSheet: number;
		missingDeepKeys: string[];
	};
	sourcesBreakdown: Array<{
		sourceId: string;
		sourceName: string;
		total: number;
		playableOnDisk: number;
		deepAnalyzed: number;
	}>;
}

export interface ContextualCatalogItem {
	/** Canonical unified key (`did:...` or `sha:...` or `local:...`). */
	key: string;
	/** Local Show Compiler catalog-v2 ID when admitted locally (`local-...` / `branded-...` / `drive-...`). */
	localCatalogId: string | null;
	contentDid: string | null;
	mediaDid: string | null;
	sha256: string | null;
	title: string;
	creatorName: string;
	creatorDid: string | null;
	creatorEmail: string | null;
	handle: string | null;
	platform: string | null;
	description: string;
	genre: string;
	kind: 'clip' | 'bumper';
	format: NarrativeFormat;
	durationSeconds: number | null;
	width: number | null;
	height: number | null;
	hasAudio: boolean;
	availability: ContextualAvailability;
	localPath: string | null;
	brandedPath: string | null;
	reviewDecision: string | null;
	researchStatus: string | null;
	safetyStatus: string | null;
	isPremiere: boolean;
	/** Source provenance across Showrunner & OCMECO feeds. */
	sourceIds: string[];
	sourceNames: string[];
	primarySourceType: 'local' | 'showrunner' | 'ocmeco';
	primarySourceName: string;
	primarySourceBaseUrl: string | null;
	downloadPolicy: string | null;
	remoteStatus: string | null;
	uploadedAt: string | null;
	thumbnailUrl: string | null;
	/** Historical broadcast play records. */
	airingCount: number;
	playlistAppearances: number;
	lastAiredAt: string | null;
	daysSinceLastAired: number | null;
	neverAired: boolean;
	isFavorite: boolean;
	priorEpisodes: string[];
	/** Contextual audio/video intelligence (when analyzed). */
	integratedLufs: number | null;
	bpm: number | null;
	energy: number | null;
	energyBand: EnergyBand | null;
	openingCadence: OpeningCadence | null;
	endingCadence: EndingCadence | null;
	recommendedExitTemplate: BroadcastTransitionTemplateId | null;
	/** Deep visual cinematography intelligence (v2 FFmpeg signalstats + living library). */
	visualAnalysisVersion?: number;
	visualPacing?: VisualPacing | null;
	visualTone?: VisualTone | null;
	colorSaturation?: ColorSaturation | null;
	dominantPalette?: DominantPalette | null;
	cutsPerMinute?: number | null;
	averageLuminance?: number | null;
	averageSaturation?: number | null;
	speechVsMusicHint?: SpeechVsMusicHint | null;
	cinematicNotes?: string[];
	editorialTags?: string[];
	suitability?: string[];
	enrichmentCount?: number;
	/** Live disk playability & custody truth (verified via live stat/existsSync). */
	playableOnDisk?: boolean;
	unplayableReason?: UnplayableReason | null;
	custody?: AssetCustodyInfo;
	/** Deep Catalog Intelligence (`catalog-intelligence.db`: Whisper + CLIP + Dossier). */
	deepAnalyzed?: boolean;
	hasTranscript?: boolean;
	hasContactSheet?: boolean;
	transcriptWordCount?: number;
	transcriptSnippet?: string | null;
	explicitFlag?: ExplicitLevel | null;
	idealShowSlots?: string[];
	artStyle?: string | null;
	oneLinePitch?: string | null;
	lyricalThemes?: string[];
	visualMotifs?: string[];
	/** Enriched thematic, narrative, mood, seasonal & SIGNAL metadata. */
	tags: string[];
	moods: string[];
	themes: string[];
	seasons: string[];
	narrativeWeight: number;
	signalDossierSlug: string | null;
	signalSummary: string | null;
	/** Normalized searchable text blob for fast concept matching. */
	searchText: string;
}

export interface ContextualCatalogSourceSummary {
	sourceId: string;
	sourceType: 'local' | 'showrunner' | 'ocmeco';
	sourceName: string;
	baseUrl?: string | null;
	ok: boolean;
	itemCount: number;
	message?: string;
}

export interface ContextualCatalogStore {
	schema: typeof CONTEXTUAL_CATALOG_SCHEMA;
	syncedAt: string;
	broadcastHistorySyncedAt: string | null;
	sources: ContextualCatalogSourceSummary[];
	totals: {
		total: number;
		localReady: number;
		localPendingApproval: number;
		remoteDownloadable: number;
		remoteGrantRequired: number;
		withIntelligence: number;
		withVisualAnalysis?: number;
		enrichedLibraryCount?: number;
		withPlayHistory: number;
		neverAired: number;
		narrativeOrFilm: number;
		withSignalDossier: number;
		playableOnDisk?: number;
		offlineLocal?: number;
		deepAnalyzed?: number;
		withTranscript?: number;
		needsCloudSync?: number;
	};
	items: ContextualCatalogItem[];
}

export interface RemotePendingItem {
	contentDid: string;
	mediaDid?: string;
	title: string;
	creatorName: string;
	sourceBaseUrl?: string;
	sourceName?: string;
	sourceType?: 'showrunner' | 'ocmeco';
	kind?: 'original' | 'branded';
	durationSeconds?: number;
	rationale?: string;
}

export interface RefinementSwapRecord {
	slot: number;
	outId: string;
	outTitle: string;
	inId: string;
	inTitle: string;
	inCreator: string;
	reason: string;
	scoreDelta: number;
}

export interface RefinementRoundSummary {
	round: 1 | 2 | 3;
	resultingVersion: 2 | 3 | 4;
	focus: string;
	newChallengersEvaluated: number;
	newChallengerTitles: string[];
	clipsDeepAnalyzed: number;
	scoreBefore: number;
	scoreAfter: number;
	critiqueFindings: string[];
	swaps: RefinementSwapRecord[];
	summary: string;
}

export interface RefinementTrace {
	version: number;
	roundsCompleted: number;
	startedFromCompId?: string;
	initialScore: number;
	finalScore: number;
	totalClipsAnalyzed: number;
	totalNewChallengersEvaluated: number;
	enrichedMetadataWrites: number;
	completedAt: string;
	rounds: RefinementRoundSummary[];
}

export interface CompilationConceptMetadata {
	brief: string;
	role?: string;
	arcStyle?: ConceptArcStyle | string;
	companionGroup?: string;
	curatorialNotes?: string;
	rationaleByClipId?: Record<string, string>;
	remotePending?: RemotePendingItem[];
	refinementTrace?: RefinementTrace;
	draftedBy?: string;
	draftedAt?: string;
}

export interface ContextualQueryInput {
	q?: string;
	availability?: ContextualAvailability | 'all' | 'playable_or_pullable';
	kind?: 'clip' | 'bumper' | 'all';
	format?: NarrativeFormat | 'narrative_or_film' | 'all';
	sourceName?: string;
	moods?: string[];
	themes?: string[];
	seasons?: string[];
	energyBand?: EnergyBand | 'all';
	bpmMin?: number;
	bpmMax?: number;
	neverAiredOnly?: boolean;
	restedMinDays?: number;
	favoritesOnly?: boolean;
	minDurationSeconds?: number;
	maxDurationSeconds?: number;
	excludeCatalogIds?: string[];
	excludeContentDids?: string[];
	limit?: number;
}

export interface ScoredContextualItem {
	item: ContextualCatalogItem;
	score: number;
	reasons: string[];
}

export interface ConceptDraftRequest extends BuilderPoolConfig {
	title?: string;
	concept: string;
	role?: string;
	arcStyle?: ConceptArcStyle;
	companionGroup?: string;
	targetMinutes?: number;
	preferLocalReady?: boolean;
	preferFresh?: boolean;
	restedMinDays?: number;
	includeRemoteCandidates?: boolean;
	maxRemoteRecommendations?: number;
	maxPerArtist?: number;
	minDurationSeconds?: number;
	maxDurationSeconds?: number;
	preferredThemes?: string[];
	preferredMoods?: string[];
	preferredFormats?: NarrativeFormat[];
	excludeCatalogIds?: string[];
	excludeContentDids?: string[];
	excludeTitles?: string[];
	excludeArtists?: string[];
	draftedBy?: string;
}

export interface DraftedTrackSlot {
	slot: number;
	beat: 'opener' | 'build' | 'centerpiece' | 'contrast' | 'climax' | 'closer';
	localCatalogId: string;
	contentDid: string | null;
	title: string;
	creatorName: string;
	durationSeconds: number;
	format: NarrativeFormat;
	energyBand: EnergyBand | null;
	bpm: number | null;
	integratedLufs?: number | null;
	visualTone?: VisualTone | null;
	visualPacing?: VisualPacing | null;
	dominantPalette?: DominantPalette | null;
	airingCount: number;
	neverAired: boolean;
	daysSinceLastAired: number | null;
	score: number;
	rationale: string;
}

export interface ConceptDraftProposal {
	title: string;
	concept: CompilationConceptMetadata;
	targetMinutes: number;
	estimatedMinutes: number;
	estimatedSeconds: number;
	arcStyle: ConceptArcStyle;
	slots: DraftedTrackSlot[];
	remoteRecommendations: Array<
		RemotePendingItem & {
			score: number;
			reasons: string[];
			availability: ContextualAvailability;
		}
	>;
	stats: {
		trackCount: number;
		uniqueArtists: number;
		neverAiredCount: number;
		restedCount: number;
		narrativeCount: number;
		averageEnergy: number | null;
		averageBpm: number | null;
		candidatePoolSize: number;
	};
}

const FORMAT_PATTERNS: Array<{ format: NarrativeFormat; re: RegExp; weight: number }> = [
	{
		format: 'short_film',
		re: /\b(short film|mini[- ]?film|cinema|cinematic short|screenplay|directed|story|tale|chapter|episode|act [ivx1-3]|featurette|pilot|anthology|mythos)\b/i,
		weight: 1.0
	},
	{
		format: 'trailer',
		re: /\b(trailer|teaser|preview|opening reel|launch signal|coming soon|release trailer)\b/i,
		weight: 0.85
	},
	{
		format: 'documentary',
		re: /\b(documentary|behind the scenes|making of|interview|history of|who are the|who owns|explores)\b/i,
		weight: 0.8
	},
	{
		format: 'narrative',
		re: /\b(narrative|chronicle|odyssey|legend|parable|prophecy|quest|journey|storyline|fable|lore|cthulhu|awakening|rebellion|kingdom|empire|voyage|mission|wanderer|stranger|witness)\b/i,
		weight: 0.85
	},
	{
		format: 'spoken_word',
		re: /\b(spoken word|monologue|poetry|poem|prayer|manifesto|narration|testimony)\b/i,
		weight: 0.75
	},
	{
		format: 'visualizer',
		re: /\b(visualizer|visualiser|ambient loop|trippy|fractal|kaleidoscope|audio[- ]reactive)\b/i,
		weight: 0.45
	},
	{
		format: 'bumper',
		re: /\b(bumper|station id|ident|stinger|intermission|greeting|intro|outro)\b/i,
		weight: 0.2
	}
];

const RICH_THEME_PATTERNS: Record<string, RegExp> = {
	cosmic: /\b(cosmic|space|galaxy|star|starseed|nebula|orbit|astronaut|planet|interplanetary|universe|alien|moon|lunar|solar|eclipse|celestial|void|astral)\b/i,
	cyberpunk: /\b(cyber|cyberpunk|neon|matrix|grid|synth|robot|android|machine|digital|circuit|code|protocol|neural|algorithm|virtual|hologram|terminal|linux|omarchy|silicon)\b/i,
	horror_mythos: /\b(cthulhu|lovecraft|eldritch|occult|haunt|ghost|demon|vampire|reaper|virus|shadow|nightmare|abyss|drowned|darkness|monster|cursed|grave|skull|witch|horror|crypt)\b/i,
	noir: /\b(noir|midnight|rain|alley|detective|mystery|secret|spy|underground|neon night|afterhours|after hours|smoke|velvet|mirror|maze|labyrinth)\b/i,
	surreal: /\b(surreal|dream|fever dream|psychedelic|illusion|portal|dimension|mirage|hallucination|fractal|strange|bizarre|wonderland|liminal)\b/i,
	mythic: /\b(myth|legend|ancient|ancestral|temple|oracle|gods|titan|dragon|phoenix|kingdom|throne|sword|warrior|sacred|epic|babylon|zion|lemuria)\b/i,
	apocalyptic: /\b(apocalypse|dystopia|wasteland|ruins|decay|collapse|rebel|uprising|war|ashes|survivor|fallout|extinction|end of the world)\b/i,
	sci_fi: /\b(sci[- ]?fi|future|futuristic|quantum|time travel|warp|starship|hyperdrive|colony|gravitron|synapse|singularity|mech)\b/i,
	fantasy: /\b(fantasy|magic|magical|spell|realm|enchanted|forest|fae|elf|castle|mystic|wizard)\b/i,
	holiday: /\b(christmas|xmas|holiday|santa|winter|snow|new year|thanksgiving|bells|festive|noel|carol)\b/i,
	faith: /\b(faith|grace|prayer|hallelujah|jah|gospel|sacred|holy|heaven|angel|bless|spirit|soul|amen)\b/i,
	club_electronic: /\b(house|afro house|techno|idm|edm|rave|club|bass|drop|dj|dance|groove|trance|dubstep|electronic|mashup|disco)\b/i,
	hip_hop: /\b(hip[- ]?hop|rap|trap|drill|bars|flow|cypher|gutta|hustle|beats|boom bap)\b/i,
	rock_rebel: /\b(rock|metal|punk|grunge|guitar|rage|riot|rebel|anthem|voltage|thunder|storm)\b/i,
	soul_ballad: /\b(soul|r&b|ballad|heart|love|homecoming|acoustic|piano|melancholy|tender|memory|remember|closer|wish)\b/i,
	retro_synth: /\b(retro|80s|90s|synthwave|vaporwave|vhs|arcade|cassette|analog|vintage|nostalgia)\b/i,
	comedy: /\b(comedy|funny|parody|satire|meme|hilarious|silly|absurd|goofy|bunny|hoppity|brick my)\b/i,
	nature_earth: /\b(nature|ocean|sea|mountain|forest|river|desert|moss|earth|wild|bloom|horizon|sunset|dawn)\b/i
};

const RICH_MOOD_PATTERNS: Record<string, RegExp> = {
	cinematic: /\b(cinematic|epic|sweeping|widescreen|film|trailer|score|orchestral|symphonic|dramatic|grand|4k)\b/i,
	dark: /\b(dark|brooding|eerie|ominous|haunting|sinister|occult|shadow|abyss|reaper|decay|horror|nocturnal)\b/i,
	dreamy: /\b(dreamy|hypnotic|ethereal|ambient|floating|cosmic|trance|lush|hazy|velvet|glow|afterglow|midnight)\b/i,
	dramatic: /\b(dramatic|intense|tense|emotional|tragic|storm|rage|war|awakening|unfinished|battle)\b/i,
	energetic: /\b(energetic|hype|high voltage|club|party|rave|dance|bounce|electric|pulse|fast|explosive|mashup)\b/i,
	chill: /\b(chill|mellow|lofi|lo-fi|smooth|calm|peace|sunset|cruise|late night|warm|soft|gentle)\b/i,
	uplifting: /\b(uplifting|hope|joy|celebrate|alive|bright|mission|triumph|shine|freedom|blessed|well)\b/i,
	playful: /\b(playful|fun|quirky|groovy|funky|cheeky|funny|whimsical|pop|bouncy)\b/i
};

const SEASON_PATTERNS: Record<string, RegExp> = {
	christmas: /\b(christmas|xmas|santa|noel|nativity|carol)\b/i,
	holiday: /\b(holiday|christmas|xmas|thanksgiving|new year|festive|hanukkah|kwanzaa)\b/i,
	winter: /\b(winter|snow|frost|ice|cold|december|january)\b/i,
	new_year: /\b(new year|countdown|midnight year|year turns)\b/i,
	halloween: /\b(halloween|spooky|october|pumpkin|cthulhu|horror|haunted|ghost)\b/i,
	summer: /\b(summer|beach|sunshine|tropical|heat|pool)\b/i,
	autumn: /\b(autumn|fall|november|harvest|thanksgiving)\b/i
};

export function extractRichNarrativeFacets(input: {
	title?: string;
	description?: string;
	genre?: string;
	tags?: string[];
	creatorName?: string;
	signalSummary?: string;
	durationSeconds?: number | null;
	kind?: 'clip' | 'bumper';
}): {
	format: NarrativeFormat;
	narrativeWeight: number;
	themes: string[];
	moods: string[];
	seasons: string[];
} {
	// Classify format and themes strictly from the video's OWN title, description,
	// genre, and tags (never from creator-level SIGNAL dossier boilerplate like
	// "AI Music Video Show" or "short film" mentions about other works).
	const ownText = [
		input.title ?? '',
		input.description ?? '',
		input.genre ?? '',
		...(input.tags ?? [])
	].join(' ');
	const haystack = ownText;

	let format: NarrativeFormat = input.kind === 'bumper' ? 'bumper' : 'music_video';
	let narrativeWeight = input.kind === 'bumper' ? 0.15 : 0.35;

	if (input.kind !== 'bumper') {
		for (const candidate of FORMAT_PATTERNS) {
			if (candidate.re.test(haystack)) {
				format = candidate.format;
				narrativeWeight = Math.max(narrativeWeight, candidate.weight);
				break;
			}
		}
		// Longer pieces (> 4m30s) or rich multi-sentence story descriptions carry stronger narrative weight
		const dur = input.durationSeconds ?? 0;
		if (dur >= 270 && format === 'music_video') {
			narrativeWeight = Math.max(narrativeWeight, 0.72);
			if (dur >= 360) format = 'short_film';
		}
		if ((input.description ?? '').trim().length >= 160) {
			narrativeWeight = Math.min(1, narrativeWeight + 0.18);
		}
	}

	const themes: string[] = [];
	for (const [theme, re] of Object.entries(RICH_THEME_PATTERNS)) {
		if (re.test(haystack)) themes.push(theme);
	}
	const moods: string[] = [];
	for (const [mood, re] of Object.entries(RICH_MOOD_PATTERNS)) {
		if (re.test(haystack)) moods.push(mood);
	}
	const seasons: string[] = [];
	for (const [season, re] of Object.entries(SEASON_PATTERNS)) {
		if (re.test(haystack)) seasons.push(season);
	}
	if (seasons.includes('christmas') && !seasons.includes('holiday')) {
		seasons.push('holiday');
	}

	return {
		format,
		narrativeWeight: Math.round(narrativeWeight * 100) / 100,
		themes: [...new Set(themes)].sort(),
		moods: [...new Set(moods)].sort(),
		seasons: [...new Set(seasons)].sort()
	};
}

const STOP_WORDS = new Set([
	'the',
	'and',
	'for',
	'with',
	'from',
	'that',
	'this',
	'into',
	'around',
	'about',
	'show',
	'compilation',
	'mix',
	'set',
	'tonight',
	'build',
	'create',
	'make',
	'some',
	'more',
	'very',
	'your',
	'our',
	'their',
	'companion',
	'videos',
	'video',
	'music'
]);

function tokenizeConcept(text: string): string[] {
	return [...new Set(
		text
			.toLowerCase()
			.replace(/[^a-z0-9]+/gu, ' ')
			.split(/\s+/u)
			.filter((t) => t.length >= 3 && !STOP_WORDS.has(t))
	)];
}

/**
 * Queries and scores the unified contextual catalog across all local & remote sources.
 */
export function queryContextualCatalog(
	store: ContextualCatalogStore,
	query: ContextualQueryInput = {}
): ScoredContextualItem[] {
	const excludeCatalogIds = new Set(query.excludeCatalogIds ?? []);
	const excludeContentDids = new Set(query.excludeContentDids ?? []);
	const qText = (query.q ?? '').trim();
	const tokens = tokenizeConcept(qText);
	const inferred = qText ? extractRichNarrativeFacets({ title: qText, description: qText }) : null;
	const wantedThemes = new Set([...(query.themes ?? []), ...(inferred?.themes ?? [])]);
	const wantedMoods = new Set([...(query.moods ?? []), ...(inferred?.moods ?? [])]);
	const wantedSeasons = new Set([...(query.seasons ?? []), ...(inferred?.seasons ?? [])]);

	const results: ScoredContextualItem[] = [];
	for (const item of store.items) {
		if (item.localCatalogId && excludeCatalogIds.has(item.localCatalogId)) continue;
		if (item.contentDid && excludeContentDids.has(item.contentDid)) continue;

		if (query.availability && query.availability !== 'all') {
			if (query.availability === 'playable_or_pullable') {
				if (item.availability === 'remote_grant_required') continue;
			} else if (item.availability !== query.availability) {
				continue;
			}
		}
		if (query.kind && query.kind !== 'all' && item.kind !== query.kind) continue;
		if (query.format && query.format !== 'all') {
			if (query.format === 'narrative_or_film') {
				if (
					!['short_film', 'narrative', 'trailer', 'documentary', 'spoken_word'].includes(
						item.format
					) &&
					item.narrativeWeight < 0.55
				) {
					continue;
				}
			} else if (item.format !== query.format) {
				continue;
			}
		}
		if (query.sourceName) {
			const needle = query.sourceName.toLowerCase();
			if (!item.sourceNames.some((n) => n.toLowerCase().includes(needle))) continue;
		}
		if (query.energyBand && query.energyBand !== 'all' && item.energyBand !== query.energyBand) {
			continue;
		}
		if (typeof query.bpmMin === 'number' && (item.bpm === null || item.bpm < query.bpmMin)) {
			continue;
		}
		if (typeof query.bpmMax === 'number' && (item.bpm === null || item.bpm > query.bpmMax)) {
			continue;
		}
		if (query.neverAiredOnly && !item.neverAired) continue;
		if (typeof query.restedMinDays === 'number') {
			const isRested =
				item.neverAired ||
				(item.daysSinceLastAired !== null && item.daysSinceLastAired >= query.restedMinDays);
			if (!isRested) continue;
		}
		if (query.favoritesOnly && !item.isFavorite) continue;
		if (
			typeof query.minDurationSeconds === 'number' &&
			(item.durationSeconds === null || item.durationSeconds < query.minDurationSeconds)
		) {
			continue;
		}
		if (
			typeof query.maxDurationSeconds === 'number' &&
			(item.durationSeconds === null || item.durationSeconds > query.maxDurationSeconds)
		) {
			continue;
		}

		// Explicit facet filter checks (when caller passed explicit moods/themes/seasons)
		if (query.moods?.length && !query.moods.some((m) => item.moods.includes(m))) continue;
		if (query.themes?.length && !query.themes.some((t) => item.themes.includes(t))) continue;
		if (query.seasons?.length && !query.seasons.some((s) => item.seasons.includes(s))) continue;

		let score = 20;
		const reasons: string[] = [];

		// Token relevance against unified search text (title + creator + description + SIGNAL bio + tags)
		if (tokens.length > 0) {
			let matchedTokens = 0;
			const titleLower = item.title.toLowerCase();
			for (const tok of tokens) {
				if (titleLower.includes(tok)) {
					score += 14;
					matchedTokens += 1;
				} else if (item.searchText.includes(tok)) {
					score += 8;
					matchedTokens += 1;
				}
			}
			if (matchedTokens > 0) {
				reasons.push(`Concept match (${matchedTokens}/${tokens.length} cues)`);
			}
		}

		// Theme & mood alignment
		const matchedThemes = item.themes.filter((t) => wantedThemes.has(t));
		if (matchedThemes.length > 0) {
			score += Math.min(28, matchedThemes.length * 12);
			reasons.push(`Themes: ${matchedThemes.slice(0, 3).join(', ')}`);
		}
		const matchedMoods = item.moods.filter((m) => wantedMoods.has(m));
		if (matchedMoods.length > 0) {
			score += Math.min(20, matchedMoods.length * 9);
			reasons.push(`Mood: ${matchedMoods.slice(0, 2).join(', ')}`);
		}
		const matchedSeasons = item.seasons.filter((s) => wantedSeasons.has(s));
		if (matchedSeasons.length > 0) {
			score += 14;
			reasons.push(`Seasonal: ${matchedSeasons[0]}`);
		}

		// Narrative / cinema alignment
		if (inferred && inferred.narrativeWeight >= 0.65 && item.narrativeWeight >= 0.55) {
			score += Math.round(item.narrativeWeight * 16);
			reasons.push(item.format === 'short_film' ? 'Short film / cinematic' : 'Narrative arc');
		}

		// Broadcast history freshness & restedness
		if (item.neverAired) {
			score += 12;
			reasons.push('Fresh (never aired)');
		} else if (item.daysSinceLastAired !== null && item.daysSinceLastAired >= 45) {
			score += 9;
			reasons.push(`Rested ${Math.round(item.daysSinceLastAired)}d`);
		} else if (item.daysSinceLastAired !== null && item.daysSinceLastAired < 7) {
			score -= 8;
		}
		if (item.isFavorite) {
			score += 6;
			reasons.push('Curator favorite');
		}
		if (item.isPremiere) {
			score += 8;
			reasons.push('Premiere');
		}

		// Local readiness boost
		if (item.availability === 'local_ready') {
			score += 10;
		} else if (item.availability === 'remote_downloadable') {
			reasons.push('Remote (1-click pull)');
		} else if (item.availability === 'local_pending_approval') {
			reasons.push('Branded locally (pending approval)');
		}

		// If a text query was provided and nothing matched at all (no token, no theme, no mood, no season), skip noise
		if (
			qText &&
			tokens.length > 0 &&
			matchedThemes.length === 0 &&
			matchedMoods.length === 0 &&
			matchedSeasons.length === 0 &&
			!tokens.some((t) => item.searchText.includes(t))
		) {
			continue;
		}

		results.push({
			item,
			score: Math.max(0, Math.min(100, Math.round(score))),
			reasons
		});
	}

	results.sort((a, b) => {
		if (b.score !== a.score) return b.score - a.score;
		const aLocal = a.item.availability === 'local_ready' ? 1 : 0;
		const bLocal = b.item.availability === 'local_ready' ? 1 : 0;
		if (bLocal !== aLocal) return bLocal - aLocal;
		if (a.item.neverAired !== b.item.neverAired) return Number(b.item.neverAired) - Number(a.item.neverAired);
		return a.item.title.localeCompare(b.item.title);
	});

	const limit = Math.max(1, Math.min(200, query.limit ?? 50));
	return results.slice(0, limit);
}

function defaultTitleForArc(arcStyle: ConceptArcStyle, concept: string): string {
	const cleaned = concept.trim().replace(/\s+/gu, ' ');
	if (arcStyle === 'movie_night_preshow') return 'Movie Night Companion I · Cinema Doors & Opening Reel';
	if (arcStyle === 'narrative_feature_companion') return 'Movie Night Companion II · Tales & Visions Showcase';
	if (arcStyle === 'midnight_afterglow') return 'Movie Night Companion III · After-Credits Midnight Drift';
	if (arcStyle === 'premiere_showcase') return 'Fresh Premieres & Unplayed Showcase';
	if (arcStyle === 'high_voltage_peak') return 'Peak Hour · High Voltage Signal';
	return cleaned ? `Concept Draft · ${cleaned.slice(0, 64)}` : 'Concept Compilation Draft';
}

function energyValue(item: ContextualCatalogItem): number {
	if (typeof item.energy === 'number' && Number.isFinite(item.energy)) return item.energy;
	if (item.energyBand === 'high') return 0.85;
	if (item.energyBand === 'upbeat') return 0.68;
	if (item.energyBand === 'mid') return 0.5;
	if (item.energyBand === 'chill') return 0.28;
	if (item.moods.includes('energetic')) return 0.78;
	if (item.moods.includes('chill') || item.moods.includes('dreamy')) return 0.3;
	return 0.52;
}

function sequenceForArc(
	chosen: Array<{ item: ContextualCatalogItem; score: number; reasons: string[] }>,
	arcStyle: ConceptArcStyle
): Array<{
	entry: { item: ContextualCatalogItem; score: number; reasons: string[] };
	beat: DraftedTrackSlot['beat'];
}> {
	if (chosen.length <= 1) {
		return chosen.map((entry) => ({
			entry,
			beat: 'opener' as const
		}));
	}

	const pool = [...chosen];
	const takeBest = (scoreFn: (e: { item: ContextualCatalogItem; score: number }) => number) => {
		let bestIdx = 0;
		let bestVal = -Infinity;
		for (let i = 0; i < pool.length; i += 1) {
			const v = scoreFn(pool[i]!);
			if (v > bestVal) {
				bestVal = v;
				bestIdx = i;
			}
		}
		return pool.splice(bestIdx, 1)[0]!;
	};

	// 1. Pick the opener based on arc style
	const opener = takeBest(({ item, score }) => {
		const e = energyValue(item);
		let s = score * 0.4;
		if (arcStyle === 'movie_night_preshow') {
			if (item.format === 'trailer' || item.moods.includes('cinematic')) s += 35;
			s += (1 - Math.abs(e - 0.55)) * 20;
		} else if (arcStyle === 'narrative_feature_companion') {
			if (item.narrativeWeight >= 0.7 || item.format === 'short_film') s += 25;
			s += (1 - Math.abs(e - 0.5)) * 18;
		} else if (arcStyle === 'midnight_afterglow') {
			s += (1 - e) * 28;
		} else {
			s += (1 - Math.abs(e - 0.65)) * 22;
		}
		if (item.openingCadence === 'cold_open' || item.openingCadence === 'ambient_build') s += 8;
		return s;
	});

	// 2. Pick the closer based on arc style
	const closer = takeBest(({ item, score }) => {
		const e = energyValue(item);
		let s = score * 0.35;
		if (item.endingCadence === 'soft_fade' || item.endingCadence === 'dramatic_tail') s += 16;
		if (arcStyle === 'midnight_afterglow' || arcStyle === 'narrative_feature_companion') {
			s += (1 - e) * 24;
			if (item.moods.includes('dreamy') || item.moods.includes('cinematic')) s += 14;
		} else if (arcStyle === 'movie_night_preshow') {
			// Pre-show ends with hype/anticipation right before the main feature!
			s += e * 24;
			if (item.moods.includes('cinematic') || item.moods.includes('dramatic')) s += 14;
		} else {
			s += (1 - Math.abs(e - 0.55)) * 18;
		}
		return s;
	});

	// 3. Order the middle to trace the target energy/narrative arc while avoiding back-to-back same artist
	pool.sort((a, b) => {
		const ea = energyValue(a.item);
		const eb = energyValue(b.item);
		if (arcStyle === 'midnight_afterglow') {
			// Gentle descent into hypnotic calm
			return eb - ea;
		}
		if (arcStyle === 'movie_night_preshow' || arcStyle === 'high_voltage_peak') {
			// Rising anticipation
			return ea - eb;
		}
		// Narrative / balanced: build up toward centerpiece around 65% mark
		return ea - eb;
	});

	// Re-arrange middle for rise-then-settle wave on narrative/balanced arcs
	let middle = pool;
	if (
		(arcStyle === 'narrative_feature_companion' || arcStyle === 'balanced_journey') &&
		middle.length >= 4
	) {
		const ascending: typeof middle = [];
		const descending: typeof middle = [];
		middle.forEach((entry, idx) => {
			if (idx % 3 === 2) descending.unshift(entry);
			else ascending.push(entry);
		});
		middle = [...ascending, ...descending];
	}

	// Enforce artist separation across adjacent slots where possible
	const ordered = [opener, ...middle, closer];
	for (let i = 1; i < ordered.length - 1; i += 1) {
		const prevArtist = ordered[i - 1]!.item.creatorName.trim().toLowerCase();
		const curArtist = ordered[i]!.item.creatorName.trim().toLowerCase();
		if (prevArtist && curArtist === prevArtist) {
			const swapIdx = ordered.findIndex(
				(cand, j) =>
					j > i &&
					j < ordered.length - 1 &&
					cand.item.creatorName.trim().toLowerCase() !== prevArtist
			);
			if (swapIdx > 0) {
				[ordered[i], ordered[swapIdx]] = [ordered[swapIdx]!, ordered[i]!];
			}
		}
	}

	return ordered.map((entry, idx) => {
		let beat: DraftedTrackSlot['beat'] = 'build';
		if (idx === 0) beat = 'opener';
		else if (idx === ordered.length - 1) beat = 'closer';
		else if (idx === Math.floor(ordered.length * 0.55)) beat = 'centerpiece';
		else if (idx >= Math.floor(ordered.length * 0.72)) beat = 'climax';
		else if (idx % 2 === 0) beat = 'contrast';
		return { entry, beat };
	});
}

function buildTrackRationale(
	item: ContextualCatalogItem,
	beat: DraftedTrackSlot['beat'],
	reasons: string[]
): string {
	const beatLabel: Record<DraftedTrackSlot['beat'], string> = {
		opener: 'Opener',
		build: 'Momentum build',
		centerpiece: 'Narrative centerpiece',
		contrast: 'Texture shift',
		climax: 'Peak climax',
		closer: 'Closing landing'
	};
	const parts: string[] = [beatLabel[beat]];
	if (item.format === 'short_film') parts.push('Short film');
	else if (item.format === 'narrative') parts.push('Story-driven');
	else if (item.format === 'trailer') parts.push('Cinema trailer');
	for (const r of reasons) {
		if (!parts.some((p) => p.toLowerCase() === r.toLowerCase()) && parts.length < 4) {
			parts.push(r);
		}
	}
	if (item.energyBand && parts.length < 4) {
		parts.push(`${item.energyBand} energy`);
	}
	return parts.join(' · ');
}

const EXPLICIT_RANK: Record<ExplicitLevel, number> = {
	clean: 0,
	mild: 1,
	viewer_discretion: 2
};

/**
 * Pure Source-Pool & Guardrail Evaluator shared by the Compilation Builder UI,
 * Co-Drive MCP tools, and the Concept Drafting Engine.
 * Evaluates every clip against live playability, approval, source filters, date
 * windows, deep-analysis readiness, safety/explicit gates, and editorial exclusions.
 */
export function evaluateBuilderPool(
	store: ContextualCatalogStore,
	req: Partial<ConceptDraftRequest> = {}
): BuilderPoolEvaluation {
	const onlyPlayableOnDisk = req.onlyPlayableOnDisk !== false;
	const requireApproved = req.requireApproved !== false;
	const requireDeepAnalyzed = req.requireDeepAnalyzed === true;
	const sourceIds =
		Array.isArray(req.sourceIds) && req.sourceIds.length > 0
			? new Set(req.sourceIds.map((s) => s.trim()).filter(Boolean))
			: null;
	const uploadedAfterMs =
		typeof req.uploadedAfter === 'string' && req.uploadedAfter.trim()
			? Date.parse(
					/^\d{4}-\d{2}-\d{2}$/u.test(req.uploadedAfter.trim())
						? `${req.uploadedAfter.trim()}T00:00:00.000Z`
						: req.uploadedAfter.trim()
				)
			: Number.NaN;
	const uploadedBeforeMs =
		typeof req.uploadedBefore === 'string' && req.uploadedBefore.trim()
			? Date.parse(
					/^\d{4}-\d{2}-\d{2}$/u.test(req.uploadedBefore.trim())
						? `${req.uploadedBefore.trim()}T23:59:59.999Z`
						: req.uploadedBefore.trim()
				)
			: Number.NaN;
	const explicitMax = req.explicitMax ?? 'all';
	const excludeTrailers = req.excludeTrailers === true;
	const excludeMoods = new Set((req.excludeMoods ?? []).map((m) => m.trim().toLowerCase()).filter(Boolean));
	const excludeTags = new Set((req.excludeTags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean));
	const excludeCreators = new Set(
		[...(req.excludeCreators ?? []), ...(req.excludeArtists ?? [])]
			.map((a) => a.trim().toLowerCase())
			.filter(Boolean)
	);
	const excludeIds = new Set(req.excludeCatalogIds ?? []);
	const excludeDids = new Set(req.excludeContentDids ?? []);
	const excludeTitles = new Set((req.excludeTitles ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean));

	const excludedCounts: Record<string, number> = {};
	const excludedSample: BuilderPoolExcludedSample[] = [];
	const recordExcluded = (item: ContextualCatalogItem, reason: string, detail: string) => {
		excludedCounts[reason] = (excludedCounts[reason] ?? 0) + 1;
		if (excludedSample.length < 60) {
			excludedSample.push({
				key: item.key,
				localCatalogId: item.localCatalogId,
				title: item.title,
				creatorName: item.creatorName,
				reason,
				detail
			});
		}
	};

	const sourceMap = new Map<
		string,
		{ sourceId: string; sourceName: string; total: number; playableOnDisk: number; deepAnalyzed: number }
	>();
	for (const s of store.sources ?? []) {
		sourceMap.set(s.sourceId, {
			sourceId: s.sourceId,
			sourceName: s.sourceName,
			total: 0,
			playableOnDisk: 0,
			deepAnalyzed: 0
		});
	}

	const eligible: ContextualCatalogItem[] = [];
	const remoteEligible: ContextualCatalogItem[] = [];

	for (const item of store.items) {
		if (item.kind !== 'clip') continue;

		// Track per-source clip stats before filtering
		for (let i = 0; i < item.sourceIds.length; i += 1) {
			const sid = item.sourceIds[i]!;
			const sname = item.sourceNames[i] ?? item.primarySourceName ?? sid;
			let bucket = sourceMap.get(sid);
			if (!bucket) {
				bucket = { sourceId: sid, sourceName: sname, total: 0, playableOnDisk: 0, deepAnalyzed: 0 };
				sourceMap.set(sid, bucket);
			}
			bucket.total += 1;
			if (item.playableOnDisk === true || (item.playableOnDisk === undefined && item.availability === 'local_ready')) {
				bucket.playableOnDisk += 1;
			}
			if (item.deepAnalyzed) bucket.deepAnalyzed += 1;
		}

		// 1. Universal hard safety & exclusion rules (apply to both local and remote)
		if (item.safetyStatus === 'blocked') {
			recordExcluded(item, 'blocked_safety', 'Blocked by QC safety scan');
			continue;
		}
		if (item.reviewDecision === 'held') {
			recordExcluded(item, 'not_approved', 'Marked held in Brand & Label');
			continue;
		}
		if (item.reviewDecision === 'needs_correction') {
			recordExcluded(item, 'not_approved', 'Needs correction in Brand & Label');
			continue;
		}
		if (item.localCatalogId && excludeIds.has(item.localCatalogId)) {
			recordExcluded(item, 'excluded_existing_show', 'Already used in excluded compilation');
			continue;
		}
		if (item.contentDid && excludeDids.has(item.contentDid)) {
			recordExcluded(item, 'excluded_existing_show', 'Content DID already used in excluded compilation');
			continue;
		}
		if (excludeTitles.has(item.title.trim().toLowerCase())) {
			recordExcluded(item, 'excluded_existing_show', 'Title excluded');
			continue;
		}
		const creatorLower = item.creatorName.trim().toLowerCase();
		if (
			excludeCreators.size > 0 &&
			[...excludeCreators].some((ex) => {
				if (creatorLower === ex) return true;
				const escaped = ex.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
				return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'u').test(creatorLower);
			})
		) {
			recordExcluded(item, 'excluded_creator', `Matches excluded creator (${item.creatorName})`);
			continue;
		}
		if (excludeTrailers && item.format === 'trailer') {
			recordExcluded(item, 'trailer_excluded', 'Trailers excluded by builder rule');
			continue;
		}
		if (explicitMax !== 'all' && item.explicitFlag) {
			const maxRank = EXPLICIT_RANK[explicitMax];
			const itemRank = EXPLICIT_RANK[item.explicitFlag] ?? 0;
			if (itemRank > maxRank) {
				recordExcluded(
					item,
					'explicit_filtered',
					`Deep analysis flagged ${item.explicitFlag} (max allowed: ${explicitMax})`
				);
				continue;
			}
		}
		if (excludeMoods.size > 0 && item.moods.some((m) => excludeMoods.has(m.toLowerCase()))) {
			const hit = item.moods.find((m) => excludeMoods.has(m.toLowerCase()));
			recordExcluded(item, 'excluded_mood_or_tag', `Excluded mood: ${hit}`);
			continue;
		}
		if (excludeTags.size > 0) {
			const allTags = [...item.tags, ...item.themes, ...(item.editorialTags ?? [])];
			const hit = allTags.find((t) => excludeTags.has(t.toLowerCase()));
			if (hit) {
				recordExcluded(item, 'excluded_mood_or_tag', `Excluded tag/theme: ${hit}`);
				continue;
			}
		}
		if (sourceIds) {
			const matchesSource =
				item.sourceIds.some((sid) => sourceIds.has(sid)) ||
				item.sourceNames.some((sn) => sourceIds.has(sn));
			if (!matchesSource) {
				recordExcluded(item, 'source_filtered', `Source not selected (${item.primarySourceName})`);
				continue;
			}
		}
		if (Number.isFinite(uploadedAfterMs) || Number.isFinite(uploadedBeforeMs)) {
			const upMs = item.uploadedAt ? Date.parse(item.uploadedAt) : Number.NaN;
			if (!Number.isFinite(upMs)) {
				recordExcluded(item, 'date_window_filtered', 'No upload timestamp');
				continue;
			}
			if (Number.isFinite(uploadedAfterMs) && upMs < uploadedAfterMs) {
				recordExcluded(item, 'date_window_filtered', `Uploaded ${item.uploadedAt?.slice(0, 10)} (before window)`);
				continue;
			}
			if (Number.isFinite(uploadedBeforeMs) && upMs > uploadedBeforeMs) {
				recordExcluded(item, 'date_window_filtered', `Uploaded ${item.uploadedAt?.slice(0, 10)} (after window)`);
				continue;
			}
		}
		if (
			typeof req.minDurationSeconds === 'number' &&
			item.durationSeconds !== null &&
			item.durationSeconds < req.minDurationSeconds
		) {
			recordExcluded(item, 'duration_out_of_range', `Shorter than ${req.minDurationSeconds}s`);
			continue;
		}
		if (
			typeof req.maxDurationSeconds === 'number' &&
			item.durationSeconds !== null &&
			item.durationSeconds > req.maxDurationSeconds
		) {
			recordExcluded(item, 'duration_out_of_range', `Longer than ${req.maxDurationSeconds}s`);
			continue;
		}

		// 2. Split local playable candidates vs remote downloadable candidates
		const isPlayableLocal =
			Boolean(item.localCatalogId) &&
			(!onlyPlayableOnDisk || item.playableOnDisk !== false) &&
			(item.availability === 'local_ready' || !requireApproved);

		if (isPlayableLocal) {
			if (requireApproved && item.reviewDecision && item.reviewDecision !== 'approved') {
				recordExcluded(item, 'not_approved', `Review decision is ${item.reviewDecision}`);
				continue;
			}
			if (requireDeepAnalyzed && !item.deepAnalyzed) {
				recordExcluded(item, 'not_deep_analyzed', 'Awaiting Whisper + Visual v2 deep analysis');
				continue;
			}
			eligible.push(item);
		} else {
			if (onlyPlayableOnDisk && item.playableOnDisk === false && item.localCatalogId) {
				recordExcluded(
					item,
					'offline_or_unplayable',
					item.unplayableReason ? `Offline/unplayable (${item.unplayableReason})` : 'File missing on disk'
				);
			} else if (onlyPlayableOnDisk) {
				recordExcluded(
					item,
					item.availability === 'local_pending_approval' ? 'not_approved' : 'offline_or_unplayable',
					item.availability === 'local_pending_approval'
						? 'Pending Brand & Label approval'
						: `Remote only (${item.primarySourceName})`
				);
			}
			if (
				item.availability === 'remote_downloadable' ||
				item.availability === 'local_pending_approval'
			) {
				remoteEligible.push(item);
			}
		}
	}

	const deepAnalyzed = eligible.filter((i) => i.deepAnalyzed).length;
	const withTranscript = eligible.filter((i) => i.hasTranscript).length;
	const withVisualV2 = eligible.filter((i) => (i.visualAnalysisVersion ?? 0) >= 2).length;
	const withContactSheet = eligible.filter((i) => i.hasContactSheet).length;
	const missingDeepKeys = eligible.filter((i) => !i.deepAnalyzed).map((i) => i.key);

	return {
		eligible,
		remoteEligible,
		excludedCounts,
		excludedSample,
		deepCoverage: {
			totalEligible: eligible.length,
			deepAnalyzed,
			withTranscript,
			withVisualV2,
			withContactSheet,
			missingDeepKeys
		},
		sourcesBreakdown: [...sourceMap.values()].sort((a, b) => b.playableOnDisk - a.playableOnDisk || b.total - a.total)
	};
}

/**
 * Pure Concept-to-Compilation Drafting Engine.
 * Evaluates contextual catalog facets, narrative structure, energy/BPM arcs,
 * and historical broadcast play records to propose a sequenced compilation draft
 * plus optional remote-downloadable gems.
 */
export function draftCompilationFromConcept(
	store: ContextualCatalogStore,
	req: ConceptDraftRequest
): ConceptDraftProposal {
	const arcStyle: ConceptArcStyle = req.arcStyle ?? 'balanced_journey';
	const targetMinutes = Math.max(10, Math.min(120, Math.round(req.targetMinutes ?? 30)));
	const targetSeconds = targetMinutes * 60;
	const preferFresh = req.preferFresh !== false;
	const restedMinDays = Math.max(7, req.restedMinDays ?? 30);
	const maxPerArtist = Math.max(1, Math.min(3, req.maxPerArtist ?? 1));
	const excludeIds = new Set(req.excludeCatalogIds ?? []);
	const excludeDids = new Set(req.excludeContentDids ?? []);
	const excludeTitles = new Set((req.excludeTitles ?? []).map((t) => t.trim().toLowerCase()));
	const excludeArtists = new Set((req.excludeArtists ?? []).map((a) => a.trim().toLowerCase()));

	const conceptText = req.concept.trim();
	const inferred = extractRichNarrativeFacets({ title: conceptText, description: conceptText });
	const tokens = tokenizeConcept(conceptText);
	const wantedThemes = new Set([...(req.preferredThemes ?? []), ...inferred.themes]);
	const wantedMoods = new Set([...(req.preferredMoods ?? []), ...inferred.moods]);
	const wantedFormats = new Set<NarrativeFormat>(req.preferredFormats ?? []);

	const scoreCandidate = (item: ContextualCatalogItem): { score: number; reasons: string[] } => {
		let score = 25;
		const reasons: string[] = [];

		// 1. Concept keyword & semantic theme/mood matching
		let tokenHits = 0;
		const titleLower = item.title.toLowerCase();
		for (const tok of tokens) {
			if (titleLower.includes(tok)) {
				score += 12;
				tokenHits += 1;
			} else if (item.searchText.includes(tok)) {
				score += 7;
				tokenHits += 1;
			}
		}
		if (tokenHits > 0) reasons.push(`Fits concept (${tokenHits} keyword hits)`);

		const matchedThemes = item.themes.filter((t) => wantedThemes.has(t));
		if (matchedThemes.length > 0) {
			score += Math.min(28, matchedThemes.length * 11);
			reasons.push(matchedThemes.slice(0, 2).join(' + ').replace(/_/gu, ' '));
		}
		const matchedMoods = item.moods.filter((m) => wantedMoods.has(m));
		if (matchedMoods.length > 0) {
			score += Math.min(18, matchedMoods.length * 8);
			reasons.push(`${matchedMoods[0]} tone`);
		}
		if (wantedFormats.size > 0 && wantedFormats.has(item.format)) {
			score += 16;
		}

		// 2. Arc-style preferences (including measured visual cinematography when available)
		const e = energyValue(item);
		if (arcStyle === 'movie_night_preshow') {
			if (item.format === 'trailer' || item.moods.includes('cinematic')) score += 16;
			if (item.themes.some((t) => ['cyberpunk', 'sci_fi', 'cosmic', 'retro_synth', 'mythic'].includes(t))) {
				score += 12;
			}
			if (item.visualPacing === 'kinetic' || item.visualPacing === 'measured') {
				score += 7;
				reasons.push(`${item.visualPacing} visual pacing`);
			}
			if (
				item.dominantPalette === 'cool_cyan' ||
				item.dominantPalette === 'neon_magenta' ||
				item.colorSaturation === 'neon_vivid' ||
				item.colorSaturation === 'rich'
			) {
				score += 6;
			}
		} else if (arcStyle === 'narrative_feature_companion') {
			score += Math.round(item.narrativeWeight * 24);
			if (['short_film', 'narrative', 'spoken_word', 'documentary'].includes(item.format)) {
				score += 14;
			}
			if (item.themes.some((t) => ['horror_mythos', 'mythic', 'noir', 'surreal', 'apocalyptic', 'fantasy', 'sci_fi'].includes(t))) {
				score += 12;
			}
			if (item.visualPacing === 'contemplative' || item.visualPacing === 'measured') {
				score += 7;
				reasons.push(`${item.visualPacing} cinema pacing`);
			}
			if (item.speechVsMusicHint === 'spoken_narrative') {
				score += 8;
				reasons.push('Narrative voice');
			}
		} else if (arcStyle === 'midnight_afterglow') {
			if (e <= 0.52) score += 16;
			if (item.moods.some((m) => ['dreamy', 'chill', 'dark', 'cinematic'].includes(m))) score += 14;
			if (item.themes.some((t) => ['cosmic', 'noir', 'surreal', 'soul_ballad', 'retro_synth'].includes(t))) {
				score += 12;
			}
			if (item.visualTone === 'noir_dark' || item.visualTone === 'moody_twilight') {
				score += 9;
				reasons.push(item.visualTone.replace(/_/gu, ' '));
			}
			if (item.visualPacing === 'contemplative' || item.visualPacing === 'measured') {
				score += 6;
			}
		} else if (arcStyle === 'premiere_showcase') {
			if (item.neverAired) score += 22;
			if (item.isPremiere) score += 16;
		} else if (arcStyle === 'high_voltage_peak') {
			if (e >= 0.65) score += 18;
			if (item.themes.some((t) => ['club_electronic', 'rock_rebel', 'hip_hop'].includes(t))) score += 10;
			if (item.visualPacing === 'kinetic' || item.visualPacing === 'frenetic') score += 8;
		}
		if ((item.visualAnalysisVersion ?? 0) >= 2) {
			score += 3;
		}
		if (item.deepAnalyzed) {
			score += 4;
			reasons.push('Deep analyzed');
		}
		if (item.oneLinePitch && tokens.some((tok) => item.oneLinePitch!.toLowerCase().includes(tok))) {
			score += 8;
		}
		if (
			item.transcriptSnippet &&
			tokens.some((tok) => item.transcriptSnippet!.toLowerCase().includes(tok))
		) {
			score += 10;
			reasons.push('Lyric match');
		}
		if (item.lyricalThemes?.some((lt) => wantedThemes.has(lt.toLowerCase()))) {
			score += 8;
		}
		if (
			(wantedThemes.has('holiday') || inferred.seasons.includes('holiday')) &&
			item.idealShowSlots?.includes('holiday_special')
		) {
			score += 10;
			reasons.push('Holiday slot match');
		}

		// 3. Play-history freshness & restedness
		if (preferFresh) {
			if (item.neverAired) {
				score += 16;
				reasons.push('Never aired');
			} else if (item.daysSinceLastAired !== null && item.daysSinceLastAired >= restedMinDays) {
				score += 12;
				reasons.push(`Rested ${Math.round(item.daysSinceLastAired)}d`);
			} else if (item.airingCount >= 3) {
				score -= Math.min(18, item.airingCount * 4);
			} else if (item.daysSinceLastAired !== null && item.daysSinceLastAired < 7) {
				score -= 10;
			}
		}
		if (item.isFavorite) {
			score += 6;
			reasons.push('Favorite');
		}
		if (item.safetyStatus === 'blocked') {
			score -= 80;
		}

		return { score: Math.max(0, Math.min(100, Math.round(score))), reasons };
	};

	const poolEval = evaluateBuilderPool(store, req);
	const mustInclude = new Set((req.mustIncludeIds ?? []).map((id) => id.trim()).filter(Boolean));

	const matchesMustInclude = (item: ContextualCatalogItem): boolean =>
		Boolean(
			mustInclude.has(item.key) ||
				(item.localCatalogId && mustInclude.has(item.localCatalogId)) ||
				(item.contentDid && mustInclude.has(item.contentDid))
		);

	const localPool = poolEval.eligible
		.filter((item) => Boolean(item.localCatalogId))
		.map((item) => ({ item, ...scoreCandidate(item) }))
		.sort((a, b) => {
			const aPinned = matchesMustInclude(a.item) ? 1 : 0;
			const bPinned = matchesMustInclude(b.item) ? 1 : 0;
			if (bPinned !== aPinned) return bPinned - aPinned;
			if (b.score !== a.score) return b.score - a.score;
			if (a.item.neverAired !== b.item.neverAired) return Number(b.item.neverAired) - Number(a.item.neverAired);
			return a.item.title.localeCompare(b.item.title);
		});

	// Greedily pick diverse local clips to land near targetSeconds (within 92%..108%)
	const picked: typeof localPool = [];
	const artistCounts = new Map<string, number>();
	const pickedTitleKeys = new Set<string>();
	let accumulatedSeconds = 0;

	const addPicked = (candidate: (typeof localPool)[number]) => {
		if (picked.includes(candidate)) return;
		const titleKey = candidate.item.title.trim().toLowerCase();
		if (pickedTitleKeys.has(titleKey)) return;
		const dur =
			candidate.item.durationSeconds && candidate.item.durationSeconds > 0
				? candidate.item.durationSeconds
				: 180;
		picked.push(candidate);
		pickedTitleKeys.add(titleKey);
		const artistKey = candidate.item.creatorName.trim().toLowerCase() || 'unknown';
		artistCounts.set(artistKey, (artistCounts.get(artistKey) ?? 0) + 1);
		accumulatedSeconds += dur;
	};

	// 1. Honor pinned mustIncludeIds first
	if (mustInclude.size > 0) {
		for (const candidate of localPool) {
			if (matchesMustInclude(candidate.item)) {
				addPicked(candidate);
			}
		}
	}

	// 2. Honor required format quotas (e.g. `{ short_film: 1 }` guarantees a holiday short film/episode)
	if (req.requiredFormats) {
		for (const [fmt, neededCount] of Object.entries(req.requiredFormats)) {
			const targetCount = Number(neededCount ?? 0);
			if (!Number.isFinite(targetCount) || targetCount <= 0) continue;
			let have = picked.filter((p) => p.item.format === fmt).length;
			for (const candidate of localPool) {
				if (have >= targetCount) break;
				if (picked.includes(candidate)) continue;
				if (candidate.item.format !== fmt) continue;
				const titleKey = candidate.item.title.trim().toLowerCase();
				if (pickedTitleKeys.has(titleKey)) continue;
				addPicked(candidate);
				have += 1;
			}
		}
	}

	const tryPick = (passMaxPerArtist: number) => {
		for (const candidate of localPool) {
			if (accumulatedSeconds >= targetSeconds * 0.96) break;
			if (picked.includes(candidate)) continue;
			const dur = candidate.item.durationSeconds && candidate.item.durationSeconds > 0
				? candidate.item.durationSeconds
				: 180;
			// Don't overshoot by more than 4.5 minutes unless we still have < 60% filled
			if (accumulatedSeconds > targetSeconds * 0.6 && accumulatedSeconds + dur > targetSeconds + 270) {
				continue;
			}
			const titleKey = candidate.item.title.trim().toLowerCase();
			if (pickedTitleKeys.has(titleKey)) continue;
			const artistKey = candidate.item.creatorName.trim().toLowerCase() || 'unknown';
			if ((artistCounts.get(artistKey) ?? 0) >= passMaxPerArtist) continue;

			addPicked(candidate);
		}
	};

	tryPick(maxPerArtist);
	if (accumulatedSeconds < targetSeconds * 0.78 && maxPerArtist < 2) {
		tryPick(2);
	}

	const sequenced = sequenceForArc(picked, arcStyle);
	const rationaleByClipId: Record<string, string> = {};
	const slots: DraftedTrackSlot[] = sequenced.map(({ entry, beat }, idx) => {
		const dur =
			entry.item.durationSeconds && entry.item.durationSeconds > 0
				? entry.item.durationSeconds
				: 180;
		const rationale = buildTrackRationale(entry.item, beat, entry.reasons);
		rationaleByClipId[entry.item.localCatalogId!] = rationale;
		return {
			slot: idx + 1,
			beat,
			localCatalogId: entry.item.localCatalogId!,
			contentDid: entry.item.contentDid,
			title: entry.item.title,
			creatorName: entry.item.creatorName,
			durationSeconds: dur,
			format: entry.item.format,
			energyBand: entry.item.energyBand,
			bpm: entry.item.bpm,
			integratedLufs: entry.item.integratedLufs ?? null,
			visualTone: entry.item.visualTone ?? null,
			visualPacing: entry.item.visualPacing ?? null,
			dominantPalette: entry.item.dominantPalette ?? null,
			airingCount: entry.item.airingCount,
			neverAired: entry.item.neverAired,
			daysSinceLastAired: entry.item.daysSinceLastAired,
			score: entry.score,
			rationale
		};
	});

	// Surface standout remote-only gems (downloadable or pending local approval) that match the concept
	const maxRemote = Math.max(0, Math.min(10, req.maxRemoteRecommendations ?? 4));
	const remoteRecommendations =
		req.includeRemoteCandidates !== false && maxRemote > 0
			? poolEval.remoteEligible
					.filter(
						(item) =>
							Boolean(item.contentDid) &&
							!pickedTitleKeys.has(item.title.trim().toLowerCase())
					)
					.map((item) => ({ item, ...scoreCandidate(item) }))
					.filter((c) => c.score >= 42)
					.sort((a, b) => b.score - a.score)
					.slice(0, maxRemote)
					.map(({ item, score, reasons }) => ({
						contentDid: item.contentDid!,
						mediaDid: item.mediaDid ?? undefined,
						title: item.title,
						creatorName: item.creatorName,
						sourceBaseUrl: item.primarySourceBaseUrl ?? undefined,
						sourceName: item.primarySourceName,
						sourceType:
							item.primarySourceType === 'ocmeco'
								? ('ocmeco' as const)
								: ('showrunner' as const),
						kind: (item.remoteStatus === 'branded_approved' ? 'branded' : 'original') as
							| 'branded'
							| 'original',
						durationSeconds: item.durationSeconds ?? undefined,
						rationale: reasons.slice(0, 3).join(' · ') || 'Strong remote concept match',
						score,
						reasons,
						availability: item.availability
					}))
			: [];

	const estimatedSeconds = Math.round(slots.reduce((acc, s) => acc + s.durationSeconds, 0));
	const energies = picked
		.map((p) => p.item.energy)
		.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
	const bpms = picked
		.map((p) => p.item.bpm)
		.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));

	const uniqueArtists = new Set(slots.map((s) => s.creatorName.trim().toLowerCase())).size;
	const neverAiredCount = slots.filter((s) => s.neverAired).length;
	const restedCount = slots.filter(
		(s) => !s.neverAired && s.daysSinceLastAired !== null && s.daysSinceLastAired >= restedMinDays
	).length;
	const narrativeCount = slots.filter((s) =>
		['short_film', 'narrative', 'trailer', 'documentary', 'spoken_word'].includes(s.format)
	).length;

	const title = req.title?.trim() || defaultTitleForArc(arcStyle, conceptText);
	const curatorialNotes = [
		`${slots.length} tracks (${Math.round(estimatedSeconds / 60)}m ${estimatedSeconds % 60}s) across ${uniqueArtists} unique creators`,
		`${neverAiredCount} never-aired, ${restedCount} rested (${restedMinDays}d+)`,
		narrativeCount > 0 ? `${narrativeCount} narrative/cinematic pieces` : null,
		remoteRecommendations.length > 0
			? `${remoteRecommendations.length} remote gem(s) staged for 1-click pull`
			: null
	]
		.filter(Boolean)
		.join(' · ');

	return {
		title,
		concept: {
			brief: conceptText,
			role: req.role?.trim() || arcStyle,
			arcStyle,
			companionGroup: req.companionGroup?.trim() || undefined,
			curatorialNotes,
			rationaleByClipId,
			remotePending: remoteRecommendations.map((r) => ({
				contentDid: r.contentDid,
				...(r.mediaDid ? { mediaDid: r.mediaDid } : {}),
				title: r.title,
				creatorName: r.creatorName,
				...(r.sourceBaseUrl ? { sourceBaseUrl: r.sourceBaseUrl } : {}),
				...(r.sourceName ? { sourceName: r.sourceName } : {}),
				...(r.sourceType ? { sourceType: r.sourceType } : {}),
				...(r.kind ? { kind: r.kind } : {}),
				...(r.durationSeconds ? { durationSeconds: r.durationSeconds } : {}),
				...(r.rationale ? { rationale: r.rationale } : {})
			})),
			draftedBy: req.draftedBy || 'Concept Architect',
			draftedAt: new Date().toISOString()
		},
		targetMinutes,
		estimatedMinutes: Math.round((estimatedSeconds / 60) * 10) / 10,
		estimatedSeconds,
		arcStyle,
		slots,
		remoteRecommendations,
		stats: {
			trackCount: slots.length,
			uniqueArtists,
			neverAiredCount,
			restedCount,
			narrativeCount,
			averageEnergy:
				energies.length > 0
					? Math.round((energies.reduce((a, b) => a + b, 0) / energies.length) * 100) / 100
					: null,
			averageBpm:
				bpms.length > 0 ? Math.round(bpms.reduce((a, b) => a + b, 0) / bpms.length) : null,
			candidatePoolSize: localPool.length
		}
	};
}
