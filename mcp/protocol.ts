// SPDX-License-Identifier: MIT
import { djMixStillMotionRequestSchema } from '../src/lib/server/dj-mix-still-motion.ts';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
	CallToolRequestSchema,
	ListToolsRequestSchema,
	type CallToolResult,
	type Tool
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { visualRecipeSchema } from '../src/lib/dj-mix/visual-recipe.ts';
import { djMixContinuityRequestSchema } from '../src/lib/server/dj-mix-continuity.ts';
import {
	djMixStoryCompileRequestSchema,
	djMixStoryPlaceRequestSchema
} from '../src/lib/server/dj-mix-story.ts';
import {
	djMixComfyRequestSchema,
	djMixComfySubmitSchema
} from '../src/lib/server/dj-mix-comfy-project.ts';

import {
	SHOW_COMPILER_ACTION_SCHEMAS,
	SHOW_COMPILER_OPERATOR_ACTIONS
} from '../src/lib/show-compiler/operator-actions.ts';
import type { ShowCompilerActionName } from '../src/lib/server/show-compiler/agent-service.ts';
import {
	MEDIA_COMPILATION_TRANSITIONS,
	MediaStudioMcpError,
	type MediaStudioMcpApplication
} from './media-studio.ts';
import { compilationDraftSchema, finalReviewSchema } from '../src/lib/compilation/draft.ts';
import { originOverlaySchema } from '../src/lib/media/compilation.ts';
import { reviewFilters, reviewSignals, reviewSorts } from '../src/lib/review-queue/branding.ts';
import {
	BRANDING_DECISIONS,
	BRANDING_CONTENT_TAGS,
	BRANDING_CONTEXT_FLAGS
} from '../src/lib/server/branding-reviews.ts';
import {
	publishingDestinationSchema,
	publishingHandoffRequest,
	publishingLaunchRecordRequest
} from '../src/lib/publishing/delivery.ts';

// Mirrors `dimensionSchema` in src/lib/media/compilation.ts: the renderer
// interpolates dimensions into an ffmpeg filtergraph, so the MCP wire must
// refuse odd, fractional, and oversized values exactly like HTTP does.
const renderDimension = z
	.number()
	.int()
	.refine(Number.isSafeInteger, 'dimension must be a safe integer')
	.min(64, 'dimension must be at least 64')
	.max(7680, 'dimension must be at most 7680')
	.refine((value) => value % 2 === 0, 'dimension must be even');

const renderTransition = z.object({
	type: z.enum(MEDIA_COMPILATION_TRANSITIONS),
	durationSeconds: z.number().finite().positive().max(3600)
});

interface SourceBoundTool {
	name: string;
	description: string;
	inputSchema: Tool['inputSchema'];
	parseAndInvoke(input: unknown): Promise<unknown>;
}

function defineTool<Schema extends z.ZodType>(
	name: string,
	description: string,
	schema: Schema,
	handler: (input: z.output<Schema>) => unknown
): SourceBoundTool {
	return {
		name,
		description,
		inputSchema: z.toJSONSchema(schema) as Tool['inputSchema'],
		async parseAndInvoke(input) {
			const parsed = await schema.safeParseAsync(input ?? {});
			if (!parsed.success) {
				throw new MediaStudioMcpError(
					'invalid_request',
					`Input validation error: ${z.prettifyError(parsed.error)}`
				);
			}
			return handler(parsed.data);
		}
	};
}

function sourceBoundError(sourceSha: string, error: unknown): CallToolResult {
	const normalized =
		error instanceof MediaStudioMcpError
			? error
			: new MediaStudioMcpError(
					'internal_error',
					error instanceof Error ? error.message : String(error)
				);
	return {
		content: [
			{
				type: 'text',
				text: JSON.stringify({
					ok: false,
					sourceSha,
					error: {
						code: normalized.code,
						message: normalized.message,
						retryable: normalized.retryable
					}
				})
			}
		],
		isError: true
	};
}

const djMixShotSchema = z.object({
	projectId: z.string().min(1),
	expectedRevision: z.number().int().positive(),
	seedAssetId: z.string().min(1),
	modelId: z.string().min(1),
	prompt: z.string().min(1).max(10000),
	durationSeconds: z.number().positive(),
	resolution: z.string().min(1),
	operationId: z.string().min(1).max(200),
	quoteId: z.string().optional()
});

export function createMediaStudioMcpServer(options: {
	application: MediaStudioMcpApplication;
	sourceSha: string;
}) {
	const mutationContext = {
		idempotencyKey: z.string().min(1).max(200),
		correlationId: z.string().min(1).max(200),
		expectedProjectRevision: z.number().int().nonnegative().optional()
	};
	const publishingProject = publishingLaunchRecordRequest.shape.projectId;
	const tools = [
		defineTool(
			'media_publishing_list',
			'List saved publishing releases and their review progress for this tenant.',
			z.strictObject({}),
			() => options.application.mediaPublishingList()
		),
		defineTool(
			'media_publishing_get',
			'Read the saved release revision, reviewed masters and operator-reported launch evidence.',
			z.strictObject({ projectId: publishingProject }),
			(input) => options.application.mediaPublishingGet(input)
		),
		defineTool(
			'media_publishing_destination',
			'Show delivery options and review blockers for one release and destination. Performs no upload.',
			z.strictObject({ projectId: publishingProject, destination: publishingDestinationSchema }),
			(input) => options.application.mediaPublishingDestination(input)
		),
		defineTool(
			'media_publishing_prepare_handoff',
			'Verify the exact saved revision and local master and artwork bytes, then return destination-scoped metadata. Performs no upload.',
			publishingHandoffRequest,
			(input) => options.application.mediaPublishingPrepareHandoff(input)
		),
		defineTool(
			'media_publishing_record_launch_check',
			'Record a specific observed Aethr or channel launch check against its saved release revision. Use only after observing the event or receiving the operator’s evidence. Performs no provider mutation.',
			publishingLaunchRecordRequest,
			(input) => options.application.mediaPublishingRecordLaunchCheck(input)
		),
		defineTool(
			'media_library_list',
			'Read and search the live local music library. Returns exact track/version hashes and pinned source music metadata; does not auto-link or infer cue times.',
			z
				.object({
					query: z.string().max(1000).optional(),
					trackId: z.string().max(300).optional(),
					versionId: z.string().max(300).optional()
				})
				.strict(),
			(input) => options.application.mediaLibraryList(input)
		),
		defineTool(
			'media_library_visual_recipe_save',
			'Save or explicitly clear separate reusable visual recipe metadata on the canonical library track using its exact source revision. Preserves original music prompt and provenance.',
			z
				.object({
					trackId: z.string().min(1).max(300),
					expectedRevision: z.number().int().nonnegative(),
					recipe: visualRecipeSchema.nullable()
				})
				.strict(),
			(input) => options.application.mediaLibraryVisualRecipeSave(input)
		),
		defineTool(
			'media_dj_mix_comfy_capabilities',
			'Check configured Comfy runtime and registered workflow/node/model readiness. Unavailable runtime or requirements remain explicit.',
			z.object({}).strict(),
			() => options.application.mediaDjMixComfyCapabilities()
		),
		defineTool(
			'media_dj_mix_story_compile',
			'Compile the saved audio-bound story into source-context prompts, confirmed cue locks, exact export-frame targets and readiness issues. Returns an immutable digest; does not submit video generation.',
			djMixStoryCompileRequestSchema,
			(input) => options.application.mediaDjMixStoryCompile(input)
		),
		defineTool(
			'media_dj_mix_story_place',
			'Place a verified completed story candidate at its frozen audio range. Preserves the audio master; refuses stale script, timing or provenance. Revision-fenced; never stretches or loops video.',
			djMixStoryPlaceRequestSchema,
			(input) => options.application.mediaDjMixStoryPlace(input)
		),
		defineTool(
			'media_dj_mix_still_motion_create',
			'Render a local editorial pan/zoom over an admitted still. Returns an exact-frame silent candidate with immutable source attribution and motion provenance. Uses local FFmpeg with no provider charge.',
			djMixStillMotionRequestSchema,
			(input) => options.application.mediaDjMixStillMotionCreate(input)
		),
		defineTool(
			'media_dj_mix_continuity_extract',
			'Extract a clean source frame from a custodied video for continuation. Records the parent hash and exact frame; does not claim motion continuity or submit generation.',
			djMixContinuityRequestSchema,
			(input) => options.application.mediaDjMixContinuityExtract(input)
		),
		defineTool(
			'media_dj_mix_provenance_get',
			'Read and verify an immutable generation, frame-extraction or editorial-motion provenance record and its output bytes.',
			z.object({ id: z.string().regex(/^prov-[a-f0-9]{64}$/) }).strict(),
			(input) => options.application.mediaDjMixProvenanceGet(input)
		),
		defineTool(
			'media_dj_mix_comfy_compile',
			'Compile a pinned saved track recipe, exact project revision, verified seed and registered workflow into a deterministic digest. Unknown metadata bindings block; does not submit compute.',
			djMixComfyRequestSchema.strict(),
			(input) => options.application.mediaDjMixComfyCompile(input)
		),
		defineTool(
			'media_dj_mix_comfy_submit',
			'Submit exactly the compiled digest with stable operation ID and explicit acknowledgement of unquoted compute cost. Asynchronous; never auto-selects or inserts output.',
			djMixComfySubmitSchema.strict(),
			(input) => options.application.mediaDjMixComfySubmit(input)
		),
		defineTool(
			'media_dj_mix_comfy_jobs',
			'List durable Comfy jobs owned by a project in the process-bound tenant.',
			z.object({ projectId: z.string().min(1).max(128) }).strict(),
			(input) => options.application.mediaDjMixComfyJobs(input)
		),
		defineTool(
			'media_dj_mix_comfy_poll',
			'Reconcile one owned workflow job and admit verified output to the local media bin. Does not insert a candidate into the timeline.',
			z
				.object({ projectId: z.string().min(1).max(128), jobId: z.string().min(1).max(200) })
				.strict(),
			(input) => options.application.mediaDjMixComfyPoll(input)
		),
		defineTool(
			'media_dj_mix_comfy_cancel',
			'Request supported cancellation of an owned workflow job. Cancellation is not a refund or proof that compute stopped.',
			z
				.object({ projectId: z.string().min(1).max(128), jobId: z.string().min(1).max(200) })
				.strict(),
			(input) => options.application.mediaDjMixComfyCancel(input)
		),

		defineTool(
			'media_compilation_draft_list',
			'List saved editable compilation drafts in the process-bound tenant. This is not broadcast approval.',
			z.object({}),
			() => options.application.mediaCompilationDraftList()
		),
		defineTool(
			'media_compilation_draft_get',
			'Read one canonical immutable draft revision, credits, source references and review holds. Read-only; does not claim, lock, or save the draft.',
			z.object({ projectId: z.string().min(1).max(200) }),
			(input) => options.application.mediaCompilationDraftGet(input)
		),
		defineTool(
			'media_compilation_draft_save',
			'Save draft edits with atomic revision fencing. Preserves custody and review holds; does not render, approve or publish.',
			z.object({
				projectId: z.string().min(1).max(200),
				expectedRevision: z.number().int().nonnegative(),
				draft: compilationDraftSchema
			}),
			(input) => options.application.mediaCompilationDraftSave(input)
		),

		defineTool(
			'media_dj_mix_audio_import',
			'Import one root-contained continuous recording into a new editable DJ mix project. Probes and hashes media; never replaces an existing project.',
			z.object({
				projectId: z.string().min(1).max(128),
				title: z.string().min(1).max(200),
				artist: z.string().min(1).max(200),
				sourcePath: z.string().min(1)
			}),
			(input) => options.application.mediaDjMixAudioImport(input)
		),
		defineTool(
			'media_dj_mix_asset_import',
			'Import and hash a root-contained image or video into the local media bin.',
			z.object({ sourcePath: z.string().min(1) }),
			(input) => options.application.mediaDjMixAssetImport(input)
		),
		defineTool(
			'media_dj_mix_asset_list',
			'List custodied local media bin assets for the bound tenant.',
			z.object({}),
			() => options.application.mediaDjMixAssetList()
		),
		defineTool(
			'media_dj_mix_audio_asset_import',
			'Admit a root-contained additional sound or callout into the audio bin without replacing the continuous recording. Hashes and probes immutable custody.',
			z.object({ sourcePath: z.string().min(1) }),
			(input) => options.application.mediaDjMixAudioAssetImport(input)
		),
		defineTool(
			'media_dj_mix_audio_analyze',
			'Measure waveform, RMS energy, spectral bands and energy-rise onsets from the saved recording. Does not infer lyrics or a beat grid and does not modify the draft.',
			z.object({ projectId: z.string().min(1), expectedRevision: z.number().int().positive() }),
			(input) => options.application.mediaDjMixAudioAnalyze(input)
		),
		defineTool(
			'media_dj_mix_audio_analysis_get',
			'Read an integrity-checked feature artifact associated with this project recording.',
			z.object({ projectId: z.string().min(1), analysisId: z.string().regex(/^[a-f0-9]{64}$/) }),
			(input) => options.application.mediaDjMixAudioAnalysisGet(input)
		),
		defineTool(
			'media_dj_mix_audio_detail',
			'Measure a bounded recording window at 10 ms resolution with source-bound waveform, energy bands and onset candidates. Does not infer beats or confirm musical structure; does not modify audio or draft.',
			z.object({
				projectId: z.string().min(1),
				startSeconds: z.number().finite().nonnegative(),
				endSeconds: z.number().finite().positive()
			}),
			(input) => options.application.mediaDjMixAudioDetail(input)
		),
		defineTool(
			'media_dj_mix_production_context',
			'Read the exact saved recording/chapter/source-lyric/design/reference context and live API readiness. Optionally page planned picture joins and confirmed timing. Candidate timing remains unreviewed; does not quote, submit, approve, or mutate.',
			z
				.object({
					projectId: z.string().min(1).max(200),
					expectedRevision: z.number().int().positive(),
					expectedSha256: z.string().regex(/^[a-f0-9]{64}$/),
					chapterOffset: z.number().int().min(0).optional(),
					chapterLimit: z.number().int().min(1).max(50).optional(),
					includeSourceText: z.boolean().optional(),
					annotationScope: z.enum(['project', 'chapters']).optional(),
					annotationOffset: z.number().int().nonnegative().optional(),
					annotationLimit: z.number().int().min(1).max(256).optional(),
					includeTransitionReview: z.boolean().optional(),
					transitionOffset: z.number().int().nonnegative().optional(),
					transitionLimit: z.number().int().min(1).max(256).optional()
				})
				.strict(),
			(input) => options.application.mediaDjMixProductionContext(input)
		),
		defineTool(
			'media_dj_mix_generation_capabilities',
			'Read actual live image-to-video model availability and supported settings. An unconfigured provider is reported unavailable.',
			z.object({}),
			() => options.application.mediaDjMixGenerationCapabilities()
		),
		defineTool(
			'media_dj_mix_generation_quote',
			'Quote one seed-image shot against a saved draft revision using the authenticated generation bridge.',
			djMixShotSchema,
			(input) => options.application.mediaDjMixGenerationQuote(input)
		),
		defineTool(
			'media_dj_mix_generation_submit',
			'Submit a previously quoted seed-image shot with a stable operation id. Returns a durable job; never claims a playable result before local media custody.',
			djMixShotSchema.extend({ quoteId: z.string().min(1) }),
			(input) => options.application.mediaDjMixGenerationSubmit(input)
		),
		defineTool(
			'media_dj_mix_generation_get',
			'Poll a project-scoped durable generation job; a completed asset can be inserted into the draft through media_dj_mix_draft_save.',
			z.object({ projectId: z.string().min(1), jobId: z.string().min(1) }),
			(input) => options.application.mediaDjMixGenerationGet(input)
		),
		defineTool(
			'media_dj_mix_draft_list',
			'List saved editable DJ mix drafts in the process-bound tenant with revision and duration. This is not broadcast approval.',
			z.object({}),
			() => options.application.mediaDjMixDraftList()
		),
		defineTool(
			'media_dj_mix_draft_get',
			'Read one canonical immutable DJ mix draft revision with its project and source references.',
			z.object({ projectId: z.string().min(1).max(200) }),
			(input) => options.application.mediaDjMixDraftGet(input)
		),
		defineTool(
			'media_dj_mix_draft_save',
			'Save DJ mix draft edits with atomic revision fencing. Audio source custody is immutable and is never replaced by draft editing.',
			z.object({
				projectId: z.string().min(1).max(200),
				expectedRevision: z.number().int().nonnegative(),
				draft: z.unknown()
			}),
			(input) => options.application.mediaDjMixDraftSave(input)
		),
		defineTool(
			'media_dj_mix_compile',
			'Compile a saved DJ mix draft into its render plan, split sheet, branding, tracklist and YouTube description. Does not render, approve or publish.',
			z.object({
				projectId: z.string().min(1).max(200),
				expectedRevision: z.number().int().positive().optional(),
				expectedSha256: z
					.string()
					.regex(/^[a-f0-9]{64}$/)
					.optional(),
				mixId: z
					.string()
					.regex(/^[a-z0-9][a-z0-9-]{2,80}$/)
					.optional(),
				showrunnerFeePercent: z.number().min(0).max(100).optional()
			}),
			(input) => options.application.mediaDjMixCompile(input)
		),
		defineTool(
			'media_dj_mix_split_sheet',
			'Compute the declared royalty split sheet for one DJ mix draft. Refuses when a track has no declared splits rather than inventing them.',
			z.object({
				projectId: z.string().min(1).max(200),
				showrunnerFeePercent: z.number().min(0).max(100).optional()
			}),
			(input) => options.application.mediaDjMixSplitSheet(input)
		),
		defineTool(
			'media_dj_mix_render',
			'Render one DJ mix draft and write its split sheet, branding, tracklist and YouTube description sidecars. Fails closed until the DJ mix render port is bound: a render is never reported complete without a backing artifact.',
			z.object({
				projectId: z.string().min(1).max(200),
				expectedRevision: z.number().int().positive(),
				expectedSha256: z.string().regex(/^[a-f0-9]{64}$/),
				mixId: z
					.string()
					.regex(/^[a-z0-9][a-z0-9-]{2,80}$/)
					.optional(),
				showrunnerFeePercent: z.number().min(0).max(100).optional(),
				durationLimitSeconds: z.number().positive().optional(),
				encoder: z.enum(['mac-hardware-h264', 'software-h264']).optional(),
				videoBitrate: z.string().max(32).optional()
			}),
			(input) => options.application.mediaDjMixRender(input)
		),
		defineTool(
			'media_compilation_final_review_get',
			'Read the saved Operator/Curator final review and every blocker that still prevents final export.',
			z.object({ projectId: z.string().min(1).max(200) }),
			(input) => options.application.mediaCompilationFinalReviewGet(input)
		),
		defineTool(
			'media_compilation_final_review_save',
			'Save the Operator/Curator final review, hold resolutions and mastering choices with revision fencing. Does not render or publish.',
			z.object({
				projectId: z.string().min(1).max(200),
				expectedRevision: z.number().int().nonnegative(),
				finalReview: finalReviewSchema
			}),
			(input) => options.application.mediaCompilationFinalReviewSave(input)
		),
		defineTool(
			'media_compilation_finalize',
			'Render the approved final wheel and emit the exact OCME playlist handoff. Requires both approvals, every hold resolved and confirm:true. It never publishes.',
			z.object({
				projectId: z.string().min(1).max(200),
				expectedRevision: z.number().int().nonnegative(),
				finalReview: finalReviewSchema.optional(),
				confirm: z.boolean().default(false)
			}),
			(input) => options.application.mediaCompilationFinalize(input)
		),
		defineTool(
			'media_branding_review_list',
			'List incoming videos with their proposed titles, artists, handles and the last SIGNAL research validation. Never invents a dossier.',
			z.object({
				filter: z.enum(reviewFilters).optional(),
				signal: z.enum(reviewSignals).optional(),
				sort: z.enum(reviewSorts).optional(),
				query: z.string().max(200).optional(),
				offset: z.number().int().min(0).optional(),
				limit: z.number().int().min(1).max(500).optional()
			}),
			(input) => options.application.mediaBrandingReviewList(input)
		),
		defineTool(
			'media_branding_review_save',
			'Save a curator label correction and decision with optimistic concurrency. Approve or reject only with explicit curator confirm:true. Approval requires expectedPreviewSha256 from the reviewed list item, a valid probe and SIGNAL research status verified or needs_review; approving unvalidated research refuses with branding_research_validation_required.',
			z.object({
				sourceSha256: z.string().min(1).max(128),
				sourcePath: z.string().min(1).max(4096),
				title: z.string().min(1).max(200),
				artist: z.string().min(1).max(200),
				handle: z.string().max(160).optional(),
				platform: z.string().max(40).optional(),
				template: z.string().max(120).optional(),
				expectedPreviewSha256: z
					.string()
					.regex(/^[a-f0-9]{64}$/)
					.optional(),
				expectedBatchId: z.string().uuid().optional(),
				decision: z.enum(BRANDING_DECISIONS).optional(),
				isPremiere: z.boolean().optional(),
				contentTags: z.array(z.enum(BRANDING_CONTENT_TAGS)).optional(),
				dismissedFlags: z.array(z.enum(BRANDING_CONTEXT_FLAGS)).optional(),
				confirm: z.boolean().optional(),
				note: z.string().max(2000).optional(),
				reviewerName: z.string().max(120).optional(),
				expectedUpdatedAt: z.string().nullable().optional()
			}),
			({ confirm, ...input }) => {
				if ((input.decision === 'approved' || input.decision === 'rejected') && confirm !== true) {
					throw new MediaStudioMcpError(
						'confirmation_required',
						'Confirm the curator decision with confirm:true.'
					);
				}
				return options.application.mediaBrandingReviewSave(input);
			}
		),
		defineTool(
			'media_branding_validate',
			'Validate incoming labels against the SIGNAL research corpus and persist the research status, dossier and sources. Uses the configured SIGNAL research URL.',
			z.object({ sourceShas: z.array(z.string()).optional() }),
			(input) => options.application.mediaBrandingValidate(input)
		),
		defineTool(
			'media_branding_research_topic_create',
			'Create a SIGNAL Research Monster topic for a creator or work whose label has no dossier. Requires confirm:true.',
			z.object({
				subject: z.string().min(1).max(200),
				featuredWork: z.string().max(200).optional(),
				confirm: z.boolean().default(false)
			}),
			(input) => options.application.mediaBrandingResearchTopic(input)
		),
		defineTool(
			'media_branding_rebrand',
			'Start the re-brand job for approved labels whose SIGNAL research is still verified or needs_review. Requires confirm:true; refuses with no_approved_branding when no selected label is approved and branding_research_validation_required when an approved label needs re-validation.',
			z.object({
				sourceShas: z.array(z.string()).optional(),
				confirm: z.boolean().default(false)
			}),
			(input) => options.application.mediaBrandingRebrand(input)
		),
		defineTool(
			'media_branding_job_status',
			'Read one durable re-brand job: progress, completed/failed counts, output folder and log tail. Read-only; does not start, retry, or cancel the job.',
			z.object({ jobId: z.string().min(1).max(200) }),
			(input) => options.application.mediaBrandingJobStatus(input)
		),
		defineTool(
			'media_branding_job_list',
			'List durable re-brand jobs newest-first with status and progress. Read-only; never starts, retries, or cancels a job.',
			z.object({}),
			() => options.application.mediaBrandingJobList()
		),
		defineTool(
			'media_capabilities_get',
			'Return installed Media Studio production adapters, tool availability, locks, and the exact source commit. Never returns secrets.',
			z.object({}),
			() => options.application.mediaCapabilitiesGet()
		),
		defineTool(
			'media_health_get',
			'Probe the local Media Studio runtime: source commit, platform, ffmpeg encoder capability and a checked-at timestamp. Reports `unknown` rather than guessing; never returns secrets and never claims hardware acceleration it cannot measure.',
			z.object({}),
			() => options.application.mediaHealthGet()
		),
		defineTool(
			'media_project_create',
			'Create or replay one creative project in the process-bound tenant using the canonical Studio control plane.',
			z.object({ ...mutationContext, name: z.string().min(1).max(200) }),
			(input) => options.application.mediaProjectCreate(input)
		),
		defineTool(
			'media_job_status',
			'Read one durable production generation or finishing job in the process-bound tenant. Read-only; returns tenant-scoped state, never provider secrets.',
			z.object({ jobId: z.string().min(1).max(200) }),
			(input) => options.application.mediaJobStatus(input)
		),
		defineTool(
			'media_outbox_list',
			'List durable outbox entries oldest-first, optionally scoped to one aggregate. Read-only; never claims or re-dispatches an entry.',
			z.object({
				aggregateId: z.string().min(1).max(200).optional(),
				limit: z.number().int().min(1).max(250).optional()
			}),
			(input) => options.application.mediaOutboxList(input)
		),
		defineTool(
			'media_outbox_claim',
			'Claim the next pending outbox entry for one aggregate as a single dispatch attempt, moving it to in_flight. Sends no provider request and never retries a prior attempt; transition the claimed entry explicitly.',
			z.object({ aggregateId: z.string().min(1).max(200) }),
			(input) => options.application.mediaOutboxClaim(input)
		),
		defineTool(
			'media_outbox_transition',
			'Acknowledge, mark submission_unknown, or fail one claimed outbox entry. Acknowledged evidence is immutable; submission_unknown and fail require a reason. Never sends a provider request or re-dispatches.',
			z.object({
				entryId: z.string().min(1).max(200),
				action: z.enum(['acknowledge', 'submission_unknown', 'fail']),
				providerJobId: z.string().min(1).max(200).optional(),
				reason: z.string().min(1).max(2000).optional()
			}),
			(input) => options.application.mediaOutboxTransition(input)
		),
		defineTool(
			'media_review_status',
			'Read digest-bound quality, approval, and RIC handoff evidence. Fails closed until the production review adapter is bound.',
			z.object({ jobId: z.string().min(1).max(200) }),
			(input) => options.application.mediaReviewStatus(input)
		),
		defineTool(
			'media_review_queue_list',
			'List the durable local review queue: generation jobs with review history, latest decision, approval and handoff evidence, optionally scoped to one project. Read-only; it does not record a review or approve a candidate.',
			z.object({ projectId: z.string().min(1).max(200).optional() }),
			(input) => options.application.mediaReviewQueueList(input)
		),
		defineTool(
			'media_receipt_get',
			'Read approval and RIC handoff receipts. Fails closed until the production receipt adapter is bound.',
			z.object({
				jobId: z.string().min(1).max(200),
				receiptId: z.string().min(1).max(200).optional()
			}),
			(input) => options.application.mediaReceiptGet(input)
		),
		defineTool(
			'media_evidence_get',
			'Resolve one media-studio:// evidence URI through the configured artifact root and local store: compilations/<id>/output.mp4, compilations/<id>/final-wheel.json, projects/<id>, jobs/<id>, or assets/<id>. Read-only; never reads outside configured roots and returns evidence_not_found for an unknown record.',
			z.object({ uri: z.string().min(1).max(4096) }),
			(input) => options.application.mediaEvidenceGet(input)
		),
		defineTool(
			'media_asset_create',
			'Admit a rights-cleared source asset from a path inside a configured intake root into verified, content-addressed custody. Admits custody only; it does not generate, render, approve, or publish. Provider-bound generation stays locked.',
			z.object({ ...mutationContext, sourcePath: z.string().min(1).max(4096) }),
			(input) => options.application.mediaAssetCreate(input)
		),
		defineTool(
			'media_compilation_render',
			'Render a deterministic multi-segment compilation with operator-authored labels and per-boundary transitions. Fails closed until the durable render port is bound: a compilation is never reported completed without a backing artifact.',
			z
				.object({
					...mutationContext,
					projectId: z.string().trim().min(1).max(200),
					title: z.string().trim().min(1).max(300).optional(),
					transitionType: z.enum(MEDIA_COMPILATION_TRANSITIONS).optional(),
					transitionDuration: z.number().finite().positive().max(3600).optional(),
					encoder: z.enum(['software-h264', 'mac-hardware-h264', 'prores']).optional(),
					loudnessNormalize: z.boolean().optional(),
					targetLufs: z.number().finite().min(-30).max(-9).optional(),
					truePeakDbtp: z.number().finite().min(-6).max(0).optional(),
					targetStandard: z.enum(['streaming', 'broadcast-tv']).optional(),
					aspectRatio: z.enum(['16:9', '9:16', '1:1']).optional(),
					reframeMode: z.enum(['center-crop', 'fit-pad']).optional(),
					width: renderDimension.optional(),
					height: renderDimension.optional(),
					stationBug: z
						.object({
							filePath: z.string().min(1),
							position: z.enum(['top-right', 'top-left', 'bottom-right', 'bottom-left']).optional(),
							height: z
								.number()
								.int()
								.min(16)
								.max(2160)
								.refine((value) => value % 2 === 0, 'height must be even')
								.optional()
						})
						.optional(),
					audioTracks: z
						.array(
							z.object({
								id: z.string().trim().min(1).max(200),
								filePath: z.string().min(1),
								role: z.enum(['voiceover', 'music', 'sfx', 'ambience']),
								volume: z.number().finite().min(0).max(2).optional(),
								duckMusic: z.boolean().optional()
							})
						)
						.max(16)
						.optional(),
					segments: z
						.array(
							z.object({
								id: z.string().trim().min(1).max(200),
								title: z.string().trim().min(1).max(200),
								creatorDid: z.string().trim().min(1).max(500),
								durationSeconds: z.number().finite().positive().max(86_400),
								filePath: z.string().min(1),
								label: z
									.object({
										headline: z.string().trim().min(1).max(160),
										byline: z.string().max(160).optional(),
										position: z
											.enum(['bottom-left', 'center', 'bottom-right', 'top-left'])
											.optional(),
										isPremiere: z.boolean().optional()
									})
									.optional(),
								originOverlay: originOverlaySchema.optional(),
								transitionToNext: renderTransition.optional()
							})
						)
						.min(1)
						.max(200)
				})
				.superRefine((input, ctx) => {
					// Mirrors `mediaCompilationRenderPlanSchema` in
					// src/lib/media/compilation.ts: every boundary names its own
					// transition, and a transition may not last as long as either
					// segment it joins. The HTTP plan schema refuses such a plan, so
					// the MCP wire must refuse it too.
					input.segments.forEach((segment, position) => {
						if (segment.originOverlay) {
							let prevEnd = -1;
							segment.originOverlay.intervals.forEach((iv, ivIdx) => {
								if (iv.endSeconds > segment.durationSeconds) {
									ctx.addIssue({
										code: 'custom',
										path: ['segments', position, 'originOverlay', 'intervals', ivIdx, 'endSeconds'],
										message: 'Origin overlay interval cannot exceed segment duration'
									});
								}
								if (iv.startSeconds < prevEnd) {
									ctx.addIssue({
										code: 'custom',
										path: ['segments', position, 'originOverlay', 'intervals', ivIdx, 'startSeconds'],
										message: 'Origin overlay intervals must not overlap'
									});
								}
								prevEnd = iv.endSeconds;
							});
						}
						if (position < input.segments.length - 1) {
							if (!segment.transitionToNext) {
								ctx.addIssue({
									code: 'custom',
									path: ['segments', position, 'transitionToNext'],
									message: 'Every segment boundary needs an explicit transition'
								});
								return;
							}
							const next = input.segments[position + 1];
							if (
								segment.transitionToNext.durationSeconds >= segment.durationSeconds ||
								segment.transitionToNext.durationSeconds >= next.durationSeconds
							) {
								ctx.addIssue({
									code: 'custom',
									path: ['segments', position, 'transitionToNext', 'durationSeconds'],
									message: 'Transition duration must be shorter than both neighbouring segments'
								});
							}
						} else if (segment.transitionToNext) {
							ctx.addIssue({
								code: 'custom',
								path: ['segments', position, 'transitionToNext'],
								message: 'The last segment cannot carry a transition'
							});
						}
					});
				}),
			(input) => options.application.mediaCompilationRender(input)
		),
		defineTool(
			'media_asset_analyze',
			'Analyze video context, technical integrity, audio streams, and genre metadata for a media file with a read-only ffprobe. It does not transcode, approve, or publish.',
			z.object({
				filePath: z.string().min(1).max(500),
				expectedGenre: z.string().optional(),
				expectedFormat: z.string().optional()
			}),
			(input) => options.application.mediaAssetAnalyze(input)
		),
		defineTool(
			'media_broadcast_inspect',
			'Return a local broadcast QC receipt built from caller-declared loudness values compared against target limits. No artifact probe runs and these values are caller-declared, not probed. This is not a registry publish; publish stays refused.',
			z.object({
				artifactSha256: z.string().min(1).max(128),
				integratedLufs: z.number(),
				truePeakDbtp: z.number(),
				target: z.enum(['ebu-r128-tv', 'atsc-a85', 'streaming-14']),
				signer: z.string().min(1).max(200),
				policy: z.string().min(1).max(200),
				scope: z.string().min(1).max(200),
				signedAt: z.string().min(1).max(40)
			}),
			(input) => options.application.mediaBroadcastInspect(input)
		),
		defineTool(
			'media_master_publish',
			'Refuse registry publish. Returns registry_roundtrip_missing until a real RIC roundtrip is bound. Does not mint DIDs.',
			z.object({
				...mutationContext,
				projectId: z.string().min(1).max(200),
				compilationId: z.string().optional(),
				contentTitle: z.string().optional(),
				creatorDid: z.string().optional(),
				format: z.string().optional(),
				genre: z.string().optional(),
				isPremiere: z.boolean().optional()
			}),
			(input) => options.application.mediaMasterPublish(input)
		),
		defineTool(
			'showrunner_content_list',
			'Query the injected Showrunner snapshot bound to this MCP process with status, genre, assignment, and search filters. It does not open a live Showrunner session and never invents a record.',
			z.object({
				status: z
					.enum(['draft', 'pending_review', 'approved', 'rejected', 'published', 'all'])
					.optional(),
				genre: z.string().optional(),
				assignedTo: z.string().optional(),
				searchQuery: z.string().optional(),
				limit: z.number().int().positive().max(200).optional()
			}),
			(input) => options.application.showrunnerContentList(input)
		),
		defineTool(
			'showrunner_download_batch',
			'Queue a batch download of source or branded media files from the injected Showrunner snapshot. Performs no live transfer, upload, or custody verification: every item stays pending with no artifact digest. Never publishes or mints DIDs.',
			z.object({
				...mutationContext,
				contentDids: z.array(z.string().min(1)).min(1),
				kind: z.enum(['original', 'branded', 'preview', 'metadata_bundle']).optional(),
				includeMetadataText: z.boolean().optional()
			}),
			(input) => options.application.showrunnerDownloadBatch(input)
		),
		defineTool(
			'showrunner_team_manage',
			'Inspect team members, reassign content submissions, or auto-distribute workload across reviewers in the injected Showrunner snapshot. It does not call a live Showrunner session or send notifications.',
			z.object({
				...mutationContext,
				action: z.enum(['list', 'assign', 'unassign', 'auto_distribute']),
				contentDid: z.string().optional(),
				memberId: z.string().optional(),
				genreAffinity: z.boolean().optional()
			}),
			(input) => options.application.showrunnerTeamManage(input)
		),
		defineTool(
			'showrunner_splitsheet_compute',
			'Estimate a compilation split from approved contentDid references and used seconds in the host-bound catalog. The client cannot provide identity evidence. Requires a verified Showrunner identity bound to this MCP tenant and verified OCME creator identity evidence per segment; otherwise refuses showrunner_identity_required, showrunner_identity_mismatch, or creator_identity_unverified. Does not publish or pay.',
			z.object({
				compilationTitle: z.string().optional(),
				showrunnerFeePercent: z.number().min(0).max(100).optional(),
				mode: z.enum(['pro-rata', 'equal']).optional(),
				segments: z
					.array(
						z.object({
							contentDid: z.string().trim().min(1).max(512).optional(),
							creatorDid: z.string().optional(),
							creatorName: z.string().optional(),
							creatorEmail: z.string().min(3).max(320).optional(),
							durationSeconds: z.number().positive(),
							title: z.string().optional()
						})
					)
					.min(1)
			}),
			(input) => options.application.showrunnerSplitsheetCompute(input)
		),
		defineTool(
			'showrunner_one_click_package',
			'Execute 1-click Showrunner package: smart mix styling, render, and split sheet. Requires both a verified Showrunner identity and a bound durable render port; otherwise it fails closed as locked. Registry publish is refused until a roundtrip is bound. Does not mint DIDs or publication receipts.',
			z.object({
				...mutationContext,
				projectId: z.string().min(1).max(200),
				title: z.string().min(1).max(200),
				smartMixMode: z.enum([
					'broadcast-prime',
					'fast-teaser',
					'ambient-flow',
					'premiere-showcase'
				]),
				encoder: z.enum(['software-h264', 'mac-hardware-h264', 'prores']).optional(),
				loudnessNormalize: z.boolean().optional(),
				stationBugEnabled: z.boolean().optional(),
				splitSheetMode: z
					.enum(['pro-rata-duration', 'equal-shares', 'showrunner-curator-split'])
					.optional(),
				autoPublishRic: z.boolean().optional()
			}),
			(input) => options.application.showrunnerOneClickPackage(input)
		),
		defineTool(
			'c2pa_manifest_build',
			'Build a C2PA dual-binding manifest for a media asset with cryptographic hard and soft bindings. Builds the manifest only; it does not sign with an external trust anchor or publish.',
			z.object({
				assetLocator: z.string().min(1),
				assetBytesBase64: z.string().min(1).optional(),
				filePath: z.string().min(1).optional(),
				manifestBoxUuid: z.string().optional(),
				softBinding: z.object({
					resolutionUri: z.string().min(1),
					algorithm: z.string().min(1),
					value: z.string().min(1)
				}),
				claimGenerator: z.string().min(1),
				createdAt: z.string().min(1).optional(),
				title: z.string().optional()
			}),
			async (input) => {
				let assetBytes: Uint8Array;
				if (input.assetBytesBase64) {
					assetBytes = Uint8Array.from(Buffer.from(input.assetBytesBase64, 'base64'));
				} else if (input.filePath) {
					assetBytes = options.application.readContainedMediaSource(input.filePath);
				} else {
					throw new MediaStudioMcpError(
						'invalid_request',
						'Either assetBytesBase64 or filePath is required'
					);
				}
				let manifestBoxUuid: Uint8Array | undefined;
				if (input.manifestBoxUuid) {
					const cleaned = input.manifestBoxUuid.replace(/-/g, '');
					if (/^[0-9a-fA-F]{32}$/.test(cleaned)) {
						manifestBoxUuid = Uint8Array.from(Buffer.from(cleaned, 'hex'));
					} else {
						manifestBoxUuid = Uint8Array.from(Buffer.from(input.manifestBoxUuid, 'base64'));
					}
				}
				const result = await options.application.c2paManifestBuild({
					assetLocator: input.assetLocator,
					assetBytes,
					manifestBoxUuid,
					softBinding: input.softBinding,
					claimGenerator: input.claimGenerator,
					createdAt: input.createdAt ?? new Date().toISOString(),
					title: input.title
				});
				return {
					...result,
					claimCborBase64: Buffer.from(result.claimCbor).toString('base64')
				};
			}
		),
		defineTool(
			'mert_audio_fingerprint_extract',
			'Prepare an off-edge MERT neural audio fingerprint extraction request with pinned model and pooling configuration.',
			z.object({
				assetLocator: z.string().min(1),
				sampleRateHz: z.number().int().positive().optional(),
				windowSeconds: z.number().positive().optional(),
				hopFraction: z.number().positive().max(1).optional(),
				pooling: z.enum(['mean', 'max', 'cls']).optional()
			}),
			(input) => options.application.mertAudioExtractionPrepare(input)
		),
		defineTool(
			'media_generation_catalog',
			'List the unified 14-model video generation capability catalog and intent routing table (@nexartis/media-generation).',
			z.object({}),
			() => options.application.mediaGenerationCatalog()
		),
		defineTool(
			'media_generation_route_plan',
			'Plan and cost-estimate a batch of generation shots against the daily spend ceiling without making external provider calls.',
			z.object({
				shots: z
					.array(
						z.object({
							board: z.string().optional(),
							prompt: z.string().min(1),
							intent: z.enum(['identity', 'long', 'dialogue', 'cheap', 'quality']).optional(),
							modelId: z.string().optional(),
							duration: z.number().positive().max(60).optional(),
							resolution: z.string().optional(),
							aspect: z.string().optional(),
							startImage: z.string().optional(),
							endImage: z.string().optional(),
							refs: z.array(z.string()).optional(),
							audioUrl: z.string().optional(),
							negative: z.string().optional(),
							seed: z.number().int().optional()
						})
					)
					.min(1),
				onlyLive: z.boolean().optional(),
				defaultIntent: z.enum(['identity', 'long', 'dialogue', 'cheap', 'quality']).optional()
			}),
			(input) => options.application.mediaGenerationRoutePlan(input)
		),
		defineTool(
			'media_generation_continuity_assets',
			'List, save, or delete reusable Cast identity locks and First/Last-Frame continuity pairs in the local clip-generation store.',
			z.object({
				kind: z.enum(['cast', 'pair']),
				action: z.enum(['list', 'save', 'delete']),
				id: z.string().optional(),
				name: z.string().optional(),
				refs: z.array(z.string()).optional(),
				shot: z.string().optional(),
				startRef: z.string().optional(),
				endRef: z.string().optional(),
				notes: z.string().optional()
			}),
			(input) => options.application.mediaGenerationContinuityAssets(input)
		),
		...SHOW_COMPILER_OPERATOR_ACTIONS.map((action) => {
			const name = action.name as ShowCompilerActionName;
			return defineTool(
				name,
				action.description,
				SHOW_COMPILER_ACTION_SCHEMAS[name],
				(input) => options.application.showCompilerInvoke(name, input)
			);
		})
	];
	// The capabilities map is the wire-visible registry of this control plane:
	// it must name exactly the tools this server registers, no more, no fewer.
	const registeredToolNames = tools.map((tool) => tool.name).sort();
	const declaredToolNames = Object.keys(options.application.mediaCapabilitiesGet().tools).sort();
	if (
		registeredToolNames.length !== declaredToolNames.length ||
		registeredToolNames.some((name, index) => name !== declaredToolNames[index])
	) {
		throw new Error(
			`media_studio_capability_registry_mismatch: registered=[${registeredToolNames.join(',')}] declared=[${declaredToolNames.join(',')}]`
		);
	}
	const toolsByName = new Map(tools.map((tool) => [tool.name, tool]));
	const server = new Server(
		{ name: 'showrunner-media-studio', version: '1.0.0' },
		{ capabilities: { tools: {} } }
	);

	server.setRequestHandler(ListToolsRequestSchema, () => ({
		tools: tools.map(({ name, description, inputSchema }) => ({
			name,
			description,
			inputSchema
		}))
	}));
	server.setRequestHandler(CallToolRequestSchema, async (request) => {
		try {
			if (request.params.task) {
				throw new MediaStudioMcpError(
					'invalid_request',
					'Task-augmented tool calls are not supported'
				);
			}
			const tool = toolsByName.get(request.params.name);
			if (!tool) {
				throw new MediaStudioMcpError('invalid_request', `Tool not found: ${request.params.name}`);
			}
			const payload = await tool.parseAndInvoke(request.params.arguments);
			return {
				content: [
					{
						type: 'text',
						text: JSON.stringify({
							ok: true,
							sourceSha: options.sourceSha,
							...(payload as Record<string, unknown>)
						})
					}
				]
			};
		} catch (error) {
			return sourceBoundError(options.sourceSha, error);
		}
	});

	return server;
}
