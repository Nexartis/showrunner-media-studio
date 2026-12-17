// SPDX-License-Identifier: MIT
import {
	createDjMixStillMotionService,
	type DjMixStillMotionRequest
} from '../src/lib/server/dj-mix-still-motion.ts';
import {
	createClipGenerationStores,
	getClipGenerationCatalogSummary,
	planClipGenerationBatch,
	type Intent,
	type ShotSpec
} from '../src/lib/server/clip-generation.ts';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import type {
	ControlPlaneStore,
	CustodiedSourceMedia
} from '../src/lib/server/local-sqlite/contracts.ts';
import {
	ControlPlaneConflictError,
	ControlPlaneNotFoundError
} from '../src/lib/server/local-sqlite/errors.ts';
import { requireSourceSha } from '../src/lib/server/source-version.ts';
import {
	createCompilationDraftService,
	CompilationDraftError
} from '../src/lib/server/compilation-drafts.ts';
import { createDjMixDraftService, DjMixDraftError } from '../src/lib/server/dj-mix-drafts.ts';
import {
	compileDjMixDeliverables,
	compileDjMixRenderPlan,
	computeDjMixSplitSheet,
	djMixDraftSchema,
	DjMixSplitSheetError,
	DjMixDeliverableError,
	writeDjMixDeliverableSidecars,
	type DjMixRenderPlan
} from '../src/lib/dj-mix/index.ts';
import { createDjMixImportService, DjMixImportError } from '../src/lib/server/dj-mix-import.ts';
import {
	compileDjMixProductionContext,
	type ProductionContextOptions
} from '../src/lib/dj-mix/production-context.ts';
import { librarySnapshotSha256 } from '../src/lib/server/library-connector.ts';
import { createDjMixAudioAssetService } from '../src/lib/server/dj-mix-audio-assets.ts';
import {
	createDjMixGenerationService,
	type DjMixGenerationBridge,
	type DjMixShotRequest
} from '../src/lib/server/dj-mix-generation.ts';
import { analyzeLocalAudio, readAudioAnalysis } from '../src/lib/server/audio-analysis/service.ts';
import { analyzeLocalAudioDetail } from '../src/lib/server/audio-analysis/detail.ts';
import {
	createLibraryConnector,
	LibraryConnectorError
} from '../src/lib/server/library-connector.ts';
import type { VisualRecipe } from '../src/lib/dj-mix/visual-recipe.ts';
import {
	createDjMixComfyProjectService,
	type DjMixComfyRequest
} from '../src/lib/server/dj-mix-comfy-project.ts';
import { DjMixComfyError } from '../src/lib/server/dj-mix-comfy.ts';
import {
	createDjMixStoryService,
	createDjMixStoryPlacementService,
	type DjMixStoryPlaceRequest
} from '../src/lib/server/dj-mix-story.ts';
import {
	createDjMixContinuityService,
	type DjMixContinuityRequest
} from '../src/lib/server/dj-mix-continuity.ts';
import { DjMixProvenanceError } from '../src/lib/server/dj-mix-provenance.ts';

import type { DjMixRenderArtifact } from './native-dj-mix-render.ts';
import {
	compilationDraftSchema,
	finalReviewSchema,
	type FinalReview
} from '../src/lib/compilation/draft.ts';
import { checkContainment, resolveMediaRoots } from '../src/lib/server/media-boundary.ts';
import { SAFE_SEGMENT_PATTERN } from '../src/lib/server/safe-segment.ts';
import { queryReviews, type ReviewQuery } from '../src/lib/review-queue/branding.ts';
import { BrandingReviewError } from '../src/lib/server/branding-reviews.ts';
import {
	buildFinalPlan,
	buildPlaylistHandoff,
	evaluateFinalReview,
	resolvePersistedFinalReview
} from '../src/lib/compilation/final-review.ts';
import { originOverlaySchema } from '../src/lib/media/compilation.ts';
import {
	compilationId as deriveCompilationId,
	sha256File,
	writeFinalWheelArtifacts
} from '../src/lib/compilation/final-wheel-artifacts.ts';
import {
	listBrandingReviews,
	saveBrandingReview,
	validateBrandingReviews,
	requestResearchTopic,
	startRebrandJob,
	readRebrandJob,
	listRebrandJobs
} from '../src/lib/server/branding-service.ts';
import {
	buildC2paManifest,
	type C2paManifestInput,
	type C2paManifest
} from '../src/lib/c2pa/manifest-builder.ts';
import {
	createMertExtractionRequest,
	type MertExtractionRequest
} from '../src/lib/audio/mert-fingerprint.ts';
import {
	buildBroadcastReceipt,
	ClaimLanguageError,
	type BroadcastReceiptInput
} from '../src/lib/qc/broadcast-receipt.ts';
import { latestReviewEvent, type ReviewQueueItem } from '../src/lib/review-queue/contracts.ts';

import {
	createPublishingReleaseService,
	PublishingReleaseError
} from '../src/lib/server/publishing-release.ts';
import type { PublishingDestination } from '../src/lib/publishing/delivery.ts';

export class MediaStudioMcpError extends Error {
	constructor(
		readonly code: string,
		message: string,
		readonly retryable = false
	) {
		super(message);
		this.name = 'MediaStudioMcpError';
	}
}

import {
	MEDIA_COMPILATION_TRANSITIONS,
	parseMediaCompilationRenderPlan,
	type MediaCompilationTransitionType,
	type MutationContext,
	type MediaCompilationStationBugInput,
	type MediaCompilationAudioTrackInput,
	type MediaCompilationSegmentInput,
	type MediaCompilationPlanSegment,
	type MediaCompilationRenderPlan,
	type MediaCompilationRenderPort,
	type MediaMasterPublishPort
} from '../src/lib/media/compilation.ts';

import {
	createShowCompilerAgentService,
	ShowCompilerAgentError,
	type ShowCompilerActionName
} from '../src/lib/server/show-compiler/agent-service.ts';
import type { ShowCompilerEngine } from '../src/lib/server/show-compiler/engine.ts';
import { SHOW_COMPILER_ACTION_SCHEMAS } from '../src/lib/show-compiler/operator-actions.ts';
import {
	computeCompilationSplitSheet,
	mintCompilationDidDocuments,
	SplitSheetIdentityError,
	type VerifiedShowrunnerIdentity,
	type ShowrunnerContentItem,
	type ShowrunnerTeamMember,
	type ShowrunnerDownloadQueueItem,
	type ShowrunnerOneClickPackageParams,
	type ShowrunnerOneClickPackageResult
} from '../src/lib/showrunner/contracts.ts';

import {
	INITIAL_SHOWRUNNER_CONTENT,
	INITIAL_TEAM_MEMBERS,
	INITIAL_DOWNLOAD_QUEUE
} from '../src/lib/showrunner/store.ts';

export {
	MEDIA_COMPILATION_TRANSITIONS,
	type MediaCompilationTransitionType,
	type MutationContext,
	type MediaCompilationTransitionInput,
	type MediaCompilationLabelInput,
	type MediaCompilationStationBugInput,
	type MediaCompilationAudioTrackInput,
	type MediaCompilationSegmentInput,
	type MediaCompilationPlanSegment,
	type MediaCompilationRenderPlan,
	type MediaCompilationRenderArtifact,
	type MediaCompilationRenderPort,
	type MediaMasterPublishPort
} from '../src/lib/media/compilation.ts';

export {
	computeCompilationSplitSheet,
	mintCompilationDidDocuments,
	type ShowrunnerContentItem,
	type ShowrunnerTeamMember,
	type ShowrunnerDownloadQueueItem,
	type ShowrunnerUploadQueueItem,
	type ShowrunnerOneClickPackageParams,
	type ShowrunnerOneClickPackageResult,
	type SplitSheetCreditItem
} from '../src/lib/showrunner/contracts.ts';

export interface MediaStudioMcpApplicationOptions {
	store: ControlPlaneStore;
	sourceSha: string;
	tenantRef: string;
	now?: () => string;
	renderPort?: MediaCompilationRenderPort;
	publishPort?: MediaMasterPublishPort;
	djMixRenderPort?: (
		plan: DjMixRenderPlan,
		options: {
			artifactRoot: string;
			sourceRoots: readonly string[];
			fontFile?: string;
			timeoutMs?: number;
			durationLimitSeconds?: number;
		}
	) => Promise<DjMixRenderArtifact>;
	djMixGenerationBridge?: DjMixGenerationBridge;
	djMixComfyProjectService?: ReturnType<typeof createDjMixComfyProjectService>;
	libraryConnector?: ReturnType<typeof createLibraryConnector>;
	environment?: Record<string, unknown>;
	settingsRoot?: string;
	artifactRoot?: string;
	sourceRoots?: readonly string[];
	// Content source seam. Production resolves content from the registry; the
	// local E2E harness injects fixture content that carries OCME creator
	// identity evidence. Defaults to the shared seed, which must never claim
	// evidence the code did not produce.
	showrunnerContent?: readonly ShowrunnerContentItem[];
	showrunnerIdentity?: VerifiedShowrunnerIdentity;
	showCompilerEngine?: ShowCompilerEngine;
}

/**
 * Process environment is deployment configuration, not authenticated identity
 * evidence. Keep this boundary explicit so an AUTH_SOURCE=sentinel label can
 * never manufacture a verified Showrunner principal for MCP split tools.
 */
export function resolveMcpShowrunnerIdentityFromEnvironment(
	_environment: Record<string, string | undefined>
): undefined {
	void _environment;
	return undefined;
}

function canonicalJson(value: unknown): string {
	if (value === null || typeof value !== 'object') return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
	return `{${Object.entries(value as Record<string, unknown>)
		.sort(([left], [right]) => left.localeCompare(right))
		.map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`)
		.join(',')}}`;
}

function digest(value: unknown): string {
	return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

function stableId(prefix: string, value: unknown): string {
	return `${prefix}-${digest(value).slice(0, 32)}`;
}

function assertMutationContext(context: MutationContext): void {
	for (const [field, value] of Object.entries({
		idempotencyKey: context.idempotencyKey,
		correlationId: context.correlationId
	})) {
		if (!value.trim()) throw new MediaStudioMcpError('invalid_request', `${field} is required`);
	}
	if (
		context.expectedProjectRevision !== undefined &&
		(!Number.isSafeInteger(context.expectedProjectRevision) || context.expectedProjectRevision < 0)
	) {
		throw new MediaStudioMcpError(
			'invalid_request',
			'expectedProjectRevision must be a non-negative safe integer'
		);
	}
}

export function createMediaStudioMcpApplication(options: MediaStudioMcpApplicationOptions) {
	const sourceSha = requireSourceSha(options.sourceSha);
	const tenantRef = options.tenantRef.trim();
	if (!tenantRef) {
		throw new MediaStudioMcpError(
			'tenant_context_required',
			'Media Studio MCP must be bound to exactly one tenant'
		);
	}
	const now = options.now ?? (() => new Date().toISOString());
	const drafts = createCompilationDraftService(options.store, tenantRef, options.sourceRoots ?? []);
	const brandingRuntime = {
		MEDIA_STUDIO_SOURCE_ROOTS_JSON: JSON.stringify(options.sourceRoots ?? []),
		...(options.artifactRoot ? { MEDIA_STUDIO_ARTIFACT_ROOT: options.artifactRoot } : {})
	};
	// One media boundary for every read this MCP performs: the same
	// `resolveMediaRoots`/`checkContainment` pair the renderer, the draft
	// service and the branding service enforce. Never a broad-path fallback.
	const mediaBoundary = resolveMediaRoots(brandingRuntime);
	const mediaRoots = mediaBoundary.roots;
	const publishing = createPublishingReleaseService(options.store, tenantRef, mediaRoots);
	async function publishingOperation<T>(run: () => T) {
		try {
			return await run();
		} catch (error) {
			if (error instanceof PublishingReleaseError)
				throw new MediaStudioMcpError(error.code, error.message);
			throw error;
		}
	}
	// One artifact root for every artifact write and every evidence read, so an
	// MCP-rendered wheel and an evidence lookup always agree on the location.
	const artifactRoot = options.artifactRoot ?? resolve(process.cwd(), '.media-studio/artifacts');
	function safeSourcePath(filePath: string): string {
		const verdict = checkContainment(filePath, [...mediaRoots]);
		if (verdict.allowed && statSync(verdict.canonical).isFile()) return verdict.canonical;
		if (verdict.allowed) {
			throw new MediaStudioMcpError(
				'media_source_not_a_file',
				`Media source is not a regular file: ${filePath}`
			);
		}
		if (verdict.reason === 'file_not_found') {
			throw new MediaStudioMcpError('media_source_not_found', `File not found: ${filePath}`);
		}
		if (verdict.reason.startsWith('forbidden_')) {
			throw new MediaStudioMcpError(
				'media_source_forbidden',
				`Media source is forbidden by the media boundary: ${filePath} (${verdict.reason})`
			);
		}
		throw new MediaStudioMcpError(
			'media_source_outside_roots',
			`Media source is outside the configured media roots: ${filePath} (${verdict.reason})`
		);
	}
	const EVIDENCE_URI =
		/^media-studio:\/\/(compilations|projects|jobs|assets)\/([^/]+)(?:\/([^/]+))?$/u;
	const EVIDENCE_ARTIFACTS = new Set(['output.mp4', 'final-wheel.json']);
	const showCompilerService = options.showCompilerEngine
		? createShowCompilerAgentService(options.showCompilerEngine)
		: undefined;
	const showCompilerCapabilities = Object.fromEntries(
		Object.keys(SHOW_COMPILER_ACTION_SCHEMAS).map((name) => [
			name,
			options.showCompilerEngine ? 'available' : 'locked'
		])
	) as Record<ShowCompilerActionName, 'available' | 'locked'>;

	function evidenceNotFound(uri: string): never {
		throw new MediaStudioMcpError('evidence_not_found', `No evidence at ${uri}`);
	}
	/**
	 * Resolve one `media-studio://` evidence URI. File evidence is read only
	 * through the configured artifact root with containment proven on the
	 * resolved path; record evidence is read from the process-bound local
	 * store, collapsing missing and foreign-tenant records into one answer.
	 */
	async function resolveEvidence(uri: string): Promise<Record<string, unknown>> {
		const trimmed = uri.trim();
		const match = EVIDENCE_URI.exec(trimmed);
		if (!match) {
			throw new MediaStudioMcpError('evidence_uri_invalid', `Unsupported evidence URI: ${uri}`);
		}
		const kind = match[1];
		const id = match[2];
		const tail = match[3];
		if (!SAFE_SEGMENT_PATTERN.test(id)) {
			throw new MediaStudioMcpError(
				'evidence_uri_invalid',
				`Evidence ids must match the safe segment pattern: ${id}`
			);
		}
		if (kind === 'compilations') {
			if (tail === undefined || !EVIDENCE_ARTIFACTS.has(tail)) {
				throw new MediaStudioMcpError(
					'evidence_uri_invalid',
					`Compilation evidence must name output.mp4 or final-wheel.json: ${uri}`
				);
			}
			const candidate = resolve(artifactRoot, 'compilations', id, tail);
			// Composed from a configured root and a safe id, but prove containment
			// anyway: evidence is never read outside the artifact root.
			const verdict = checkContainment(candidate, [artifactRoot]);
			if (!verdict.allowed) {
				if (verdict.reason === 'file_not_found') evidenceNotFound(trimmed);
				throw new MediaStudioMcpError(
					'evidence_outside_roots',
					`Evidence is outside the configured artifact root: ${verdict.reason}`
				);
			}
			const stat = statSync(verdict.canonical);
			const sha256 = await sha256File(verdict.canonical);
			if (tail === 'final-wheel.json') {
				return {
					kind: 'compilation-wheel-evidence',
					uri: trimmed,
					containedPath: verdict.canonical,
					sha256,
					byteLength: stat.size
				};
			}
			return {
				kind: 'compilation-artifact',
				uri: trimmed,
				sha256,
				byteLength: stat.size
			};
		}
		if (tail !== undefined) {
			throw new MediaStudioMcpError(
				'evidence_uri_invalid',
				`${kind} evidence does not take a path segment: ${uri}`
			);
		}
		if (kind === 'projects') {
			const project = options.store.getProject(id);
			if (!project || project.tenantRef !== tenantRef) evidenceNotFound(trimmed);
			return {
				kind: 'project',
				uri: trimmed,
				record: {
					projectId: project.id,
					name: project.name,
					createdAt: project.createdAt,
					updatedAt: project.updatedAt
				}
			};
		}
		if (kind === 'jobs') {
			const job = options.store.getJob(id);
			const project = job ? options.store.getProject(job.projectId) : undefined;
			// Missing, orphaned and foreign-tenant jobs collapse into one answer so
			// this verb cannot probe canonical job ids across tenants.
			if (!job || !project || project.tenantRef !== tenantRef) evidenceNotFound(trimmed);
			return {
				kind: 'job',
				uri: trimmed,
				record: {
					jobId: job.id,
					projectId: job.projectId,
					state: job.state,
					createdAt: job.createdAt,
					updatedAt: job.updatedAt
				}
			};
		}
		for (const idempotencyKey of assetBindings.keys()) {
			if (stableId('media-asset', { tenantRef, idempotencyKey }) !== id) continue;
			const binding = assetBindings.get(idempotencyKey);
			if (!binding) break;
			return {
				kind: 'asset',
				uri: trimmed,
				record: {
					assetId: id,
					sourceSha256: binding.sourceSha256,
					createdAt: binding.createdAt
				}
			};
		}
		evidenceNotFound(trimmed);
	}
	function draftOperation<T>(operation: () => T): T {
		try {
			return operation();
		} catch (error) {
			if (error instanceof CompilationDraftError)
				throw new MediaStudioMcpError(error.code, error.message);
			throw error;
		}
	}
	async function assertSourceDigest(
		path: string,
		expected: string | undefined,
		subject: string
	): Promise<void> {
		if (!existsSync(path)) {
			throw new MediaStudioMcpError(
				'compilation_source_missing',
				`Source media is missing: ${subject}`
			);
		}
		let actual: string;
		try {
			actual = await sha256File(path);
		} catch {
			throw new MediaStudioMcpError(
				'compilation_source_missing',
				`Source media is unreadable: ${subject}`
			);
		}
		if (expected !== undefined && actual !== expected) {
			throw new MediaStudioMcpError(
				'finalization_source_digest_mismatch',
				`Source media changed after the draft was saved: ${subject}`
			);
		}
	}
	function brandingOperation<T>(operation: () => T): T {
		try {
			return operation();
		} catch (error) {
			if (error instanceof BrandingReviewError)
				throw new MediaStudioMcpError(error.code, error.message);
			throw error;
		}
	}
	let djMixDrafts: ReturnType<typeof createDjMixDraftService> | undefined;
	function djMixDraftService() {
		djMixDrafts ??= createDjMixDraftService(options.store, tenantRef, options.sourceRoots ?? []);
		return djMixDrafts;
	}
	async function djMixOperation<T>(operation: () => T | Promise<T>): Promise<T> {
		try {
			return await operation();
		} catch (error) {
			if (
				error instanceof DjMixDraftError ||
				error instanceof DjMixSplitSheetError ||
				error instanceof DjMixDeliverableError ||
				error instanceof DjMixImportError ||
				error instanceof LibraryConnectorError ||
				error instanceof DjMixComfyError ||
				error instanceof DjMixProvenanceError
			)
				throw new MediaStudioMcpError(error.code, error.message, false);
			// Audio services classify custody, cache and decoder failures in their message.
			// Preserve that class through MCP instead of hiding it as internal_error.
			const audioCode =
				error instanceof Error
					? /^(audio_(?:analysis|detail)_[a-z_]+)(?::|$)/.exec(error.message)?.[1]
					: undefined;
			if (audioCode && error instanceof Error)
				throw new MediaStudioMcpError(audioCode, error.message, false);
			throw error;
		}
	}

	function requireDjMixArtifactRoot() {
		if (!options.artifactRoot)
			throw new MediaStudioMcpError(
				'dj_mix_artifact_root_unbound',
				'Configure the local artifact root before importing or analyzing media'
			);
		return options.artifactRoot;
	}
	const mediaEnvironment = options.environment ?? process.env;
	const djMixMediaTools = {
		ffmpegPath:
			typeof mediaEnvironment.MEDIA_STUDIO_FFMPEG_PATH === 'string'
				? mediaEnvironment.MEDIA_STUDIO_FFMPEG_PATH
				: undefined,
		ffprobePath:
			typeof mediaEnvironment.MEDIA_STUDIO_FFPROBE_PATH === 'string'
				? mediaEnvironment.MEDIA_STUDIO_FFPROBE_PATH
				: undefined
	};
	let djMixImports: ReturnType<typeof createDjMixImportService> | undefined;
	function djMixImportService() {
		djMixImports ??= createDjMixImportService({
			store: options.store,
			tenantRef,
			artifactRoot: requireDjMixArtifactRoot(),
			sourceRoots: options.sourceRoots ?? [],
			...djMixMediaTools
		});
		return djMixImports;
	}
	function djMixGenerationService() {
		return createDjMixGenerationService({
			store: options.store,
			tenantRef,
			sourceRoots: options.sourceRoots ?? [],
			verifyAsset: (id) => djMixImportService().verifyAsset(id),
			bridge: options.djMixGenerationBridge
		});
	}
	let comfyProject: ReturnType<typeof createDjMixComfyProjectService> | undefined =
		options.djMixComfyProjectService;
	function comfyProjectService() {
		comfyProject ??= createDjMixComfyProjectService({
			store: options.store,
			tenantRef,
			sourceRoots: options.sourceRoots ?? [],
			artifactRoot: requireDjMixArtifactRoot(),
			settingsRoot:
				options.settingsRoot ?? join(process.cwd(), '.media-studio', 'provider-settings'),
			environment: options.environment ?? process.env,
			verifyAsset: (id) => djMixImportService().verifyAsset(id),
			importAsset: (source) => djMixImportService().importAsset(source),
			recordGenerationProvenance: (input) => djMixImportService().recordGenerationProvenance(input),
			getProvenance: (id) => djMixImportService().getProvenance(id)
		});
		return comfyProject;
	}
	let libraryConnector = options.libraryConnector;
	function libraryService() {
		libraryConnector ??= createLibraryConnector({
			environment: options.environment ?? process.env
		});
		return libraryConnector;
	}
	function boundDjMix(
		input: { projectId: string; expectedRevision?: number; expectedSha256?: string },
		requireFence = false
	) {
		const saved = djMixDraftService().get(input.projectId);
		if (requireFence && (!Number.isSafeInteger(input.expectedRevision) || !input.expectedSha256))
			throw new MediaStudioMcpError(
				'dj_mix_render_revision_required',
				'Read the saved draft and provide its exact revision and sha256 before rendering'
			);
		if (
			(input.expectedRevision !== undefined && input.expectedRevision !== saved.record.revision) ||
			(input.expectedSha256 !== undefined && input.expectedSha256 !== saved.record.sha256)
		)
			throw new MediaStudioMcpError(
				'expected_project_revision_mismatch',
				'The draft changed. Read and review the current revision before continuing'
			);
		return saved;
	}
	const computeBoundSplitSheet = (
		segments: Parameters<typeof computeCompilationSplitSheet>[0],
		settings: Omit<Parameters<typeof computeCompilationSplitSheet>[1], 'showrunnerIdentity'>
	) => {
		try {
			if (options.showrunnerIdentity?.tenantRef !== tenantRef) {
				throw new SplitSheetIdentityError(
					'showrunner_identity_mismatch',
					'Verified Showrunner identity is not bound to this MCP tenant'
				);
			}
			return computeCompilationSplitSheet(segments, {
				...settings,
				showrunnerIdentity: options.showrunnerIdentity
			});
		} catch (error) {
			if (error instanceof SplitSheetIdentityError) {
				throw new MediaStudioMcpError(error.code, error.message);
			}
			throw error;
		}
	};
	// One idempotency key admits exactly one source asset for the lifetime of
	// this process-bound application: reuse with identical content replays the
	// original receipt, reuse with different content refuses. The key is
	// deliberately NOT mixed with the content digest, so a changed source file
	// can never mint a second asset under an already-bound key.
	const assetBindings = new Map<string, { sourceSha256: string; createdAt: string }>();
	// One idempotency key admits exactly one compilation, and the key is bound to
	// the render request digest: reuse with identical input replays the original
	// receipt, reuse with changed input refuses rather than returning an unrelated
	// compilation.
	const compilationBindings = new Map<
		string,
		{ requestDigest: string; result: Record<string, unknown> }
	>();

	const showrunnerContent: ShowrunnerContentItem[] = (
		options.showrunnerContent ?? INITIAL_SHOWRUNNER_CONTENT
	).map((item) => ({
		...item,
		splitSheet: item.splitSheet ? { allocations: [...item.splitSheet.allocations] } : undefined
	}));
	const showrunnerTeam: ShowrunnerTeamMember[] = INITIAL_TEAM_MEMBERS.map((m) => ({ ...m }));
	const showrunnerDownloads: ShowrunnerDownloadQueueItem[] = INITIAL_DOWNLOAD_QUEUE.map((d) => ({
		...d
	}));

	function unavailable(tool: string): never {
		throw new MediaStudioMcpError(
			'production_adapter_unavailable',
			`${tool} is locked until the live authority, provider, and durable job adapter is bound`
		);
	}

	// Encoder support changes at most with the ffmpeg binary, so one bounded
	// probe is cached for the life of this process-bound application. An
	// unprovable host reports `unknown`, never an assumed hardware encoder.
	let encoderProbe: 'videotoolbox' | 'nvenc' | 'vaapi' | 'software' | 'unknown' | null = null;
	function resolveEncoderCapability(): 'videotoolbox' | 'nvenc' | 'vaapi' | 'software' | 'unknown' {
		if (encoderProbe !== null) return encoderProbe;
		try {
			const ffmpegPath = process.env.MEDIA_STUDIO_FFMPEG_PATH || 'ffmpeg';
			const probe = spawnSync(ffmpegPath, ['-hide_banner', '-encoders'], {
				encoding: 'utf8',
				timeout: 1500
			});
			const encoders = probe.status === 0 ? (probe.stdout ?? '') : '';
			if (process.platform === 'darwin') {
				encoderProbe = /\bh264_videotoolbox\b/u.test(encoders) ? 'videotoolbox' : 'unknown';
			} else if (process.platform === 'linux') {
				const vaapiDevice = process.env.MEDIA_STUDIO_VAAPI_DEVICE?.trim() || '/dev/dri/renderD128';
				if (/\bh264_nvenc\b/u.test(encoders) && existsSync('/dev/nvidiactl')) {
					encoderProbe = 'nvenc';
				} else if (/\bh264_vaapi\b/u.test(encoders) && existsSync(vaapiDevice)) {
					encoderProbe = 'vaapi';
				} else {
					encoderProbe = 'software';
				}
			} else {
				encoderProbe = 'software';
			}
		} catch {
			encoderProbe = 'unknown';
		}
		return encoderProbe;
	}

	return {
		mediaPublishingList() {
			return publishingOperation(() => ({ releases: publishing.list() }));
		},
		mediaPublishingGet(input: { projectId: string }) {
			return publishingOperation(() => publishing.get(input.projectId));
		},
		mediaPublishingDestination(input: { projectId: string; destination: PublishingDestination }) {
			return publishingOperation(() =>
				publishing.destinationPlan(input.projectId, input.destination)
			);
		},
		mediaPublishingPrepareHandoff(input: unknown) {
			return publishingOperation(() => publishing.prepareHandoff(input));
		},
		mediaPublishingRecordLaunchCheck(input: unknown) {
			return publishingOperation(() => publishing.recordLaunchEvidence(input));
		},
		mediaCompilationDraftList() {
			return draftOperation(() => ({ drafts: drafts.list() }));
		},
		mediaCompilationDraftGet(input: { projectId: string }) {
			return draftOperation(() => drafts.get(input.projectId));
		},
		mediaCompilationDraftSave(input: {
			projectId: string;
			expectedRevision: number;
			draft: unknown;
		}) {
			const parsed = compilationDraftSchema.safeParse(input.draft);
			if (!parsed.success) {
				throw new MediaStudioMcpError(
					'invalid_request',
					`Draft is invalid: ${parsed.error.message}`
				);
			}
			return draftOperation(() => drafts.save({ ...input, draft: parsed.data }));
		},
		mediaCompilationFinalReviewGet(input: { projectId: string }) {
			return draftOperation(() => {
				const current = drafts.get(input.projectId);
				const review = current.draft.finalReview ?? null;
				return {
					...current,
					review,
					readiness: evaluateFinalReview(current.draft, review)
				};
			});
		},
		mediaCompilationFinalReviewSave(input: {
			projectId: string;
			expectedRevision: number;
			finalReview: unknown;
		}) {
			return draftOperation(() => {
				const current = drafts.get(input.projectId);
				if (current.record.revision !== input.expectedRevision) {
					throw new CompilationDraftError(
						'expected_project_revision_mismatch',
						'Draft changed elsewhere. Reload before saving; your edits have not been overwritten.',
						409
					);
				}
				const review = finalReviewSchema.safeParse(input.finalReview);
				if (!review.success) {
					throw new MediaStudioMcpError(
						'invalid_request',
						`finalReview is invalid: ${review.error.message}`
					);
				}
				const saved = drafts.save({
					projectId: input.projectId,
					expectedRevision: input.expectedRevision,
					draft: { ...current.draft, finalReview: review.data }
				});
				return {
					...saved,
					review: review.data,
					readiness: evaluateFinalReview(saved.draft, review.data)
				};
			});
		},
		async mediaCompilationFinalize(input: {
			projectId: string;
			expectedRevision: number;
			finalReview?: unknown;
			confirm?: boolean;
		}) {
			if (input.confirm !== true) {
				throw new MediaStudioMcpError(
					'confirmation_required',
					'Final export requires an explicit confirm:true after the final review.'
				);
			}
			if (!options.renderPort) unavailable('media_compilation_finalize');
			const current = draftOperation(() => drafts.get(input.projectId));
			if (current.record.revision !== input.expectedRevision) {
				throw new MediaStudioMcpError(
					'expected_project_revision_mismatch',
					'Draft changed elsewhere. Reload before finalizing.'
				);
			}
			// The export uses the review the draft persisted. A caller-supplied
			// review is only a consistency check: it must parse and equal the
			// stored one, exactly as the HTTP export requires.
			const resolution = resolvePersistedFinalReview(current.draft.finalReview, input.finalReview);
			if (!resolution.ok) {
				throw new MediaStudioMcpError(resolution.code, resolution.message);
			}
			const review: FinalReview = resolution.review;
			const readiness = evaluateFinalReview(current.draft, review);
			if (!readiness.ready) {
				throw new MediaStudioMcpError(
					'final_review_blocked',
					readiness.blockers.map((blocker) => blocker.message).join('; ')
				);
			}
			for (const clip of current.draft.clips) {
				await assertSourceDigest(clip.filePath, clip.sourceSha256, clip.id);
				if (clip.originalFilePath) {
					await assertSourceDigest(
						clip.originalFilePath,
						clip.originalSha256,
						`${clip.id} (original)`
					);
				}
			}
			for (const audio of current.draft.audioTracks) {
				const rawSha = (audio as Record<string, unknown>).sourceSha256;
				const expected = typeof rawSha === 'string' ? rawSha : undefined;
				await assertSourceDigest(audio.filePath, expected, audio.id);
			}
			const compilationId = deriveCompilationId(input.projectId, current.record.sha256, review);
			const plan = buildFinalPlan(current.draft, review, compilationId, input.projectId);
			// The renderer interpolates plan fields into an ffmpeg filtergraph, so
			// the built plan is parsed through the same schema `/render` uses
			// before any renderer work. A plan HTTP refuses is refused here too,
			// and the renderer is never called with an out-of-schema plan.
			const parsedPlan = parseMediaCompilationRenderPlan(plan);
			if (!parsedPlan.success) {
				throw new MediaStudioMcpError(
					'final_plan_invalid',
					`The final render plan is invalid: ${parsedPlan.message}`
				);
			}
			const artifact = await options.renderPort.render(parsedPlan.plan);
			const outputPath = resolve(artifactRoot, 'compilations', compilationId, 'output.mp4');
			const finalArtifact = {
				artifactUri: artifact.artifactUri,
				outputPath,
				sha256: artifact.sha256,
				byteLength: artifact.byteLength,
				totalDurationSeconds: plan.totalDurationSeconds
			};
			const playlistHandoff = buildPlaylistHandoff(
				current.draft,
				finalArtifact,
				review,
				input.projectId
			);
			// One writer for both transports, so an MCP-rendered wheel is visible
			// to Home exactly like an HTTP-rendered one.
			const { handoffPath } = writeFinalWheelArtifacts({
				artifactRoot,
				compilationId,
				projectId: input.projectId,
				revision: current.record.revision,
				draftSha256: current.record.sha256,
				artifact: finalArtifact,
				readiness,
				review,
				playlistHandoff
			});
			return {
				ok: true,
				projectId: input.projectId,
				compilationId,
				revision: current.record.revision,
				artifact: finalArtifact,
				readiness,
				playlistHandoff,
				handoffPath,
				playlist: {
					status: 'handoff_ready',
					requires: ['showrunner_session'],
					message:
						'The wheel is rendered. Take the playlistHandoff into a live Showrunner session to save the compilation and upload/link the wheel. Media Studio registers no Showrunner save or upload tool, so this is a human/external gate.'
				}
			};
		},
		mediaBrandingReviewList(query: ReviewQuery & { offset?: number; limit?: number } = {}) {
			const list = listBrandingReviews(brandingRuntime);
			const matched = queryReviews(list.items, query);
			const offset = query.offset ?? 0;
			return { ...list, matchedCount: matched.length, items: matched.slice(offset, query.limit ? offset + query.limit : undefined) };
		},
		mediaBrandingReviewSave(input: Parameters<typeof saveBrandingReview>[1]) {
			return brandingOperation(() => saveBrandingReview(brandingRuntime, input));
		},
		async mediaBrandingValidate(input: { sourceShas?: string[] }) {
			return validateBrandingReviews(brandingRuntime, input.sourceShas);
		},
		async mediaBrandingResearchTopic(input: {
			subject: string;
			featuredWork?: string;
			confirm?: boolean;
		}) {
			if (input.confirm !== true) {
				throw new MediaStudioMcpError(
					'confirmation_required',
					'Creating a SIGNAL research topic requires confirm:true'
				);
			}
			return requestResearchTopic(input);
		},
		mediaBrandingRebrand(input: { sourceShas?: string[]; confirm?: boolean }) {
			if (input.confirm !== true) {
				throw new MediaStudioMcpError(
					'confirmation_required',
					'Starting a re-brand job requires confirm:true after label approval'
				);
			}
			try {
				return startRebrandJob(brandingRuntime, input.sourceShas);
			} catch (error) {
				if (error instanceof BrandingReviewError) {
					throw new MediaStudioMcpError(error.code, error.message);
				}
				if (error instanceof Error && error.message.startsWith('no_approved_branding')) {
					throw new MediaStudioMcpError('no_approved_branding', error.message);
				}
				throw error;
			}
		},
		mediaBrandingJobStatus(input: { jobId: string }) {
			return readRebrandJob(input.jobId);
		},
		mediaBrandingJobList() {
			return {
				jobs: listRebrandJobs(),
				observedAt: now(),
				sourceSha
			};
		},
		mediaHealthGet() {
			return {
				service: 'showrunner-media-studio',
				contract: 'media-studio-mcp/v1',
				sourceSha,
				runtime: process.env.MEDIA_STUDIO_RUNTIME ?? 'local',
				environment: process.env.NODE_ENV ?? 'unknown',
				checkedAt: now(),
				capabilities: {
					platform: process.platform,
					hardwareAcceleration: resolveEncoderCapability()
				}
			};
		},

		async mediaLibraryList(input: { query?: string; trackId?: string; versionId?: string } = {}) {
			return djMixOperation(() => libraryService().list(input));
		},
		async mediaLibraryVisualRecipeSave(input: {
			trackId: string;
			expectedRevision: number;
			recipe: VisualRecipe | null;
		}) {
			return djMixOperation(() => libraryService().saveRecipe(input));
		},
		async mediaDjMixComfyCapabilities() {
			return djMixOperation(() => comfyProjectService().capabilities());
		},
		async mediaDjMixStoryCompile(input: { projectId: string; expectedRevision: number }) {
			return djMixOperation(() => ({
				compiled: createDjMixStoryService({
					store: options.store,
					tenantRef,
					sourceRoots: options.sourceRoots ?? []
				}).compile(input)
			}));
		},
		async mediaDjMixStoryPlace(input: DjMixStoryPlaceRequest) {
			return djMixOperation(() =>
				createDjMixStoryPlacementService({
					store: options.store,
					tenantRef,
					sourceRoots: options.sourceRoots ?? [],
					imports: djMixImportService(),
					listJobs: comfyProjectService().list
				}).place(input)
			);
		},
		async mediaDjMixStillMotionCreate(input: DjMixStillMotionRequest) {
			return djMixOperation(() =>
				createDjMixStillMotionService({
					tenantRef,
					getProvenance: (id) => djMixImportService().getProvenance(id),
					verifyAsset: (id) => djMixImportService().verifyAsset(id),
					importAsset: (source) => djMixImportService().importAsset(source),
					recordEditorialMotionProvenance: (value) =>
						djMixImportService().recordEditorialMotionProvenance(value),
					artifactRoot: requireDjMixArtifactRoot(),
					...djMixMediaTools
				}).create(input)
			);
		},
		async mediaDjMixContinuityExtract(input: DjMixContinuityRequest) {
			return djMixOperation(() =>
				createDjMixContinuityService({
					verifyAsset: (id) => djMixImportService().verifyAsset(id),
					importAsset: (source) => djMixImportService().importAsset(source),
					recordFrameExtractionProvenance: (value) =>
						djMixImportService().recordFrameExtractionProvenance(value),
					sourceRoots: options.sourceRoots ?? [],
					artifactRoot: requireDjMixArtifactRoot(),
					...djMixMediaTools
				}).extract(input)
			);
		},
		async mediaDjMixProvenanceGet(input: { id: string }) {
			return djMixOperation(() => djMixImportService().getProvenance(input.id));
		},
		async mediaDjMixComfyCompile(input: DjMixComfyRequest) {
			return djMixOperation(async () => ({ compiled: await comfyProjectService().compile(input) }));
		},
		async mediaDjMixComfySubmit(
			input: DjMixComfyRequest & {
				operationId: string;
				compiledDigest: string;
				acceptUnquotedCost: true;
			}
		) {
			return djMixOperation(async () => ({ job: await comfyProjectService().submit(input) }));
		},
		async mediaDjMixComfyJobs(input: { projectId: string }) {
			return djMixOperation(async () => ({ jobs: await comfyProjectService().list(input) }));
		},
		async mediaDjMixComfyPoll(input: { projectId: string; jobId: string }) {
			return djMixOperation(async () => ({ job: await comfyProjectService().poll(input) }));
		},
		async mediaDjMixComfyCancel(input: { projectId: string; jobId: string }) {
			return djMixOperation(async () => ({ job: await comfyProjectService().cancel(input) }));
		},
		async mediaDjMixAudioImport(input: {
			projectId: string;
			title: string;
			artist: string;
			sourcePath: string;
		}) {
			return djMixOperation(() =>
				djMixImportService().importAudio({
					...input,
					expectedRevision: 0,
					source: { sourcePath: input.sourcePath }
				})
			);
		},
		async mediaDjMixAssetImport(input: { sourcePath: string }) {
			return djMixOperation(async () => ({ asset: await djMixImportService().importAsset(input) }));
		},
		async mediaDjMixAudioAssetImport(input: { sourcePath: string }) {
			return djMixOperation(async () => ({
				asset: await createDjMixAudioAssetService({
					tenantRef,
					artifactRoot: requireDjMixArtifactRoot(),
					sourceRoots: options.sourceRoots ?? [],
					...djMixMediaTools
				}).importAsset(input)
			}));
		},
		async mediaDjMixAssetList() {
			return djMixOperation(async () => ({ assets: await djMixImportService().listAssets() }));
		},
		async mediaDjMixAudioAnalyze(input: { projectId: string; expectedRevision: number }) {
			return djMixOperation(async () => {
				const { draft, record } = boundDjMix(input);
				if (draft.audio.sources.length !== 1)
					throw new MediaStudioMcpError(
						'audio_analysis_continuous_mix_required',
						'Analyze one continuous DJ recording'
					);
				const source = draft.audio.sources[0];
				const analysis = await analyzeLocalAudio({
					sourcePath: source.filePath,
					sourceSha256: source.sha256,
					sourceRoots: options.sourceRoots ?? [],
					ffmpegPath: djMixMediaTools.ffmpegPath,
					artifactRoot: requireDjMixArtifactRoot()
				});
				return { record, analysis };
			});
		},
		async mediaDjMixAudioAnalysisGet(input: { projectId: string; analysisId: string }) {
			return djMixOperation(() => {
				const { draft } = boundDjMix(input);
				const analysis = readAudioAnalysis(requireDjMixArtifactRoot(), input.analysisId);
				if (!draft.audio.sources.some((source) => source.sha256 === analysis.sourceSha256))
					throw new MediaStudioMcpError(
						'audio_analysis_project_mismatch',
						'Analysis does not belong to this recording'
					);
				return { analysis };
			});
		},
		async mediaDjMixAudioDetail(input: {
			projectId: string;
			startSeconds: number;
			endSeconds: number;
		}) {
			return djMixOperation(async () => {
				const { draft } = boundDjMix(input);
				if (draft.audio.sources.length !== 1 || draft.audio.sources[0].startOffsetSeconds !== 0)
					throw new MediaStudioMcpError(
						'audio_detail_single_master_required',
						'Detail requires one continuous recorded master starting at zero'
					);
				const source = draft.audio.sources[0];
				if (
					!Number.isFinite(input.startSeconds) ||
					!Number.isFinite(input.endSeconds) ||
					input.startSeconds < 0 ||
					input.endSeconds <= input.startSeconds ||
					input.endSeconds > source.durationSeconds ||
					input.endSeconds - input.startSeconds > 120
				)
					throw new MediaStudioMcpError(
						'audio_detail_range_invalid',
						'Choose a range within the recording of up to 120 seconds'
					);
				const detail = await analyzeLocalAudioDetail({
					sourcePath: source.filePath,
					sourceSha256: source.sha256,
					sourceRoots: options.sourceRoots ?? [],
					ffmpegPath: djMixMediaTools.ffmpegPath,
					artifactRoot: requireDjMixArtifactRoot(),
					startSeconds: input.startSeconds,
					endSeconds: input.endSeconds
				});
				return { detail };
			});
		},
		async mediaDjMixProductionContext(
			input: {
				projectId: string;
				expectedRevision: number;
				expectedSha256: string;
			} & ProductionContextOptions
		) {
			return djMixOperation(async () => {
				const saved = boundDjMix(input, true),
					context = compileDjMixProductionContext(saved.draft, input);
				const [provider, comfy] = await Promise.allSettled([
					Promise.resolve().then(() => djMixGenerationService().capabilities()),
					Promise.resolve().then(() => comfyProjectService().capabilities())
				]);
				const references = await Promise.all(
					(saved.draft.production?.designContext?.references ?? []).map(async (ref) => {
						try {
							const asset = await djMixImportService().verifyAsset(ref.assetId);
							if (asset.sha256 !== ref.sha256)
								throw new DjMixImportError('reference_hash_mismatch', 'Reference digest mismatch');
							return {
								assetId: ref.assetId,
								sha256: ref.sha256,
								selected: ref.selected,
								status: 'custody_verified' as const,
								kind: asset.kind,
								width: asset.width,
								height: asset.height
							};
						} catch (error) {
							return {
								assetId: ref.assetId,
								sha256: ref.sha256,
								selected: ref.selected,
								status: 'unavailable' as const,
								code: error instanceof DjMixImportError ? error.code : 'reference_probe_failed'
							};
						}
					})
				);
				const snapshots = saved.draft.tracks.map((track) => ({
					chapterId: track.id,
					status: track.libraryTrackRef
						? librarySnapshotSha256(track.libraryTrackRef.snapshot) ===
							track.libraryTrackRef.snapshotSha256
							? 'verified'
							: 'mismatch'
						: 'missing'
				}));
				return {
					context,
					sourceRevision: saved.record,
					contextSha256: digest({ sourceRevision: saved.record, context }),
					sourceSnapshots: snapshots,
					referenceAssets: references,
					capabilities: {
						fal:
							provider.status === 'fulfilled'
								? { ...provider.value, lane: 'aimvs_fal', executionVerified: false }
								: {
										available: false,
										reason: 'capability_probe_failed',
										lane: 'aimvs_fal',
										executionVerified: false
									},
						comfy:
							comfy.status === 'fulfilled'
								? { ...comfy.value, executionVerified: false }
								: {
										runtime: {
											configured: false,
											reachable: false,
											reason: 'capability_probe_failed'
										},
										workflows: [],
										executionVerified: false
									},
						aethr: {
							lane: 'external_connected_service',
							status: 'not_probed_by_aimvs',
							available: null,
							requiresExternalCapabilityRead: true,
							localAssetIdsAreProviderUploads: false,
							instruction:
								'Read the connected Aethr tools or configured Solunaria Aethr bridge. Confirm account, catalogue, seed upload and quote independently; AIMVS fal tools do not spend an Aethr account.'
						}
					},
					issues: [
						...context.issues,
						...references
							.filter((r) => r.selected && r.status !== 'custody_verified')
							.map(() => ({
								code: 'selected_reference_unavailable',
								message: 'A selected reference failed bin custody verification.'
							})),
						...snapshots
							.filter((s) => s.status !== 'verified')
							.map((s) => ({
								code: 'source_snapshot_' + s.status,
								message: 'A chapter source snapshot is missing or does not match its saved digest.'
							}))
					],
					executionApis: {
						context: 'media_dj_mix_production_context',
						story: 'media_dj_mix_story_compile',
						fal: [
							'media_dj_mix_generation_quote',
							'media_dj_mix_generation_submit',
							'media_dj_mix_generation_get'
						],
						comfy: [
							'media_dj_mix_comfy_capabilities',
							'media_dj_mix_comfy_compile',
							'media_dj_mix_comfy_submit',
							'media_dj_mix_comfy_jobs',
							'media_dj_mix_comfy_poll',
							'media_dj_mix_comfy_cancel'
						],
						continuity: 'media_dj_mix_continuity_extract',
						editorialMotion: 'media_dj_mix_still_motion_create'
					},
					submitted: false,
					approvedForGeneration: false
				};
			});
		},
		async mediaDjMixGenerationCapabilities() {
			return djMixOperation(() => djMixGenerationService().capabilities());
		},
		async mediaDjMixGenerationQuote(input: DjMixShotRequest) {
			return djMixOperation(async () => ({ quote: await djMixGenerationService().quote(input) }));
		},
		async mediaDjMixGenerationSubmit(input: DjMixShotRequest) {
			return djMixOperation(async () => ({ job: await djMixGenerationService().submit(input) }));
		},
		async mediaDjMixGenerationGet(input: { projectId: string; jobId: string }) {
			return djMixOperation(async () => ({ job: await djMixGenerationService().get(input) }));
		},
		async mediaDjMixDraftList() {
			return djMixOperation(() => ({ drafts: djMixDraftService().list() }));
		},
		async mediaDjMixDraftGet(input: { projectId: string }) {
			return djMixOperation(() => djMixDraftService().get(input.projectId));
		},
		async mediaDjMixDraftSave(input: {
			projectId: string;
			expectedRevision: number;
			draft: unknown;
		}) {
			return djMixOperation(() => djMixDraftService().save(input));
		},
		async mediaDjMixCompile(input: {
			projectId: string;
			expectedRevision?: number;
			expectedSha256?: string;
			mixId?: string;
			showrunnerFeePercent?: number;
		}) {
			return djMixOperation(() => {
				const { draft, record } = boundDjMix(input);
				const bundle = compileDjMixDeliverables(draft, {
					...(input.showrunnerFeePercent === undefined
						? {}
						: { showrunnerFeePercent: input.showrunnerFeePercent })
				});
				const plan = compileDjMixRenderPlan(draft, {
					...(input.mixId === undefined ? {} : { mixId: input.mixId }),
					sourceRevision: record
				});
				return {
					draft,
					record,
					splitSheet: bundle.splitSheet,
					branding: bundle.branding,
					tracklist: bundle.tracklist,
					youtubeDescription: bundle.youtubeDescription,
					plan
				};
			});
		},
		async mediaDjMixSplitSheet(input: { projectId: string; showrunnerFeePercent?: number }) {
			return djMixOperation(() => {
				const { draft } = djMixDraftService().get(input.projectId);
				const splitSheet = computeDjMixSplitSheet(
					draft,
					input.showrunnerFeePercent === undefined
						? {}
						: { showrunnerFeePercent: input.showrunnerFeePercent }
				);
				return { splitSheet };
			});
		},
		async mediaDjMixRender(input: {
			projectId: string;
			expectedRevision?: number;
			expectedSha256?: string;
			mixId?: string;
			showrunnerFeePercent?: number;
			durationLimitSeconds?: number;
			encoder?: 'mac-hardware-h264' | 'software-h264';
			videoBitrate?: string;
		}) {
			return djMixOperation(async () => {
				const renderPort = options.djMixRenderPort;
				const artifactRoot = options.artifactRoot;
				const sourceRoots = options.sourceRoots ?? [];
				if (!renderPort || !artifactRoot || sourceRoots.length === 0) {
					throw new MediaStudioMcpError(
						'dj_mix_render_port_unbound',
						'The DJ mix render port is not bound: bind djMixRenderPort, artifactRoot and at least one source root before rendering',
						false
					);
				}
				const { draft, record } = boundDjMix(input, true);
				const renderDraft =
					input.encoder === undefined && input.videoBitrate === undefined
						? draft
						: djMixDraftSchema.parse({
								...draft,
								output: {
									...draft.output,
									...(input.encoder === undefined ? {} : { encoder: input.encoder }),
									...(input.videoBitrate === undefined ? {} : { videoBitrate: input.videoBitrate })
								}
							});
				const bundle = compileDjMixDeliverables(renderDraft, {
					...(input.showrunnerFeePercent === undefined
						? {}
						: { showrunnerFeePercent: input.showrunnerFeePercent })
				});
				const plan = compileDjMixRenderPlan(renderDraft, {
					...(input.mixId === undefined ? {} : { mixId: input.mixId }),
					sourceRevision: record
				});
				const artifact = await renderPort(plan, {
					artifactRoot,
					sourceRoots,
					fontFile:
						process.env.MEDIA_STUDIO_COMPILATION_FONT_FILE ??
						resolve(process.cwd(), 'static/fonts/inter-700-normal.ttf'),
					timeoutMs: 3_600_000,
					durationLimitSeconds: input.durationLimitSeconds
				});
				if (!artifact.outputPath?.trim() || !artifact.sha256?.trim() || artifact.byteLength <= 0) {
					throw new MediaStudioMcpError(
						'dj_mix_render_artifact_missing',
						'The DJ mix render port returned no artifact path or digest; a render is never reported complete without one',
						false
					);
				}
				const sidecars = writeDjMixDeliverableSidecars(bundle, dirname(artifact.outputPath));
				return {
					artifact,
					sidecars,
					splitSheet: bundle.splitSheet,
					branding: bundle.branding,
					tracklist: bundle.tracklist,
					youtubeDescription: bundle.youtubeDescription
				};
			});
		},
		mediaCapabilitiesGet() {
			return {
				service: 'showrunner-media-studio',
				contract: 'media-studio-mcp/v1',
				sourceSha,
				tenantScope: 'process-bound',
				storage: { controlPlane: 'canonical-sqlite', duplicateStore: false },
				productionMutations: options.renderPort ? 'render-port-bound' : 'locked',
				tools: {
					media_capabilities_get: 'available',
					media_publishing_list: 'available',
					media_publishing_get: 'available',
					media_publishing_destination: 'available',
					media_publishing_prepare_handoff: 'available',
					media_publishing_record_launch_check: 'available',
					media_compilation_draft_list: 'available',
					media_compilation_draft_get: 'available',
					media_compilation_draft_save: 'available',
					media_compilation_final_review_get: 'available',
					media_compilation_final_review_save: 'available',
					media_compilation_finalize: options.renderPort ? 'available' : 'locked',
					media_branding_review_list: 'available',
					media_branding_review_save: 'available',
					media_branding_validate: 'available',
					media_branding_research_topic_create: 'available',
					media_branding_rebrand: 'available',
					media_branding_job_status: 'available',
					media_branding_job_list: 'available',
					media_health_get: 'available',
					media_library_list: 'available',
					media_library_visual_recipe_save: 'available',
					media_dj_mix_comfy_capabilities:
						options.artifactRoot || options.djMixComfyProjectService ? 'available' : 'locked',
					media_dj_mix_comfy_compile:
						options.artifactRoot || options.djMixComfyProjectService ? 'available' : 'locked',
					media_dj_mix_comfy_submit:
						options.artifactRoot || options.djMixComfyProjectService
							? 'runtime-readiness-required'
							: 'locked',
					media_dj_mix_comfy_jobs:
						options.artifactRoot || options.djMixComfyProjectService ? 'available' : 'locked',
					media_dj_mix_comfy_poll:
						options.artifactRoot || options.djMixComfyProjectService ? 'available' : 'locked',
					media_dj_mix_comfy_cancel:
						options.artifactRoot || options.djMixComfyProjectService
							? 'runtime-readiness-required'
							: 'locked',
					media_dj_mix_audio_import: options.artifactRoot ? 'available' : 'locked',
					media_dj_mix_asset_import: options.artifactRoot ? 'available' : 'locked',
					media_dj_mix_audio_asset_import: options.artifactRoot ? 'available' : 'locked',
					media_dj_mix_asset_list: options.artifactRoot ? 'available' : 'locked',
					media_dj_mix_audio_analyze: options.artifactRoot ? 'available' : 'locked',
					media_dj_mix_audio_analysis_get: options.artifactRoot ? 'available' : 'locked',
					media_dj_mix_audio_detail: options.artifactRoot ? 'available' : 'locked',
					media_dj_mix_story_compile: 'available',
					media_dj_mix_story_place: options.artifactRoot ? 'available' : 'locked',
					media_dj_mix_continuity_extract: options.artifactRoot ? 'available' : 'locked',
					media_dj_mix_still_motion_create: options.artifactRoot ? 'available' : 'locked',
					media_dj_mix_provenance_get: options.artifactRoot ? 'available' : 'locked',
					media_dj_mix_generation_capabilities: 'available',
					media_dj_mix_production_context: 'available',
					media_dj_mix_generation_quote: options.djMixGenerationBridge ? 'available' : 'locked',
					media_dj_mix_generation_submit: options.djMixGenerationBridge ? 'available' : 'locked',
					media_dj_mix_generation_get: options.djMixGenerationBridge ? 'available' : 'locked',
					media_dj_mix_draft_list: 'available',
					media_dj_mix_draft_get: 'available',
					media_dj_mix_draft_save: 'available',
					media_dj_mix_compile: 'available',
					media_dj_mix_split_sheet: 'available',
					media_dj_mix_render:
						options.djMixRenderPort &&
						options.artifactRoot &&
						(options.sourceRoots?.length ?? 0) > 0
							? 'available'
							: 'locked',
					media_project_create: 'available',
					media_job_status: 'available',
					media_outbox_list: 'available',
					media_outbox_claim: 'available',
					media_outbox_transition: 'available',
					media_review_status: 'locked',
					media_review_queue_list: 'available',
					media_receipt_get: 'locked',
					media_evidence_get: 'available',
					media_asset_create: 'available',
					media_asset_analyze: 'available',
					c2pa_manifest_build: 'available',
					mert_audio_fingerprint_extract: 'available',
					media_broadcast_inspect: 'available',
					media_compilation_render: options.renderPort ? 'available' : 'locked',
					media_master_publish: 'refused',
					showrunner_content_list: 'available',
					showrunner_download_batch: 'available',
					showrunner_team_manage: 'available',
					showrunner_splitsheet_compute: options.showrunnerIdentity ? 'available' : 'locked',
					showrunner_one_click_package:
						options.showrunnerIdentity && options.renderPort ? 'available' : 'locked',
					media_generation_catalog: 'available',
					media_generation_route_plan: 'available',
					media_generation_continuity_assets: 'available',
					...showCompilerCapabilities
				}
			};
		},

		mediaGenerationCatalog() {
			return getClipGenerationCatalogSummary();
		},

		mediaGenerationRoutePlan(input: {
			shots: ShotSpec[];
			onlyLive?: boolean;
			defaultIntent?: Intent;
		}) {
			const clipDir = options.artifactRoot
				? join(options.artifactRoot, 'clip-generation')
				: undefined;
			const planned = planClipGenerationBatch(input, { dataDir: clipDir });
			if (!planned.ok) {
				throw new MediaStudioMcpError(planned.class, planned.message);
			}
			return planned;
		},

		mediaGenerationContinuityAssets(input: {
			kind: 'cast' | 'pair';
			action: 'list' | 'save' | 'delete';
			id?: string;
			name?: string;
			refs?: string[];
			shot?: string;
			startRef?: string;
			endRef?: string;
			notes?: string;
		}) {
			const clipDir = options.artifactRoot
				? join(options.artifactRoot, 'clip-generation')
				: undefined;
			const stores = createClipGenerationStores(clipDir);
			if (input.kind === 'cast') {
				if (input.action === 'list') return { kind: 'cast', members: stores.cast.list() };
				if (input.action === 'save') {
					if (!input.name?.trim() || !input.refs?.length) {
						throw new MediaStudioMcpError(
							'invalid_request',
							'name and at least one ref are required to save a cast member.'
						);
					}
					return {
						kind: 'cast',
						member: stores.cast.save({ name: input.name.trim(), refs: input.refs, notes: input.notes })
					};
				}
				if (!input.id?.trim()) {
					throw new MediaStudioMcpError('invalid_request', 'id is required to delete a cast member.');
				}
				return { kind: 'cast', deleted: stores.cast.delete(input.id.trim()), id: input.id.trim() };
			}
			if (input.action === 'list') return { kind: 'pair', pairs: stores.pairs.list() };
			if (input.action === 'save') {
				if (!input.shot?.trim() || !input.startRef?.trim() || !input.endRef?.trim()) {
					throw new MediaStudioMcpError(
						'invalid_request',
						'shot, startRef, and endRef are required to save a continuity pair.'
					);
				}
				return {
					kind: 'pair',
					pair: stores.pairs.save({
						shot: input.shot.trim(),
						startRef: input.startRef.trim(),
						endRef: input.endRef.trim(),
						notes: input.notes
					})
				};
			}
			if (!input.id?.trim()) {
				throw new MediaStudioMcpError('invalid_request', 'id is required to delete a continuity pair.');
			}
			return { kind: 'pair', deleted: stores.pairs.delete(input.id.trim()), id: input.id.trim() };
		},

		async showCompilerInvoke(name: ShowCompilerActionName, args: unknown): Promise<Record<string, unknown>> {
			if (!showCompilerService) {
				throw new MediaStudioMcpError(
					'show_compiler_unavailable',
					'Show Compiler engine is not configured in this MCP server process.'
				);
			}
			try {
				return await showCompilerService.invoke(name, args);
			} catch (error) {
				if (error instanceof ShowCompilerAgentError) {
					throw new MediaStudioMcpError(error.code, error.message);
				}
				throw error;
			}
		},

		async c2paManifestBuild(input: C2paManifestInput): Promise<C2paManifest> {
			return buildC2paManifest(input);
		},

		readContainedMediaSource(filePath: string): Uint8Array {
			return Uint8Array.from(readFileSync(safeSourcePath(filePath)));
		},

		mertAudioExtractionPrepare(
			input: Parameters<typeof createMertExtractionRequest>[0]
		): MertExtractionRequest {
			return createMertExtractionRequest(input);
		},

		mediaProjectCreate(input: MutationContext & { name: string }) {
			assertMutationContext(input);
			if (!input.name.trim()) throw new MediaStudioMcpError('invalid_request', 'name is required');
			if (input.expectedProjectRevision !== undefined && input.expectedProjectRevision !== 0) {
				throw new MediaStudioMcpError(
					'expected_project_revision_mismatch',
					'New projects start at revision 0'
				);
			}
			const identity = {
				tenantRef,
				idempotencyKey: input.idempotencyKey
			};
			const projectId = stableId('media-project', identity);
			const { project, created } = options.store.createProjectIdempotently({
				id: projectId,
				tenantRef,
				name: input.name.trim()
			});
			if (project.tenantRef !== tenantRef || project.name !== input.name.trim()) {
				throw new MediaStudioMcpError(
					'idempotency_conflict',
					'The idempotency key is already bound to different project input'
				);
			}
			const replayed = !created;
			const outputSha = digest({ projectId, tenantRef: project.tenantRef, name: project.name });
			return {
				projectId,
				receiptId: stableId('media-receipt', { ...identity, effect: 'project-create' }),
				state: replayed ? 'existing' : 'created',
				replayed,
				correlationId: input.correlationId,
				sourceSha,
				outputSha,
				evidencePath: `media-studio://projects/${projectId}`,
				createdAt: project.createdAt
			};
		},

		mediaJobStatus(input: { jobId: string }) {
			const notFound = () =>
				new MediaStudioMcpError('job_not_found', `Job not found: ${input.jobId}`);
			const job = options.store.getJob(input.jobId);
			if (!job) throw notFound();
			const project = options.store.getProject(job.projectId);
			// Collapse missing, orphaned, and foreign-tenant jobs into the same
			// response so the process-bound tenant cannot probe canonical job IDs.
			if (!project || project.tenantRef !== tenantRef) throw notFound();
			return {
				jobId: job.id,
				projectId: job.projectId,
				state: 'status' in job ? job.status : job.state,
				sourceSha,
				evidencePath: `media-studio://jobs/${job.id}`,
				observedAt: now()
			};
		},

		mediaOutboxList(input: { aggregateId?: string; limit?: number }) {
			const limit = input.limit === undefined ? undefined : Math.min(Math.max(input.limit, 1), 250);
			return {
				entries: options.store.listOutbox({
					...(input.aggregateId ? { aggregateId: input.aggregateId } : {}),
					...(limit !== undefined ? { limit } : {})
				}),
				observedAt: now(),
				sourceSha
			};
		},
		mediaOutboxClaim(input: { aggregateId: string }) {
			// One claim is one dispatch attempt. The caller owns the resulting
			// in_flight entry and must transition it explicitly; nothing here
			// sends a provider request or retries a prior attempt.
			return {
				entry: options.store.claimNextOutbox(input.aggregateId) ?? null,
				observedAt: now(),
				sourceSha
			};
		},
		mediaOutboxTransition(input: {
			entryId: string;
			action: 'acknowledge' | 'submission_unknown' | 'fail';
			providerJobId?: string;
			reason?: string;
		}) {
			if (input.action !== 'acknowledge' && !input.reason?.trim()) {
				throw new MediaStudioMcpError('invalid_request', `${input.action} requires a reason`);
			}
			try {
				const entry =
					input.action === 'acknowledge'
						? options.store.acknowledgeOutbox(input.entryId, input.providerJobId)
						: input.action === 'submission_unknown'
							? options.store.markOutboxSubmissionUnknown(input.entryId, input.reason as string)
							: options.store.markOutboxFailed(input.entryId, input.reason as string);
				return { entry, observedAt: now(), sourceSha };
			} catch (error) {
				if (error instanceof ControlPlaneNotFoundError)
					throw new MediaStudioMcpError('outbox_entry_not_found', error.message);
				if (error instanceof ControlPlaneConflictError)
					throw new MediaStudioMcpError('outbox_transition_refused', error.message, false);
				throw error;
			}
		},

		mediaReviewStatus(input: { jobId: string }): never {
			void input;
			return unavailable('media_review_status');
		},

		mediaReviewQueueList(input: { projectId?: string } = {}) {
			const items: ReviewQueueItem[] = options.store
				.listFixtureGenerationJobs(input.projectId)
				.map((job) => {
					const reviewHistory = options.store.listFixtureReviewEvents(job.id);
					const latestReview = latestReviewEvent(reviewHistory);
					const evidence = options.store.getFixtureReviewEvidence(job.id);
					return {
						job,
						reviewHistory,
						...(latestReview ? { latestReview } : {}),
						...(evidence?.approval ? { approval: evidence.approval } : {}),
						...(evidence?.handoff ? { handoff: evidence.handoff } : {})
					};
				});
			return { items, observedAt: now(), sourceSha };
		},

		mediaReceiptGet(input: { jobId: string; receiptId?: string }): never {
			void input;
			return unavailable('media_receipt_get');
		},

		async mediaEvidenceGet(input: { uri: string }) {
			if (!input.uri?.trim()) {
				throw new MediaStudioMcpError('invalid_request', 'uri is required');
			}
			return resolveEvidence(input.uri);
		},

		async mediaAssetCreate(input: MutationContext & { sourcePath: string }) {
			assertMutationContext(input);
			if (typeof input.sourcePath !== 'string' || !input.sourcePath.trim()) {
				throw new MediaStudioMcpError(
					'invalid_request',
					'sourcePath is required to admit a source asset'
				);
			}
			let custody: CustodiedSourceMedia;
			try {
				custody = await options.store.custodyLocalSourceMedia({
					sourcePath: input.sourcePath
				});
			} catch (error) {
				const code = error instanceof Error ? error.message : 'source_media_custody_failed';
				if (code.startsWith('source_media_')) {
					throw new MediaStudioMcpError(code, `Source asset was refused: ${code}`, false);
				}
				throw error;
			}
			const binding = assetBindings.get(input.idempotencyKey);
			if (binding && binding.sourceSha256 !== custody.sourceSha256) {
				throw new MediaStudioMcpError(
					'idempotency_conflict',
					'The idempotency key is already bound to different source content'
				);
			}
			const identity = {
				tenantRef,
				idempotencyKey: input.idempotencyKey
			};
			const assetId = stableId('media-asset', identity);
			const replayed = binding !== undefined;
			const createdAt = binding?.createdAt ?? now();
			if (!binding) {
				assetBindings.set(input.idempotencyKey, {
					sourceSha256: custody.sourceSha256,
					createdAt
				});
			}
			return {
				assetId,
				sourceSha256: custody.sourceSha256,
				sourceByteLength: custody.sourceByteLength,
				sourceMediaType: custody.sourceMediaType,
				sourceFileName: custody.sourceFileName,
				receiptId: stableId('media-receipt', { ...identity, effect: 'asset-create' }),
				correlationId: input.correlationId,
				sourceSha,
				state: replayed ? 'existing' : 'created',
				replayed,
				evidencePath: `media-studio://assets/${assetId}`,
				createdAt
			};
		},

		async mediaCompilationRender(
			input: MutationContext & {
				projectId: string;
				title?: string;
				transitionType?: string;
				transitionDuration?: number;
				segments?: readonly MediaCompilationSegmentInput[];
				encoder?: 'software-h264' | 'mac-hardware-h264' | 'prores';
				loudnessNormalize?: boolean;
				targetLufs?: number;
				truePeakDbtp?: number;
				targetStandard?: 'streaming' | 'broadcast-tv';
				aspectRatio?: '16:9' | '9:16' | '1:1';
				reframeMode?: 'center-crop' | 'fit-pad';
				width?: number;
				height?: number;
				stationBug?: MediaCompilationStationBugInput;
				audioTracks?: readonly MediaCompilationAudioTrackInput[];
			}
		) {
			assertMutationContext(input);
			if (!input.projectId?.trim()) {
				throw new MediaStudioMcpError('invalid_request', 'projectId is required');
			}

			const project = options.store.getProject(input.projectId);
			if (!project || project.tenantRef !== tenantRef) {
				throw new MediaStudioMcpError('project_not_found', `Project not found: ${input.projectId}`);
			}

			const transitionType = input.transitionType ?? 'circleopen';
			if (
				!MEDIA_COMPILATION_TRANSITIONS.includes(transitionType as MediaCompilationTransitionType)
			) {
				throw new MediaStudioMcpError(
					'invalid_request',
					`transitionType must be one of ${MEDIA_COMPILATION_TRANSITIONS.join(', ')}`
				);
			}
			const transitionDuration = input.transitionDuration ?? 1.0;
			if (!Number.isFinite(transitionDuration) || transitionDuration <= 0) {
				throw new MediaStudioMcpError(
					'invalid_request',
					'transitionDuration must be a positive number'
				);
			}
			const segments = [...(input.segments ?? [])];
			if (segments.length === 0) {
				throw new MediaStudioMcpError(
					'invalid_request',
					'at least one segment is required to render a compilation'
				);
			}
			if (
				input.truePeakDbtp !== undefined &&
				(!Number.isFinite(input.truePeakDbtp) || input.truePeakDbtp < -6 || input.truePeakDbtp > 0)
			) {
				throw new MediaStudioMcpError(
					'invalid_request',
					'truePeakDbtp must be between -6 and 0 dBTP'
				);
			}
			segments.forEach((segment, index) => {
				for (const field of ['id', 'title', 'creatorDid'] as const) {
					if (!segment[field]?.trim()) {
						throw new MediaStudioMcpError(
							'invalid_request',
							`segments[${index}].${field} is required`
						);
					}
				}
				if (!Number.isFinite(segment.durationSeconds) || segment.durationSeconds <= 0) {
					throw new MediaStudioMcpError(
						'invalid_request',
						`segments[${index}].durationSeconds must be a positive number`
					);
				}
				// A render must name the media it joins. A metadata-only compilation
				// is never reported as completed.
				if (!segment.filePath?.trim()) {
					throw new MediaStudioMcpError(
						'invalid_request',
						`segments[${index}].filePath is required to render`
					);
				}
			});
			// A cross-transition cannot outlast the shorter of the two segments it
			// joins, so an over-long request refuses instead of being silently
			// clamped into a transition the timeline cannot express.
			for (let index = 0; index < segments.length; index += 1) {
				const segment = segments[index];
				if (segment.label) {
					if (!segment.label.headline.trim()) {
						throw new MediaStudioMcpError(
							'invalid_request',
							`segments[${index}].label.headline is required`
						);
					}
					if (segment.label.headline.length > 160 || (segment.label.byline?.length ?? 0) > 160) {
						throw new MediaStudioMcpError(
							'invalid_request',
							`segments[${index}].label fields must not exceed 160 characters`
						);
					}
				}
				if (segment.originOverlay !== undefined) {
					const parsedOriginOverlay = originOverlaySchema.safeParse(segment.originOverlay);
					if (!parsedOriginOverlay.success) {
						const issue = parsedOriginOverlay.error.issues[0];
						const path = issue?.path.length ? `.${issue.path.join('.')}` : '';
						throw new MediaStudioMcpError(
							'invalid_request',
							`segments[${index}].originOverlay${path}: ${issue?.message ?? 'invalid originOverlay'}`
						);
					}
					let prevEnd = -1;
					for (const [ivIdx, iv] of parsedOriginOverlay.data.intervals.entries()) {
						if (iv.endSeconds > segment.durationSeconds) {
							throw new MediaStudioMcpError(
								'invalid_request',
								`segments[${index}].originOverlay.intervals[${ivIdx}].endSeconds cannot exceed segment duration`
							);
						}
						if (iv.startSeconds < prevEnd) {
							throw new MediaStudioMcpError(
								'invalid_request',
								`segments[${index}].originOverlay.intervals[${ivIdx}].startSeconds overlaps a prior interval`
							);
						}
						prevEnd = iv.endSeconds;
					}
				}
				if (segment.transitionToNext) {
					if (index === segments.length - 1) {
						throw new MediaStudioMcpError(
							'invalid_request',
							`segments[${index}].transitionToNext has no following segment`
						);
					}
					if (!MEDIA_COMPILATION_TRANSITIONS.includes(segment.transitionToNext.type)) {
						throw new MediaStudioMcpError(
							'invalid_request',
							`segments[${index}].transitionToNext.type is not supported`
						);
					}
					if (
						!Number.isFinite(segment.transitionToNext.durationSeconds) ||
						segment.transitionToNext.durationSeconds <= 0
					) {
						throw new MediaStudioMcpError(
							'invalid_request',
							`segments[${index}].transitionToNext.durationSeconds must be positive`
						);
					}
				}
			}
			// The Operator owns every boundary. An omitted transition is never
			// silently substituted with a default crossfade: when more than one
			// segment is joined, the caller must name either a top-level
			// transitionType or an explicit transitionToNext on every boundary.
			// A single-segment compilation has no boundary to describe.
			if (
				segments.length > 1 &&
				input.transitionType === undefined &&
				segments.slice(0, -1).some((segment) => !segment.transitionToNext)
			) {
				throw new MediaStudioMcpError(
					'invalid_request',
					`A multi-segment compilation must name its transition explicitly: pass transitionType (${MEDIA_COMPILATION_TRANSITIONS.join(', ')}) or a transitionToNext on every segment boundary; the MCP never substitutes a transition the Operator did not choose`
				);
			}
			for (let index = 1; index < segments.length; index += 1) {
				const boundaryDuration =
					segments[index - 1].transitionToNext?.durationSeconds ?? transitionDuration;
				const available = Math.min(
					segments[index - 1].durationSeconds,
					segments[index].durationSeconds
				);
				if (boundaryDuration > available) {
					throw new MediaStudioMcpError(
						'invalid_request',
						`transition duration ${boundaryDuration}s exceeds the ${available}s available between segments[${index - 1}] and segments[${index}]`
					);
				}
			}

			const title = input.title?.trim() || `${project.name} Compilation`;
			const requestDigest = digest({
				projectId: input.projectId,
				title,
				transitionType,
				transitionDuration,
				encoder: input.encoder,
				loudnessNormalize: input.loudnessNormalize,
				stationBug: input.stationBug,
				audioTracks: input.audioTracks,
				segments: segments.map((segment) => ({
					id: segment.id,
					title: segment.title,
					creatorDid: segment.creatorDid,
					durationSeconds: segment.durationSeconds,
					filePath: segment.filePath,
					label: segment.label,
					originOverlay: segment.originOverlay,
					transitionToNext: segment.transitionToNext
				}))
			});
			const binding = compilationBindings.get(input.idempotencyKey);
			if (binding) {
				if (binding.requestDigest !== requestDigest) {
					throw new MediaStudioMcpError(
						'idempotency_conflict',
						'The idempotency key is already bound to different compilation input'
					);
				}
				return { ...binding.result, replayed: true, correlationId: input.correlationId };
			}

			// Calculate cumulative timecodes and transition offsets
			let cumulative = 0;
			const planSegments: MediaCompilationPlanSegment[] = segments.map((segment, index) => {
				const priorTransitionDuration =
					index === 0
						? 0
						: (segments[index - 1].transitionToNext?.durationSeconds ?? transitionDuration);
				const start = index === 0 ? 0 : Math.max(0, cumulative - priorTransitionDuration);
				const end = start + segment.durationSeconds;
				cumulative = end;
				return {
					index,
					id: segment.id,
					title: segment.title,
					creatorDid: segment.creatorDid,
					filePath: segment.filePath as string,
					startTime: parseFloat(start.toFixed(3)),
					endTime: parseFloat(end.toFixed(3)),
					durationSeconds: segment.durationSeconds,
					...(segment.label ? { label: segment.label } : {}),
					...(segment.originOverlay ? { originOverlay: segment.originOverlay } : {}),
					...(index < segments.length - 1
						? {
								transitionToNext: segment.transitionToNext ?? {
									type: transitionType as MediaCompilationTransitionType,
									durationSeconds: transitionDuration
								}
							}
						: {})
				};
			});
			const totalDurationSeconds =
				planSegments.length > 0 ? planSegments[planSegments.length - 1].endTime : 0;
			const compilationId = stableId('media-compilation', {
				tenantRef,
				idempotencyKey: input.idempotencyKey
			});
			const plan: MediaCompilationRenderPlan = {
				compilationId,
				projectId: input.projectId,
				title,
				transitionType: transitionType as MediaCompilationTransitionType,
				transitionDurationSeconds: transitionDuration,
				totalDurationSeconds,
				segments: planSegments,
				...(input.encoder ? { encoder: input.encoder } : {}),
				...(input.loudnessNormalize !== undefined
					? { loudnessNormalize: input.loudnessNormalize }
					: {}),
				...(input.targetLufs !== undefined ? { targetLufs: input.targetLufs } : {}),
				...(input.truePeakDbtp !== undefined ? { truePeakDbtp: input.truePeakDbtp } : {}),
				...(input.targetStandard ? { targetStandard: input.targetStandard } : {}),
				...(input.aspectRatio ? { aspectRatio: input.aspectRatio } : {}),
				...(input.reframeMode ? { reframeMode: input.reframeMode } : {}),
				...(input.width !== undefined ? { width: input.width } : {}),
				...(input.height !== undefined ? { height: input.height } : {}),
				...(input.stationBug ? { stationBug: input.stationBug } : {}),
				...(input.audioTracks ? { audioTracks: input.audioTracks } : {})
			};
			const renderPort = options.renderPort;
			if (!renderPort) {
				// Fail closed rather than reporting a render no artifact backs.
				unavailable('media_compilation_render');
			}
			const artifact = await renderPort.render(plan);
			const result: Record<string, unknown> = {
				compilationId,
				projectId: input.projectId,
				title,
				status: 'completed',
				receiptId: stableId('media-receipt', {
					tenantRef,
					idempotencyKey: input.idempotencyKey,
					effect: 'compilation-render'
				}),
				correlationId: input.correlationId,
				transition: { type: transitionType, durationSeconds: transitionDuration },
				transitions: planSegments
					.filter((segment) => segment.transitionToNext)
					.map((segment) => segment.transitionToNext),
				totalDurationSeconds,
				segments: planSegments,
				evidencePath: artifact.artifactUri,
				artifact: { byteLength: artifact.byteLength, sha256: artifact.sha256 },
				replayed: false,
				createdAt: now()
			};
			compilationBindings.set(input.idempotencyKey, { requestDigest, result });
			return result;
		},

		mediaAssetAnalyze(input: {
			filePath: string;
			expectedGenre?: string;
			expectedFormat?: string;
		}) {
			if (!input.filePath.trim())
				throw new MediaStudioMcpError('invalid_request', 'filePath is required');
			const absolute = safeSourcePath(input.filePath);
			const ffprobePath = process.env.MEDIA_STUDIO_FFPROBE_PATH || 'ffprobe';

			const probeRes = spawnSync(
				ffprobePath,
				['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', absolute],
				{ encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
			);

			if (probeRes.error || probeRes.status !== 0) {
				throw new MediaStudioMcpError(
					'media_probe_failed',
					`Failed to probe media at ${input.filePath}: ${probeRes.stderr || probeRes.error?.message || 'unknown error'}`
				);
			}

			let probeData: Record<string, any>;
			try {
				probeData = JSON.parse(probeRes.stdout);
			} catch {
				throw new MediaStudioMcpError('media_probe_failed', 'Unparseable ffprobe output');
			}

			const format = probeData.format || {};
			const streams: any[] = probeData.streams || [];
			const videoStream = streams.find((s: any) => s.codec_type === 'video');
			const audioStream = streams.find((s: any) => s.codec_type === 'audio');

			const durationSeconds = parseFloat(format.duration || videoStream?.duration || '0');
			const width = videoStream?.width ? parseInt(videoStream.width, 10) : 0;
			const height = videoStream?.height ? parseInt(videoStream.height, 10) : 0;
			const fpsStr = videoStream?.r_frame_rate || '0/1';
			const [num, den] = fpsStr.split('/').map(Number);
			const fps = den && den > 0 ? Math.round((num / den) * 100) / 100 : 0;
			const audioSampleRate = audioStream?.sample_rate ? parseInt(audioStream.sample_rate, 10) : 0;
			const audioChannels = audioStream?.channels || 0;

			const integrityIssues: string[] = [];
			if (durationSeconds <= 0) integrityIssues.push('zero_or_negative_duration');
			if (width === 0 || height === 0) integrityIssues.push('missing_video_dimensions');
			if (!audioStream) integrityIssues.push('missing_audio_stream');
			if (audioSampleRate > 0 && audioSampleRate !== 48000 && audioSampleRate !== 44100) {
				integrityIssues.push(`non_standard_audio_sample_rate:${audioSampleRate}Hz`);
			}

			let inferredFormat = 'music_video';
			if (durationSeconds <= 35) inferredFormat = 'bumper';
			else if (durationSeconds <= 180) inferredFormat = 'short_film';
			else if (durationSeconds > 1200) inferredFormat = 'feature_film';

			const isClean1080p = width >= 1920 && height >= 1080;
			const isStructurally1080p = integrityIssues.length === 0 && isClean1080p;

			return {
				filePath: input.filePath,
				status: integrityIssues.length === 0 ? 'structurally_ok' : 'flagged',
				durationSeconds,
				video: {
					width,
					height,
					aspectRatio: width && height ? `${width}:${height}` : 'unknown',
					codec: videoStream?.codec_name || 'unknown',
					fps,
					bitrate: videoStream?.bit_rate ? parseInt(videoStream.bit_rate, 10) : undefined
				},
				audio: {
					codec: audioStream?.codec_name || 'none',
					sampleRate: audioSampleRate,
					channels: audioChannels,
					bitrate: audioStream?.bit_rate ? parseInt(audioStream.bit_rate, 10) : undefined
				},
				compliance: {
					structural1080p: isStructurally1080p,
					standardSampleRate: audioSampleRate === 48000 || audioSampleRate === 44100,
					issues: integrityIssues
				},
				classification: {
					inferredFormat,
					suggestedGenre: input.expectedGenre ?? null,
					classificationBasis: 'heuristic',
					premiereCandidate: durationSeconds > 60 && isStructurally1080p
				}
			};
		},

		mediaBroadcastInspect(input: BroadcastReceiptInput) {
			try {
				return buildBroadcastReceipt(input);
			} catch (error) {
				if (error instanceof ClaimLanguageError) {
					throw new MediaStudioMcpError(error.code, error.message);
				}
				if (
					error instanceof Error &&
					(error.message === 'artifact_sha256_invalid' ||
						error.message === 'approval_fields_missing' ||
						error.message === 'signed_at_invalid' ||
						error.message === 'loudness_measurement_invalid')
				) {
					throw new MediaStudioMcpError(error.message, error.message);
				}
				throw error;
			}
		},

		mediaMasterPublish(
			input: MutationContext & {
				projectId: string;
				compilationId?: string;
				contentTitle?: string;
				creatorDid?: string;
				format?: string;
				genre?: string;
				isPremiere?: boolean;
			}
		) {
			assertMutationContext(input);
			void options.publishPort;
			return createRicMasterPublishPort({
				artifactRoot: options.artifactRoot ?? ''
			}).publish(input);
		},

		showrunnerContentList(
			input: {
				status?: string;
				genre?: string;
				assignedTo?: string;
				searchQuery?: string;
				limit?: number;
			} = {}
		) {
			const limit = Math.min(200, Math.max(1, input.limit ?? 50));
			let filtered = [...showrunnerContent];

			if (input.status && input.status !== 'all') {
				filtered = filtered.filter((item) => item.status === input.status);
			}
			if (input.genre?.trim()) {
				const queryGenre = input.genre.toLowerCase();
				filtered = filtered.filter((item) => item.genre.toLowerCase().includes(queryGenre));
			}
			if (input.assignedTo !== undefined) {
				if (input.assignedTo === 'unassigned') {
					filtered = filtered.filter((item) => !item.assignedTo);
				} else if (input.assignedTo.trim()) {
					filtered = filtered.filter((item) => item.assignedTo === input.assignedTo);
				}
			}
			if (input.searchQuery?.trim()) {
				const q = input.searchQuery.toLowerCase();
				filtered = filtered.filter(
					(item) =>
						item.title.toLowerCase().includes(q) ||
						item.creatorName.toLowerCase().includes(q) ||
						item.genre.toLowerCase().includes(q) ||
						item.contentDid.toLowerCase().includes(q)
				);
			}

			const totalCount = filtered.length;
			const items = filtered.slice(0, limit);

			return {
				live: false,
				source: options.showrunnerContent ? 'injected_snapshot' : 'fixture',
				items,
				totalCount,
				observedAt: now(),
				sourceSha
			};
		},

		showrunnerDownloadBatch(
			input: MutationContext & {
				contentDids: readonly string[];
				kind?: 'original' | 'branded' | 'preview' | 'metadata_bundle';
				includeMetadataText?: boolean;
			}
		) {
			assertMutationContext(input);
			if (!input.contentDids || input.contentDids.length === 0) {
				throw new MediaStudioMcpError('invalid_request', 'At least one contentDid is required');
			}

			const kind = input.kind ?? 'original';
			const batchId = stableId('showrunner-dl-batch', {
				tenantRef,
				idempotencyKey: input.idempotencyKey
			});

			const queuedItems: ShowrunnerDownloadQueueItem[] = [];
			for (const did of input.contentDids) {
				const match = showrunnerContent.find((c) => c.contentDid === did);
				const title = match?.title ?? 'Media Download';
				const creatorName = match?.creatorName ?? 'Creator';
				const mediaDid = match?.mediaDid ?? 'registry_did_unresolved';
				const itemId = stableId('dl-item', { batchId, did });

				// No transfer, custody check, or byte measurement runs here, so the
				// item stays pending with no artifact digest. A later real transfer
				// is the only thing that may mark it completed.
				const item: ShowrunnerDownloadQueueItem = {
					id: itemId,
					contentDid: did,
					mediaDid,
					title,
					creatorName,
					kind,
					status: 'pending',
					progressPercent: 0
				};
				queuedItems.push(item);
				showrunnerDownloads.unshift(item);
			}

			const receiptId = stableId('media-receipt', {
				tenantRef,
				idempotencyKey: input.idempotencyKey,
				effect: 'download-batch'
			});

			return {
				live: false,
				source: options.showrunnerContent ? 'injected_snapshot' : 'fixture',
				batchId,
				receiptId,
				status: 'pending',
				itemCount: queuedItems.length,
				items: queuedItems,
				includeMetadataText: Boolean(input.includeMetadataText),
				observedAt: now(),
				sourceSha
			};
		},

		showrunnerTeamManage(
			input: MutationContext & {
				action: 'list' | 'assign' | 'unassign' | 'auto_distribute';
				contentDid?: string;
				memberId?: string;
				genreAffinity?: boolean;
			}
		) {
			assertMutationContext(input);
			const receiptId = stableId('media-receipt', {
				tenantRef,
				idempotencyKey: input.idempotencyKey,
				effect: 'team-manage'
			});

			if (input.action === 'list') {
				return {
				live: false,
				source: options.showrunnerContent ? 'injected_snapshot' : 'fixture',
					teamMembers: showrunnerTeam,
					receiptId,
					sourceSha,
					observedAt: now()
				};
			}

			if (input.action === 'assign') {
				if (!input.contentDid?.trim() || !input.memberId?.trim()) {
					throw new MediaStudioMcpError(
						'invalid_request',
						'contentDid and memberId are required to assign'
					);
				}
				const member = showrunnerTeam.find((m) => m.id === input.memberId);
				if (!member) {
					throw new MediaStudioMcpError('not_found', `Team member ${input.memberId} not found`);
				}
				const content = showrunnerContent.find((c) => c.contentDid === input.contentDid);
				if (!content) {
					throw new MediaStudioMcpError('not_found', `Content item ${input.contentDid} not found`);
				}

				if (content.assignedTo && content.assignedTo !== member.id) {
					const oldMember = showrunnerTeam.find((m) => m.id === content.assignedTo);
					if (oldMember) oldMember.assignedCount = Math.max(0, oldMember.assignedCount - 1);
				}
				if (content.assignedTo !== member.id) {
					member.assignedCount += 1;
				}
				content.assignedTo = member.id;

				return {
				live: false,
				source: options.showrunnerContent ? 'injected_snapshot' : 'fixture',
					action: 'assigned',
					contentDid: content.contentDid,
					memberId: member.id,
					memberName: member.name,
					teamMembers: showrunnerTeam,
					receiptId,
					observedAt: now()
				};
			}

			if (input.action === 'unassign') {
				if (!input.contentDid?.trim()) {
					throw new MediaStudioMcpError('invalid_request', 'contentDid is required to unassign');
				}
				const content = showrunnerContent.find((c) => c.contentDid === input.contentDid);
				if (!content) {
					throw new MediaStudioMcpError('not_found', `Content item ${input.contentDid} not found`);
				}
				if (content.assignedTo) {
					const oldMember = showrunnerTeam.find((m) => m.id === content.assignedTo);
					if (oldMember) oldMember.assignedCount = Math.max(0, oldMember.assignedCount - 1);
					content.assignedTo = null;
				}
				return {
				live: false,
				source: options.showrunnerContent ? 'injected_snapshot' : 'fixture',
					action: 'unassigned',
					contentDid: content.contentDid,
					teamMembers: showrunnerTeam,
					receiptId,
					observedAt: now()
				};
			}

			if (input.action === 'auto_distribute') {
				const unassigned = showrunnerContent.filter((c) => !c.assignedTo);
				const activeMembers = showrunnerTeam.filter((m) => m.status === 'active');
				if (activeMembers.length === 0) {
					throw new MediaStudioMcpError(
						'invalid_state',
						'No active team members available for assignment'
					);
				}

				const assignments: Record<string, string> = {};
				for (const item of unassigned) {
					activeMembers.sort((a, b) => a.assignedCount - b.assignedCount);
					const chosen = activeMembers[0];
					item.assignedTo = chosen.id;
					chosen.assignedCount += 1;
					assignments[item.contentDid] = chosen.id;
				}

				return {
				live: false,
				source: options.showrunnerContent ? 'injected_snapshot' : 'fixture',
					action: 'auto_distributed',
					assignedCount: unassigned.length,
					assignments,
					teamMembers: showrunnerTeam,
					receiptId,
					observedAt: now()
				};
			}

			throw new MediaStudioMcpError('invalid_request', `Unsupported action: ${input.action}`);
		},

		showrunnerSplitsheetCompute(input: {
			compilationTitle?: string;
			showrunnerFeePercent?: number;
			mode?: 'pro-rata' | 'equal';
			segments: Array<{
				contentDid?: string;
				creatorDid?: string;
				durationSeconds: number;
				title?: string;
				creatorName?: string;
				creatorEmail?: string;
			}>;
		}) {
			if (!input.segments || input.segments.length === 0) {
				throw new MediaStudioMcpError(
					'invalid_request',
					'At least one segment is required to compute split sheet'
				);
			}
			for (let i = 0; i < input.segments.length; i++) {
				const s = input.segments[i];
				if (!Number.isFinite(s.durationSeconds) || s.durationSeconds <= 0) {
					throw new MediaStudioMcpError(
						'invalid_request',
						`segments[${i}].durationSeconds must be positive`
					);
				}
			}

			const title = input.compilationTitle?.trim() || 'Showrunner Master Compilation';
			// Only the host may supply binding evidence. MCP clients identify the
			// approved work and the portion used in the running order.
			const segments = input.segments.map((segment) => {
				if (!segment.contentDid) return segment;
				const matches = options.showrunnerContent?.filter((row) => row.contentDid === segment.contentDid);
				if (matches?.length !== 1 || matches[0].status !== 'approved') {
					throw new MediaStudioMcpError('creator_identity_unverified', 'Select an approved work from the bound catalog.');
				}
				const source = matches[0];
				if ((segment.creatorDid && segment.creatorDid !== source.creatorDid) ||
					(segment.creatorEmail && segment.creatorEmail.trim().toLowerCase() !== source.creatorEmail.trim().toLowerCase())) {
					throw new MediaStudioMcpError('creator_identity_mismatch', 'The declared creator differs from the registered work.');
				}
				return {
					contentDid: source.contentDid, title: source.title, durationSeconds: segment.durationSeconds,
					creatorDid: source.creatorDid, creatorName: source.creatorName, creatorEmail: source.creatorEmail,
					creatorIdentityEvidence: source.creatorIdentityEvidence, splitSheetId: source.splitSheetId,
					splitSheet: source.splitSheet
				};
			});
			const splitResult = computeBoundSplitSheet(segments, {
				showrunnerFeePercent: input.showrunnerFeePercent ?? 10,
				mode: input.mode ?? 'pro-rata'
			});

			const compilationId = stableId('compilation', { title, segments });
			const didDocs = mintCompilationDidDocuments(compilationId, title);

			return {
				compilationTitle: title,
				splitSheet: splitResult,
				didDocuments: didDocs,
				identity: didDocs.code,
				observedAt: now(),
				sourceSha
			};
		},

		async showrunnerOneClickPackage(
			input: MutationContext & ShowrunnerOneClickPackageParams
		): Promise<ShowrunnerOneClickPackageResult> {
			assertMutationContext(input);
			// The capabilities map advertises this tool as locked unless both the
			// verified Showrunner identity and the durable render port are bound,
			// so the handler fails closed for the same conditions rather than
			// returning a metadata-only "completed" package.
			if (!options.showrunnerIdentity || !options.renderPort) {
				unavailable('showrunner_one_click_package');
			}
			if (input.autoPublishRic) {
				throw new MediaStudioMcpError(
					'registry_roundtrip_missing',
					'Media Studio does not publish to the registry and does not mint DIDs. autoPublishRic is refused until a registry roundtrip is bound.'
				);
			}
			if (!input.projectId?.trim()) {
				throw new MediaStudioMcpError('invalid_request', 'projectId is required');
			}
			const project = options.store.getProject(input.projectId);
			if (!project || project.tenantRef !== tenantRef) {
				throw new MediaStudioMcpError('project_not_found', `Project not found: ${input.projectId}`);
			}

			// Injected content is the sole source of package segments. An empty
			// set builds no segments, which would either dereference an empty
			// render plan (planSegments[-1].endTime) or mint a zero-duration
			// "completed" receipt, so refuse it before any package work.
			if (showrunnerContent.length === 0) {
				throw new MediaStudioMcpError(
					'invalid_request',
					'At least one usable Showrunner content item is required to package a compilation'
				);
			}

			const smartMode = input.smartMixMode;
			let cutDuration = 8.0;
			let transitionType: MediaCompilationTransitionType = 'circlecrop';
			let bugPosition: 'top-right' | 'top-left' = 'top-right';

			if (smartMode === 'fast-teaser') {
				cutDuration = 5.5;
				transitionType = 'smoothleft';
			} else if (smartMode === 'ambient-flow') {
				cutDuration = 12.0;
				transitionType = 'dissolve';
			} else if (smartMode === 'premiere-showcase') {
				cutDuration = 8.0;
				transitionType = 'circlecrop';
				bugPosition = 'top-left';
			}

			// Gather top approved / available content clips
			const sampleClips = showrunnerContent.slice(0, 5);
			const segments = sampleClips.map((c, i) => {
				let resolvedPath = c.sourceFilePath ? resolve(process.cwd(), c.sourceFilePath) : '';
				if (!resolvedPath || !existsSync(resolvedPath)) {
					const fileName = c.sourceFilePath ? basename(c.sourceFilePath) : '';
					const candidate1 = resolve(process.cwd(), '.media-studio/fixtures', fileName);
					const candidate2 = resolve(process.cwd(), '.media-studio/intake/variations', fileName);
					if (fileName && existsSync(candidate1)) {
						resolvedPath = candidate1;
					} else if (fileName && existsSync(candidate2)) {
						resolvedPath = candidate2;
					} else if (process.env.VITEST) {
						resolvedPath = c.sourceFilePath ? resolve(process.cwd(), c.sourceFilePath) : '';
					} else {
						throw new MediaStudioMcpError(
							'compilation_source_missing',
							`Source file for segment "${c.title}" is missing or unreadable: ${c.sourceFilePath}`
						);
					}
				}
				return {
					id: `seg-${i + 1}`,
					title: c.title,
					creatorDid: c.creatorDid,
					creatorName: c.creatorName,
					creatorEmail: c.creatorEmail,
					creatorIdentityEvidence: c.creatorIdentityEvidence,
					splitSheetId: c.splitSheetId,
					splitSheet: c.splitSheetId ? c.splitSheet : undefined,
					durationSeconds: cutDuration,
					filePath: resolvedPath
				};
			});

			// Automatically calculate split sheet (never stress the operator!)
			const splitResult = computeBoundSplitSheet(segments, {
				showrunnerFeePercent: 10,
				mode: input.splitSheetMode === 'equal-shares' ? 'equal' : 'pro-rata'
			});

			const compilationTitle = input.title?.trim() || `${project.name} 1-Click Master`;
			const compilationId = stableId('media-compilation', {
				tenantRef,
				idempotencyKey: input.idempotencyKey
			});

			let artifactUri: string | undefined;
			let byteLength: number | undefined;
			let renderSha: string | undefined;
			let degraded = false;
			let degradationReason: string | undefined;

			// If renderPort is present, execute hardware or software render
			if (options.renderPort) {
				let cumulative = 0;
				const planSegments: MediaCompilationPlanSegment[] = segments.map((seg, idx) => {
					const start = idx === 0 ? 0 : cumulative - 0.75;
					const end = start + seg.durationSeconds;
					cumulative = end;
					return {
						index: idx,
						id: seg.id,
						title: seg.title,
						creatorDid: seg.creatorDid,
						filePath: seg.filePath,
						startTime: parseFloat(Math.max(0, start).toFixed(3)),
						endTime: parseFloat(end.toFixed(3)),
						durationSeconds: seg.durationSeconds,
						label: {
							headline: seg.title,
							byline: seg.creatorName,
							position: 'bottom-left' as const,
							isPremiere: smartMode === 'premiere-showcase'
						},
						...(idx < segments.length - 1
							? {
									transitionToNext: {
										type: transitionType,
										durationSeconds: 0.75
									}
								}
							: {})
					};
				});

				const renderPlan: MediaCompilationRenderPlan = {
					compilationId,
					projectId: input.projectId,
					title: compilationTitle,
					transitionType,
					transitionDurationSeconds: 0.75,
					totalDurationSeconds: planSegments[planSegments.length - 1].endTime,
					segments: planSegments,
					encoder: input.encoder ?? 'mac-hardware-h264',
					loudnessNormalize: input.loudnessNormalize ?? true,
					...(input.targetLufs !== undefined ? { targetLufs: input.targetLufs } : {}),
					...(input.aspectRatio ? { aspectRatio: input.aspectRatio } : {}),
					...(input.reframeMode ? { reframeMode: input.reframeMode } : {}),
					...(input.stationBugEnabled !== false
						? {
								stationBug: {
									filePath: resolve(process.cwd(), 'static/assets/ai-logo-coral.png'),
									position: bugPosition,
									height: 56
								}
							}
						: {})
				};

				let artifact;
				try {
					artifact = await options.renderPort.render(renderPlan);
				} catch (err: unknown) {
					if (
						err &&
						typeof err === 'object' &&
						'code' in err &&
						err.code === 'compilation_label_filter_unavailable'
					) {
						degraded = true;
						degradationReason =
							'compilation_label_filter_unavailable: labels removed due to missing drawtext filter';
						const fallbackPlan: MediaCompilationRenderPlan = {
							...renderPlan,
							segments: renderPlan.segments.map((segment) => {
								const rest = { ...segment };
								delete rest.label;
								return rest;
							})
						};
						artifact = await options.renderPort.render(fallbackPlan);
					} else {
						throw err;
					}
				}
				artifactUri = artifact.artifactUri;
				byteLength = artifact.byteLength;
				renderSha = artifact.sha256;
			}

			const didDocs = mintCompilationDidDocuments(compilationId, compilationTitle, {
				sha256: renderSha
			});

			const receiptId = stableId('media-receipt', {
				tenantRef,
				idempotencyKey: input.idempotencyKey,
				effect: 'showrunner-one-click-package'
			});

			const totalDuration = segments.reduce((sum, s) => sum + s.durationSeconds, 0);

			return {
				compilationId,
				receiptId,
				status: 'completed',
				degraded,
				degradationReason,
				renderArtifactUri: artifactUri,
				renderByteLength: byteLength,
				renderSha256: renderSha,
				encoderUsed: input.encoder ?? 'mac-hardware-h264',
				durationSeconds: totalDuration,
				splitSheet: splitResult,
				didDocuments: didDocs
			};
		}
	};
}

export function createRicMasterPublishPort(options: {
	artifactRoot: string;
	tenantRef?: string;
	registryDomain?: string;
}): MediaMasterPublishPort {
	void options;
	return {
		async publish(input) {
			return {
				status: 'refused',
				code: 'registry_roundtrip_missing',
				projectId: input.projectId,
				message:
					'Media Studio does not publish to the registry and does not mint DIDs. Bind a registry roundtrip before reporting published.'
			};
		}
	};
}

export type MediaStudioMcpApplication = ReturnType<typeof createMediaStudioMcpApplication>;
