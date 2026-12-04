// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { z } from 'zod';

const compId = z.string().regex(/^comp-\d{2}$/u);
const revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const mediaId = z.string().min(1).max(4096);
const index = z.number().int().nonnegative();
const target = z.discriminatedUnion('kind', [
	z
		.object({
			kind: z.literal('playlist'),
			index,
			itemKind: z.enum(['clip', 'bumper', 'opening', 'signoff', 'premiere']).optional()
		})
		.strict(),
	z.object({ kind: z.literal('premiere'), clipId: mediaId }).strict(),
	z.object({ kind: z.literal('opening') }).strict(),
	z.object({ kind: z.literal('signoff') }).strict()
]);

export const SHOW_COMPILER_ACTION_SCHEMAS = {
	dj_sets_inspect: z.object({ compId: compId.optional() }).strict(),
	dj_sets_list_catalog: z
		.object({
			query: z.string().max(300).optional(),
			kind: z.enum(['clip', 'bumper']).optional(),
			genre: z.string().max(120).optional(),
			safety: z.enum(['clear', 'attention']).optional(),
			missingMetadata: z.boolean().optional(),
			offset: index.default(0),
			limit: z.number().int().min(1).max(200).default(50)
		})
		.strict(),
	dj_sets_sync_local: z.object({ confirm: z.literal(true) }).strict(),
	dj_sets_save_corrections: z
		.object({
			confirm: z.literal(true),
			expectedRevision: revision,
			updates: z.record(z.string(), z.record(z.string(), z.unknown()))
		})
		.strict(),
	dj_sets_programming_audit: z.object({}).strict(),
	dj_sets_bumper_options: z.object({ compId }).strict(),
	dj_sets_replace_bumper: z
		.object({
			compId,
			expectedRevision: revision,
			index,
			currentBumperId: mediaId,
			replacementId: mediaId,
			confirm: z.literal(true).optional()
		})
		.strict(),
	dj_sets_replacement_options: z
		.object({
			compId,
			target,
			query: z.string().max(4096).optional(),
			offset: index.default(0),
			limit: z.number().int().min(1).max(100).default(50)
		})
		.strict(),
	dj_sets_replace_item: z
		.object({
			compId,
			target,
			expectedRevision: revision,
			currentId: mediaId.nullable(),
			replacementId: mediaId.nullable(),
			confirm: z.literal(true).optional()
		})
		.strict(),
	dj_sets_preview: z
		.object({
			compilation: z.record(z.string(), z.unknown()),
			expectedRevision: revision.optional()
		})
		.strict(),
	dj_sets_create_compilation: z
		.object({
			confirm: z.literal(true),
			expectedRevision: revision,
			title: z.string().trim().min(1).max(200)
		})
		.strict(),
	dj_sets_save_compilation: z
		.object({
			confirm: z.literal(true),
			expectedRevision: revision,
			compilation: z.record(z.string(), z.unknown())
		})
		.strict(),
	dj_sets_render: z
		.object({
			confirm: z.literal(true),
			expectedRevision: revision,
			compId,
			expectedDigest: digest,
			purpose: z.enum(['broadcast', 'review']).default('broadcast'),
			audio: z.boolean().default(true),
			video: z.boolean().default(false),
			target: z.enum(['broadcast', 'publication']).default('broadcast')
		})
		.strict(),
	dj_sets_render_status: z
		.object({ log: z.string().regex(/^render-jobs\/[0-9T-Z-]+-[0-9a-f-]{36}\.log$/u) })
		.strict(),
	dj_sets_render_queue_list: z.object({}).strict(),
	dj_sets_remove_render_job: z
		.object({
			log: z.string().regex(/^render-jobs\/[0-9T-Z-]+-[0-9a-f-]{36}\.log$/u),
			confirm: z.literal(true)
		})
		.strict(),
	dj_sets_search_showrunner_library: z
		.object({
			query: z.string().max(300).default(''),
			kind: z.enum(['clip', 'bumper']).optional(),
			offset: index.default(0),
			cacheOnly: z.boolean().default(false),
			published: z.boolean().default(false)
		})
		.strict(),
	dj_sets_download_showrunner_video: z.object({ key: digest, confirm: z.literal(true) }).strict(),
	dj_sets_showrunner_download_status: z.object({ key: digest }).strict(),
	dj_sets_export_showrunner_playlist: z
		.object({
			expectedRevision: revision,
			expectedDigest: digest,
			compId,
			handoff: z.boolean().default(false)
		})
		.strict(),
	dj_sets_prepare_delivery: z
		.object({
			confirm: z.literal(true),
			expectedRevision: revision,
			expectedDigest: digest.optional(),
			compId
		})
		.strict()
} as const;

const DESCRIPTIONS: Record<keyof typeof SHOW_COMPILER_ACTION_SCHEMAS, string> = {
	dj_sets_inspect:
		'Read the saved revision, current plan and last render. Use compId to inspect one show.',
	dj_sets_list_catalog:
		'Search and filter the local Show Compiler media catalog (clips and bumpers) with creator, DID, duration, safety, and metadata gap status.',
	dj_sets_sync_local:
		'Sync newly downloaded and branded local videos into the Show Compiler catalog, hydrating bumper classifications and creator DIDs. Requires confirm:true.',
	dj_sets_save_corrections:
		'Save operator-directed metadata corrections (creatorName, creatorDid, contentDid, genre, label, review) at expectedRevision. Requires confirm:true.',
	dj_sets_programming_audit:
		'Read source roles, programming issues and prepared source composition. Does not approve or modify programming.',
	dj_sets_bumper_options:
		'Read replaceable bumper positions and eligible catalog choices for one saved playlist. Position indices are zero-based. Returns the saved revision.',
	dj_sets_replace_bumper:
		'Preview a bumper replacement against a saved revision and expected slot. Only the selected slot changes. The same bumper may appear in other slots. Use confirm:true to save a valid preview.',
	dj_sets_replacement_options:
		'Search replacement choices for one cue in a saved compilation. Target a zero-based playlist index, a premiere by clip ID, the opening or the sign-off. Returns the current media ID (null for an empty opening or sign-off) and revision.',
	dj_sets_replace_item:
		'Preview one cue replacement at the expected revision and current media ID. Use null as replacementId to remove a row or a legacy bookend. To choose a different catalog, give the row a new itemKind. Use confirm:true to save a valid preview.',
	dj_sets_preview:
		'Preview the whole selected order, its exact runtime, programming findings and delivery metadata without saving. Pass expectedRevision to check against an exact saved lineup.',
	dj_sets_create_compilation:
		'Create an empty compilation with the Operator’s title at expectedRevision. Requires explicit confirm:true.',
	dj_sets_save_compilation:
		'Save exactly one Operator-directed compilation against expectedRevision. Requires explicit confirm:true. Other shows are preserved.',
	dj_sets_render:
		'Render one saved compilation at expectedRevision and expectedDigest. Purpose review creates a local review cut outside the broadcast outputs. Requires Operator direction and confirm:true.',
	dj_sets_render_status: 'Read the durable status of the exact render job returned by dj_sets_render.',
	dj_sets_render_queue_list: 'List recent render jobs and their durable statuses.',
	dj_sets_remove_render_job:
		'Remove a finished job from the queue while preserving its master and render evidence. Running jobs cannot be removed.',
	dj_sets_search_showrunner_library:
		'Search the private Showrunner library, the published gallery (published:true), or the local metadata cache (cacheOnly:true).',
	dj_sets_download_showrunner_video:
		'Queue an exact branded Showrunner media item for verified local cache admission. Returns a job, never changes the running order.',
	dj_sets_showrunner_download_status:
		'Read Showrunner download progress and the catalog item once local verification finishes.',
	dj_sets_export_showrunner_playlist:
		'Read the registered Showrunner track list and the full timecoded programme for one saved revision. Unregistered works are reported separately.',
	dj_sets_prepare_delivery:
		'Prepare a versioned local master and cue sheet at expectedRevision. Pass expectedDigest to pin the exact reviewed compilation plan, and confirm:true to write the package.'
};

const READ_ONLY_ACTIONS = new Set([
	'dj_sets_inspect',
	'dj_sets_list_catalog',
	'dj_sets_programming_audit',
	'dj_sets_bumper_options',
	'dj_sets_replacement_options',
	'dj_sets_preview',
	'dj_sets_render_status',
	'dj_sets_render_queue_list',
	'dj_sets_export_showrunner_playlist',
	'dj_sets_search_showrunner_library',
	'dj_sets_showrunner_download_status'
]);

/** Structured Operator/Agent action catalogue shared by MCP and the SvelteKit show-compiler surface. */
export const SHOW_COMPILER_OPERATOR_ACTIONS = Object.entries(SHOW_COMPILER_ACTION_SCHEMAS).map(
	([name, schema]) => ({
		name,
		description: DESCRIPTIONS[name as keyof typeof DESCRIPTIONS],
		inputSchema: z.toJSONSchema(schema, { io: 'input' }),
		annotations: {
			readOnlyHint: READ_ONLY_ACTIONS.has(name),
			destructiveHint: false,
			openWorldHint: false
		}
	})
);
