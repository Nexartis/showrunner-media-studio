// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { playlistBumperChoices, replaceCompilationItem, replacementSlot, searchReplacementChoices } from './dj-sets-runtime.mjs';

const compId = z.string().regex(/^comp-\d{2}$/u);
const revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const mediaId = z.string().min(1).max(4096);
const index = z.number().int().nonnegative();
const target = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('playlist'), index, itemKind: z.enum(['clip', 'bumper', 'opening', 'signoff', 'premiere']).optional() }).strict(),
	z.object({ kind: z.literal('premiere'), clipId: mediaId }).strict(),
	z.object({ kind: z.literal('opening') }).strict(),
	z.object({ kind: z.literal('signoff') }).strict()
]);
const schemas = {
	dj_sets_inspect: z.object({ compId: compId.optional() }).strict(),
	dj_sets_programming_audit: z.object({}).strict(),
	dj_sets_bumper_options: z.object({ compId }).strict(),
	dj_sets_replace_bumper: z.object({
		compId, expectedRevision: revision, index,
		currentBumperId: mediaId, replacementId: mediaId,
		confirm: z.literal(true).optional()
	}).strict(),
	dj_sets_replacement_options: z.object({
		compId, target, query: z.string().max(4096).optional(),
		offset: index.default(0), limit: z.number().int().min(1).max(100).default(50)
	}).strict(),
	dj_sets_replace_item: z.object({
		compId, target, expectedRevision: revision, currentId: mediaId.nullable(), replacementId: mediaId.nullable(),
		confirm: z.literal(true).optional()
	}).strict(),
	dj_sets_preview: z.object({ compilation: z.record(z.string(), z.unknown()), expectedRevision: revision.optional() }).strict(),
	dj_sets_create_compilation: z.object({
		confirm: z.literal(true), expectedRevision: revision, title: z.string().trim().min(1).max(200)
	}).strict(),
	dj_sets_save_compilation: z.object({
		confirm: z.literal(true), expectedRevision: revision,
		compilation: z.record(z.string(), z.unknown())
	}).strict(),
	dj_sets_render: z.object({
		confirm: z.literal(true), expectedRevision: revision, compId,
		expectedDigest: digest, purpose: z.enum(['broadcast', 'review']).default('broadcast'), audio: z.boolean().default(true),
		video: z.boolean().default(false), target: z.enum(['broadcast', 'publication']).default('broadcast')
	}).strict(),
	dj_sets_render_status: z.object({ log: z.string().regex(/^render-jobs\/[0-9T-Z-]+-[0-9a-f-]{36}\.log$/u) }).strict(),
	dj_sets_render_queue_list: z.object({}).strict(),
	dj_sets_remove_render_job: z.object({
		log: z.string().regex(/^render-jobs\/[0-9T-Z-]+-[0-9a-f-]{36}\.log$/u), confirm: z.literal(true)
	}).strict(),
	dj_sets_search_showrunner_library: z.object({
		query: z.string().max(300).default(''), kind: z.enum(['clip', 'bumper']).optional(),
		offset: index.default(0), cacheOnly: z.boolean().default(false), published: z.boolean().default(false)
	}).strict(),
	dj_sets_download_showrunner_video: z.object({ key: digest, confirm: z.literal(true) }).strict(),
	dj_sets_showrunner_download_status: z.object({ key: digest }).strict(),
	dj_sets_export_showrunner_playlist: z.object({ expectedRevision: revision, expectedDigest: digest, compId, handoff: z.boolean().default(false) }).strict(),
	dj_sets_prepare_delivery: z.object({ confirm: z.literal(true), expectedRevision: revision, expectedDigest: digest.optional(), compId }).strict()
};
const descriptions = {
	dj_sets_inspect: 'Read the standalone DJ Sets saved revision, current plan and last render. Use compId to inspect one show.',
	dj_sets_programming_audit: 'Read source roles, programming issues and prepared source composition. Does not approve or modify programming.',
	dj_sets_bumper_options: 'Read replaceable bumper positions and eligible catalog choices for one saved playlist. Position indices are zero-based. Returns the saved revision.',
	dj_sets_replace_bumper: 'Preview a bumper replacement against a saved revision and expected slot. Only the selected slot changes. The same bumper may appear in other slots. Use confirm:true to save a valid preview.',
	dj_sets_replacement_options: 'Search replacement choices for one cue in a saved compilation. Target a zero-based playlist index, a premiere by clip ID, the opening or the sign-off. Returns the current media ID (null for an empty opening or sign-off) and revision.',
	dj_sets_replace_item: 'Preview one cue replacement at the expected revision and current media ID. Use null as replacementId to remove a row or a legacy bookend. To choose a different catalog, give the row a new itemKind. Use confirm:true to save a valid preview.',
	dj_sets_preview: 'Preview the whole selected order, its exact runtime, programming findings and delivery metadata without saving. Pass expectedRevision to check against an exact saved lineup.',
	dj_sets_create_compilation: 'Create an empty compilation with the Operator’s title at expectedRevision. Requires explicit confirm:true.',
	dj_sets_save_compilation: 'Save exactly one Operator-directed compilation against expectedRevision. Requires explicit confirm:true. Other shows are preserved.',
	dj_sets_render: 'Render one saved compilation at expectedRevision and expectedDigest. Purpose review creates a local review cut outside the broadcast outputs. Requires Operator direction and confirm:true.',
	dj_sets_render_status: 'Read the durable status of the exact render job returned by dj_sets_render.',
	dj_sets_render_queue_list: 'List recent render jobs and their durable statuses.',
	dj_sets_remove_render_job: 'Remove a finished job from the queue while preserving its master and render evidence. Running jobs cannot be removed.',
	dj_sets_search_showrunner_library: 'Search the private Showrunner library, the published gallery (published:true), or the local metadata cache (cacheOnly:true).',
	dj_sets_download_showrunner_video: 'Queue an exact branded Showrunner media item for verified local cache admission. Returns a job, never changes the running order.',
	dj_sets_showrunner_download_status: 'Read Showrunner download progress and the catalog item once local verification finishes.',
	dj_sets_export_showrunner_playlist: 'Read the registered Showrunner track list and the full timecoded programme for one saved revision. Unregistered works are reported separately.',
	dj_sets_prepare_delivery: 'Prepare a versioned local master and cue sheet at expectedRevision. Pass expectedDigest to pin the exact reviewed compilation plan, and confirm:true to write the package.'
};
/** Structured Operator/Agent action catalogue shared by MCP and the editor HTTP surface. */
export const DJ_SETS_OPERATOR_ACTIONS = Object.entries(schemas).map(([name, schema]) => ({
	name,
	description: descriptions[/** @type {keyof typeof descriptions} */ (name)],
	inputSchema: z.toJSONSchema(schema, { io: 'input' }),
	annotations: {
		readOnlyHint: ['dj_sets_inspect', 'dj_sets_programming_audit', 'dj_sets_bumper_options', 'dj_sets_replacement_options', 'dj_sets_preview', 'dj_sets_render_status', 'dj_sets_render_queue_list', 'dj_sets_export_showrunner_playlist', 'dj_sets_search_showrunner_library', 'dj_sets_showrunner_download_status'].includes(name),
		destructiveHint: false,
		openWorldHint: false
	}
}));

/** @param {string} value */
export function localEditorOrigin(value) {
	const url = new URL(value);
	if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
		url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
		throw new Error('dj_sets_editor_origin_invalid');
	}
	return url.origin;
}

/** @param {string} origin @param {typeof fetch} [transport] */
export function createDjSetsAgentService(origin, transport = fetch) {
	const base = localEditorOrigin(origin);
	/** @param {string} route @param {'GET'|'POST'|'PUT'|'DELETE'} [method] @param {unknown} [body] */
	async function request(route, method = 'GET', body) {
		const response = await transport(base + route, {
			method, redirect: 'error', signal: AbortSignal.timeout(180_000),
			headers: { 'content-type': 'application/json', origin: base },
			...(body === undefined ? {} : { body: JSON.stringify(body) })
		});
		const value = await response.json();
		if (!response.ok) {
			const error = new Error(value.message || value.error || 'dj_sets_request_failed');
			Object.assign(error, { code: value.error, status: response.status, details: value });
			throw error;
		}
		return value;
	}
	/** @param {number} expectedRevision */
	async function readExpectedState(expectedRevision) {
		const state = await request('/api/state');
		if (state.revision !== expectedRevision) throw new Error('state_revision_mismatch');
		return state;
	}
	/** @param {string} id */
	async function replacementContext(id) {
		const [state, plans, catalog] = await Promise.all([
			request('/api/state'), request('/api/plan'), request('/api/catalog')
		]);
		if (state.revision !== plans.revision) throw new Error('state_revision_mismatch');
		const saved = state.comps.find((/** @type {{id:string}} */ comp) => comp.id === id);
		if (!saved) throw new Error('comp_not_in_state');
		const plan = plans.comps.find((/** @type {{compId:string}} */ entry) => entry.compId === id)?.plan ?? null;
		const items = saved.items ?? plan?.editableItems ?? (saved.clipIds ?? []).map((/** @type {string} */ id) => ({ id, kind: 'clip' }));
		const compilation = { ...saved, items };
		return { state, compilation, plan, catalog };
	}

	/** @param {z.output<typeof schemas.dj_sets_replace_item>} input @param {boolean} [legacyBumper] */
	async function replaceItem(input, legacyBumper = false) {
		const { state, compilation, plan, catalog } = await replacementContext(input.compId);
		if (state.revision !== input.expectedRevision) throw new Error('state_revision_mismatch');
		if (legacyBumper && (input.target.kind !== 'playlist' || compilation.items[input.target.index]?.kind !== 'bumper')) {
			throw new Error('bumper_slot_changed');
		}
		let draft;
		try {
			draft = replaceCompilationItem(catalog, compilation, plan, input, state.comps);
		} catch (error) {
			if (legacyBumper && error instanceof Error) {
				if (error.message === 'replacement_slot_changed') throw new Error('bumper_slot_changed', { cause: error });
				if (error.message === 'replacement_unavailable') throw new Error('bumper_replacement_unavailable', { cause: error });
			}
			throw error;
		}
		const changed = draft !== compilation;
		const preview = await request('/api/plan', 'POST', { ...draft, expectedRevision: input.expectedRevision });
		if (!input.confirm || !changed || !preview.plan) {
			return { revision: state.revision, changed, saved: false, compilation: draft, ...preview };
		}
		const result = await request('/api/state', 'PUT', {
			revision: state.revision,
			comps: state.comps.map((/** @type {{id:string}} */ comp) => comp.id === input.compId ? draft : comp)
		});
		return { changed, saved: true, ...result };
	}

	/** @param {string} name @param {unknown} args */
	async function invoke(name, args) {
		switch (name) {
			case 'dj_sets_inspect': {
				const input = schemas.dj_sets_inspect.parse(args);
				const [state, plan] = await Promise.all([request('/api/state'), request('/api/plan')]);
				if (state.revision !== plan.revision) throw new Error('state_revision_mismatch');
				if (!input.compId) return { state, plan };
				const compilation = state.comps.find((/** @type {{id:string}} */ comp) => comp.id === input.compId);
				const status = plan.comps.find((/** @type {{compId:string}} */ comp) => comp.compId === input.compId);
				if (!compilation || !status) throw new Error('comp_not_in_state');
				return { revision: state.revision, compilation, status };
			}
			case 'dj_sets_create_compilation': {
				const { expectedRevision, title } = schemas.dj_sets_create_compilation.parse(args);
				return request('/api/compilations', 'POST', { revision: expectedRevision, title });
			}
			case 'dj_sets_programming_audit':
				schemas.dj_sets_programming_audit.parse(args);
				return request('/api/programming-audit');
			case 'dj_sets_bumper_options': {
				const input = schemas.dj_sets_bumper_options.parse(args);
				const { state, compilation, catalog, plan } = await replacementContext(input.compId);
				const slots = compilation.items.flatMap((/** @type {{id:string,kind:string}} */ item, /** @type {number} */ index) =>
					item.kind === 'bumper' ? [{ index, currentBumperId: item.id }] : []);
				const choices = playlistBumperChoices(catalog, compilation, plan);
				return { revision: state.revision, compId: input.compId, slots, choices };
			}
			case 'dj_sets_replace_bumper': {
				const input = schemas.dj_sets_replace_bumper.parse(args);
				return replaceItem({
					...input, target: { kind: 'playlist', index: input.index }, currentId: input.currentBumperId
				}, true);
			}
			case 'dj_sets_replacement_options': {
				const input = schemas.dj_sets_replacement_options.parse(args);
				const { state, compilation, plan, catalog } = await replacementContext(input.compId);
				const slot = replacementSlot(catalog, compilation, plan, input.target, state.comps);
				if (!slot) throw new Error('replacement_slot_changed');
				const matches = searchReplacementChoices(slot.choices, input.query);
				const next = input.offset + input.limit;
				return {
					revision: state.revision, compId: input.compId, target: input.target, kind: slot.kind,
					currentId: slot.currentId, total: matches.length, nextOffset: next < matches.length ? next : null,
					choices: matches.slice(input.offset, next)
				};
			}
			case 'dj_sets_replace_item':
				return replaceItem(schemas.dj_sets_replace_item.parse(args));
			case 'dj_sets_preview': {
				const input = schemas.dj_sets_preview.parse(args);
				return request('/api/plan', 'POST', { ...input.compilation, expectedRevision: input.expectedRevision });
			}
			case 'dj_sets_save_compilation': {
				const input = schemas.dj_sets_save_compilation.parse(args);
				const id = compId.parse(input.compilation.id);
				const state = await readExpectedState(input.expectedRevision);
				if (!state.comps.some((/** @type {{id:string}} */ comp) => comp.id === id)) throw new Error('comp_not_in_state');
				return request('/api/state', 'PUT', {
					revision: input.expectedRevision,
					comps: state.comps.map((/** @type {{id:string}} */ comp) => comp.id === id ? input.compilation : comp)
				});
			}
			case 'dj_sets_render': {
				const input = schemas.dj_sets_render.parse(args);
				return request('/api/render', 'POST', {
					revision: input.expectedRevision, comps: [input.compId],
					expectedDigests: { [input.compId]: input.expectedDigest },
					audio: input.audio, video: input.video, target: input.target, purpose: input.purpose
				});
			}
			case 'dj_sets_render_status': {
				const input = schemas.dj_sets_render_status.parse(args);
				return request('/api/render-job?' + new URLSearchParams({ log: input.log }));
			}
			case 'dj_sets_render_queue_list':
				schemas.dj_sets_render_queue_list.parse(args);
				return request('/api/render-queue');
			case 'dj_sets_remove_render_job': {
				const input = schemas.dj_sets_remove_render_job.parse(args);
				return request('/api/render-queue?' + new URLSearchParams({ log: input.log }), 'DELETE');
			}
			case 'dj_sets_search_showrunner_library': {
				const input = schemas.dj_sets_search_showrunner_library.parse(args);
				return request('/api/showrunner-library?' + new URLSearchParams({
					q: input.query, kind: input.kind ?? '', offset: String(input.offset), cache: input.cacheOnly ? '1' : '0',
					...(input.published ? { published: '1' } : {})
				}));
			}
			case 'dj_sets_download_showrunner_video': {
				const input = schemas.dj_sets_download_showrunner_video.parse(args);
				return request('/api/showrunner-library/download?' + new URLSearchParams({ key: input.key }), 'POST');
			}
			case 'dj_sets_showrunner_download_status': {
				const input = schemas.dj_sets_showrunner_download_status.parse(args);
				return request('/api/showrunner-library/download?' + new URLSearchParams({ key: input.key }));
			}
			case 'dj_sets_export_showrunner_playlist': {
				const input = schemas.dj_sets_export_showrunner_playlist.parse(args);
				return request('/api/showrunner-playlist?' + new URLSearchParams({
					compId: input.compId, revision: String(input.expectedRevision), digest: input.expectedDigest,
					...(input.handoff ? { handoff: '1' } : {})
				}));
			}
			case 'dj_sets_prepare_delivery': {
				const input = schemas.dj_sets_prepare_delivery.parse(args);
				return request('/api/delivery-package', 'POST', {
					compId: input.compId, revision: input.expectedRevision, expectedDigest: input.expectedDigest
				});
			}
			default:
				throw new Error('dj_sets_tool_unknown');
		}
	}
	return { invoke };
}

/** @param {ReturnType<typeof createDjSetsAgentService>} service */
export function createDjSetsMcpServer(service) {
	const server = new Server({ name: 'aimvs-dj-sets', version: '1.0.0' }, { capabilities: { tools: {} } });
	server.setRequestHandler(ListToolsRequestSchema, async () => ({
		tools: DJ_SETS_OPERATOR_ACTIONS.map(({ inputSchema, ...action }) => ({
			...action, inputSchema: /** @type {{type:'object', [key:string]:unknown}} */ (inputSchema)
		}))
	}));
	server.setRequestHandler(CallToolRequestSchema, async (request) => {
		try {
			if (request.params.task) throw new Error('task_augmented_calls_unsupported');
			const value = await service.invoke(request.params.name, request.params.arguments ?? {});
			return { content: [{ type: 'text', text: JSON.stringify(value) }] };
		} catch (error) {
			const failure = error instanceof Error ? error : new Error(String(error));
			return { isError: true, content: [{ type: 'text', text: JSON.stringify({
				error: failure.message, ...('details' in failure ? { details: failure.details } : {})
			}) }] };
		}
	});
	return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const origin = process.env.DJ_SETS_EDITOR_URL || 'http://127.0.0.1:8089';
	const server = createDjSetsMcpServer(createDjSetsAgentService(origin));
	await server.connect(new StdioServerTransport());
}
