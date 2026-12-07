// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { z } from 'zod';

import {
	playlistBumperChoices,
	replaceCompilationItem,
	replacementSlot,
	searchReplacementChoices
} from '../../../../scripts/dj-sets-runtime.mjs';
import { SHOW_COMPILER_ACTION_SCHEMAS } from '../../show-compiler/operator-actions.ts';
import type { ShowCompilerEngine } from './engine.ts';

export type ShowCompilerActionName = keyof typeof SHOW_COMPILER_ACTION_SCHEMAS;

const compIdSchema = z.string().regex(/^comp-\d{2}$/u);

export class ShowCompilerAgentError extends Error {
	readonly code: string;
	readonly status?: number;
	readonly details?: unknown;

	constructor(code: string, message: string, options?: { status?: number; details?: unknown; cause?: unknown }) {
		super(message, options?.cause ? { cause: options.cause } : undefined);
		this.name = 'ShowCompilerAgentError';
		this.code = code;
		this.status = options?.status;
		this.details = options?.details;
	}
}

export interface ShowCompilerAgentService {
	invoke(name: ShowCompilerActionName, args: unknown): Promise<Record<string, unknown>>;
}

export function createShowCompilerAgentService(engine: ShowCompilerEngine): ShowCompilerAgentService {
	async function request(
		subPath: string,
		method: 'GET' | 'POST' | 'PUT' | 'DELETE' = 'GET',
		body?: unknown
	): Promise<any> {
		const cleanPath = subPath.replace(/^\/+/, '');
		const url = `http://127.0.0.1/api/local/show-compiler/${cleanPath}`;
		const req = new Request(url, {
			method,
			headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1' },
			...(body === undefined ? {} : { body: JSON.stringify(body) })
		});
		const response = await engine.handle(req, cleanPath);
		const text = await response.text();
		let value: any;
		try {
			value = text ? JSON.parse(text) : {};
		} catch {
			value = { ok: false, error: 'invalid_json_response', raw: text };
		}
		if (!response.ok) {
			const code = typeof value?.error === 'string' ? value.error : 'dj_sets_request_failed';
			const message = typeof value?.message === 'string' ? value.message : code;
			throw new ShowCompilerAgentError(code, message, { status: response.status, details: value });
		}
		return value;
	}

	async function readExpectedState(expectedRevision: number): Promise<any> {
		const state = await request('state');
		if (state.revision !== expectedRevision) {
			throw new ShowCompilerAgentError('state_revision_mismatch', 'Saved revision changed before this write.', {
				status: 409,
				details: { expectedRevision, revision: state.revision }
			});
		}
		return state;
	}

	async function replacementContext(id: string): Promise<{ state: any; compilation: any; plan: any; catalog: any }> {
		const [state, plans, catalog] = await Promise.all([request('state'), request('plan'), request('catalog')]);
		if (state.revision !== plans.revision) {
			throw new ShowCompilerAgentError('state_revision_mismatch', 'State and plan revisions differ.', {
				status: 409
			});
		}
		const saved = state.comps.find((comp: { id: string }) => comp.id === id);
		if (!saved) {
			throw new ShowCompilerAgentError('comp_not_in_state', `Compilation ${id} is not in saved state.`, {
				status: 404
			});
		}
		const plan = plans.comps.find((entry: { compId: string }) => entry.compId === id)?.plan ?? null;
		const items =
			saved.items ??
			plan?.editableItems ??
			(saved.clipIds ?? []).map((clipId: string) => ({ id: clipId, kind: 'clip' }));
		const compilation = { ...saved, items };
		return { state, compilation, plan, catalog };
	}

	async function replaceItem(
		input: z.output<typeof SHOW_COMPILER_ACTION_SCHEMAS.dj_sets_replace_item>,
		legacyBumper = false
	): Promise<Record<string, unknown>> {
		const { state, compilation, plan, catalog } = await replacementContext(input.compId);
		if (state.revision !== input.expectedRevision) {
			throw new ShowCompilerAgentError('state_revision_mismatch', 'Saved revision changed before this edit.', {
				status: 409,
				details: { expectedRevision: input.expectedRevision, revision: state.revision }
			});
		}
		if (
			legacyBumper &&
			(input.target.kind !== 'playlist' || compilation.items[input.target.index]?.kind !== 'bumper')
		) {
			throw new ShowCompilerAgentError('bumper_slot_changed', 'Target slot is no longer a bumper.', { status: 409 });
		}
		let draft: any;
		try {
			draft = replaceCompilationItem(catalog, compilation, plan, input);
		} catch (error) {
			if (legacyBumper && error instanceof Error) {
				if (error.message === 'replacement_slot_changed') {
					throw new ShowCompilerAgentError('bumper_slot_changed', error.message, { status: 409, cause: error });
				}
				if (error.message === 'replacement_unavailable') {
					throw new ShowCompilerAgentError('bumper_replacement_unavailable', error.message, {
						status: 400,
						cause: error
					});
				}
			}
			const code = error instanceof Error ? error.message : 'replace_item_failed';
			throw new ShowCompilerAgentError(code, code, { status: 400, cause: error });
		}
		const changed = draft !== compilation;
		const preview = await request('plan', 'POST', { ...draft, expectedRevision: input.expectedRevision });
		if (!input.confirm || !changed || !preview.plan) {
			return { revision: state.revision, changed, saved: false, compilation: draft, ...preview };
		}
		const result = await request('state', 'PUT', {
			revision: state.revision,
			comps: state.comps.map((comp: { id: string }) => (comp.id === input.compId ? draft : comp))
		});
		return { changed, saved: true, ...result };
	}

	async function invoke(name: ShowCompilerActionName, args: unknown): Promise<Record<string, unknown>> {
		switch (name) {
			case 'dj_sets_inspect': {
				const input = SHOW_COMPILER_ACTION_SCHEMAS.dj_sets_inspect.parse(args ?? {});
				const [state, plan] = await Promise.all([request('state'), request('plan')]);
				if (state.revision !== plan.revision) {
					throw new ShowCompilerAgentError('state_revision_mismatch', 'State and plan revisions differ.', {
						status: 409
					});
				}
				if (!input.compId) return { state, plan };
				const compilation = state.comps.find((comp: { id: string }) => comp.id === input.compId);
				const status = plan.comps.find((entry: { compId: string }) => entry.compId === input.compId);
				if (!compilation || !status) {
					throw new ShowCompilerAgentError('comp_not_in_state', `Compilation ${input.compId} not found.`, {
						status: 404
					});
				}
				return { revision: state.revision, compilation, status };
			}
			case 'dj_sets_list_catalog': {
				const input = SHOW_COMPILER_ACTION_SCHEMAS.dj_sets_list_catalog.parse(args ?? {});
				const [catalog, corr] = await Promise.all([request('catalog'), request('corrections')]);
				const entries = (corr?.entries ?? {}) as Record<string, Record<string, unknown>>;
				const allItems = Array.isArray(catalog?.items) ? (catalog.items as Array<Record<string, unknown>>) : [];
				const q = (input.query ?? '').trim().toLowerCase();
				const filtered = allItems.filter((raw) => {
					const id = String(raw.id ?? '');
					const c = entries[id] ?? {};
					const kind = raw.kind === 'bumper' ? 'bumper' : 'clip';
					if (input.kind && kind !== input.kind) return false;
					const genre = String(c.genre ?? raw.genre ?? '').trim();
					if (input.genre && genre.toLowerCase() !== input.genre.trim().toLowerCase()) return false;
					const safety = String(raw.safetyStatus ?? raw.safety ?? 'unknown').toLowerCase();
					if (input.safety === 'clear' && safety !== 'clear') return false;
					if (input.safety === 'attention' && safety !== 'needs_review' && safety !== 'blocked') return false;
					const creator = String(c.creatorName ?? raw.creatorName ?? raw.artist ?? '').trim();
					const creatorDid = String(c.creatorDid ?? raw.creatorDid ?? '').trim();
					const contentDid = String(c.contentDid ?? raw.contentDid ?? '').trim();
					if (input.missingMetadata) {
						if (kind !== 'clip') return false;
						if (creator && creatorDid && contentDid) return false;
					}
					if (q) {
						const tags = Array.isArray(raw.tags) ? raw.tags.map(String) : [];
						const isPrem = Boolean(raw.isPremiere) || tags.includes('premiere');
						const hay = [
							raw.title,
							raw.name,
							creator,
							creatorDid,
							contentDid,
							genre,
							raw.handle,
							...tags,
							isPrem ? 'premiere' : ''
						]
							.filter(Boolean)
							.join(' ')
							.toLowerCase();
						if (!q.split(/\s+/u).every((term) => hay.includes(term))) return false;
					}
					return true;
				});
				const next = input.offset + input.limit;
				const slice = filtered.slice(input.offset, next).map((raw) => {
					const id = String(raw.id ?? '');
					const c = entries[id] ?? {};
					const tags = Array.isArray(raw.tags) ? raw.tags.map(String) : [];
					return {
						id,
						title: raw.title ?? raw.name,
						kind: raw.kind ?? 'clip',
						isPremiere: Boolean(raw.isPremiere) || tags.includes('premiere'),
						tags,
						creatorName: c.creatorName ?? raw.creatorName ?? raw.artist ?? null,
						creatorDid: c.creatorDid ?? raw.creatorDid ?? null,
						contentDid: c.contentDid ?? raw.contentDid ?? null,
						genre: c.genre ?? raw.genre ?? null,
						handle: raw.handle ?? raw.brandingLabel ?? null,
						durationSeconds: raw.durationSeconds ?? null,
						safetyStatus: raw.safetyStatus ?? raw.safety ?? 'unknown'
					};
				});
				return {
					totalCatalog: allItems.length,
					clipCount: allItems.filter((i) => i.kind !== 'bumper').length,
					bumperCount: allItems.filter((i) => i.kind === 'bumper').length,
					total: filtered.length,
					nextOffset: next < filtered.length ? next : null,
					correctionsRevision: corr?.revision ?? 0,
					items: slice
				};
			}
			case 'dj_sets_sync_local': {
				SHOW_COMPILER_ACTION_SCHEMAS.dj_sets_sync_local.parse(args ?? {});
				return request('sync-local', 'POST');
			}
			case 'dj_sets_save_corrections': {
				const input = SHOW_COMPILER_ACTION_SCHEMAS.dj_sets_save_corrections.parse(args ?? {});
				return request('corrections', 'PUT', {
					revision: input.expectedRevision,
					entries: input.updates
				});
			}
			case 'dj_sets_create_compilation': {
				const { expectedRevision, title } = SHOW_COMPILER_ACTION_SCHEMAS.dj_sets_create_compilation.parse(
					args ?? {}
				);
				return request('compilations', 'POST', { revision: expectedRevision, title });
			}
			case 'dj_sets_programming_audit': {
				SHOW_COMPILER_ACTION_SCHEMAS.dj_sets_programming_audit.parse(args ?? {});
				return request('programming-audit');
			}
			case 'dj_sets_bumper_options': {
				const input = SHOW_COMPILER_ACTION_SCHEMAS.dj_sets_bumper_options.parse(args ?? {});
				const { state, compilation, catalog, plan } = await replacementContext(input.compId);
				const slots = compilation.items.flatMap((item: { id: string; kind: string }, idx: number) =>
					item.kind === 'bumper' ? [{ index: idx, currentBumperId: item.id }] : []
				);
				const choices = playlistBumperChoices(catalog, compilation, plan);
				return { revision: state.revision, compId: input.compId, slots, choices };
			}
			case 'dj_sets_replace_bumper': {
				const input = SHOW_COMPILER_ACTION_SCHEMAS.dj_sets_replace_bumper.parse(args ?? {});
				return replaceItem(
					{
						compId: input.compId,
						expectedRevision: input.expectedRevision,
						target: { kind: 'playlist', index: input.index },
						currentId: input.currentBumperId,
						replacementId: input.replacementId,
						confirm: input.confirm
					},
					true
				);
			}
			case 'dj_sets_replacement_options': {
				const input = SHOW_COMPILER_ACTION_SCHEMAS.dj_sets_replacement_options.parse(args ?? {});
				const { state, compilation, plan, catalog } = await replacementContext(input.compId);
				const slot = replacementSlot(catalog, compilation, plan, input.target);
				if (!slot) {
					throw new ShowCompilerAgentError('replacement_slot_changed', 'Target slot is no longer present.', {
						status: 409
					});
				}
				const matches = searchReplacementChoices(slot.choices, input.query);
				const next = input.offset + input.limit;
				return {
					revision: state.revision,
					compId: input.compId,
					target: input.target,
					kind: slot.kind,
					currentId: slot.currentId,
					total: matches.length,
					nextOffset: next < matches.length ? next : null,
					choices: matches.slice(input.offset, next)
				};
			}
			case 'dj_sets_replace_item': {
				return replaceItem(SHOW_COMPILER_ACTION_SCHEMAS.dj_sets_replace_item.parse(args ?? {}));
			}
			case 'dj_sets_preview': {
				const input = SHOW_COMPILER_ACTION_SCHEMAS.dj_sets_preview.parse(args ?? {});
				return request('plan', 'POST', { ...input.compilation, expectedRevision: input.expectedRevision });
			}
			case 'dj_sets_save_compilation': {
				const input = SHOW_COMPILER_ACTION_SCHEMAS.dj_sets_save_compilation.parse(args ?? {});
				const id = compIdSchema.parse(input.compilation.id);
				const state = await readExpectedState(input.expectedRevision);
				if (!state.comps.some((comp: { id: string }) => comp.id === id)) {
					throw new ShowCompilerAgentError('comp_not_in_state', `Compilation ${id} not found.`, { status: 404 });
				}
				return request('state', 'PUT', {
					revision: input.expectedRevision,
					comps: state.comps.map((comp: { id: string }) => (comp.id === id ? input.compilation : comp))
				});
			}
			case 'dj_sets_render': {
				const input = SHOW_COMPILER_ACTION_SCHEMAS.dj_sets_render.parse(args ?? {});
				return request('render', 'POST', {
					revision: input.expectedRevision,
					comps: [input.compId],
					expectedDigests: { [input.compId]: input.expectedDigest },
					audio: input.audio,
					video: input.video,
					target: input.target,
					purpose: input.purpose
				});
			}
			case 'dj_sets_render_status': {
				const input = SHOW_COMPILER_ACTION_SCHEMAS.dj_sets_render_status.parse(args ?? {});
				return request(`render-job?${new URLSearchParams({ log: input.log })}`);
			}
			case 'dj_sets_render_queue_list': {
				SHOW_COMPILER_ACTION_SCHEMAS.dj_sets_render_queue_list.parse(args ?? {});
				return request('render-queue');
			}
			case 'dj_sets_remove_render_job': {
				const input = SHOW_COMPILER_ACTION_SCHEMAS.dj_sets_remove_render_job.parse(args ?? {});
				return request(`render-queue?${new URLSearchParams({ log: input.log })}`, 'DELETE');
			}
			case 'dj_sets_search_showrunner_library': {
				const input = SHOW_COMPILER_ACTION_SCHEMAS.dj_sets_search_showrunner_library.parse(args ?? {});
				const params = new URLSearchParams({
					q: input.query,
					kind: input.kind ?? '',
					offset: String(input.offset),
					cache: input.cacheOnly ? '1' : '0',
					...(input.published ? { published: '1' } : {})
				});
				return request(`showrunner-library?${params}`);
			}
			case 'dj_sets_download_showrunner_video': {
				const input = SHOW_COMPILER_ACTION_SCHEMAS.dj_sets_download_showrunner_video.parse(args ?? {});
				return request(`showrunner-library/download?${new URLSearchParams({ key: input.key })}`, 'POST');
			}
			case 'dj_sets_showrunner_download_status': {
				const input = SHOW_COMPILER_ACTION_SCHEMAS.dj_sets_showrunner_download_status.parse(args ?? {});
				return request(`showrunner-library/download?${new URLSearchParams({ key: input.key })}`);
			}
			case 'dj_sets_export_showrunner_playlist': {
				const input = SHOW_COMPILER_ACTION_SCHEMAS.dj_sets_export_showrunner_playlist.parse(args ?? {});
				const params = new URLSearchParams({
					compId: input.compId,
					revision: String(input.expectedRevision),
					digest: input.expectedDigest,
					...(input.handoff ? { handoff: '1' } : {})
				});
				return request(`showrunner-playlist?${params}`);
			}
			case 'dj_sets_prepare_delivery': {
				const input = SHOW_COMPILER_ACTION_SCHEMAS.dj_sets_prepare_delivery.parse(args ?? {});
				return request('delivery-package', 'POST', {
					compId: input.compId,
					revision: input.expectedRevision,
					expectedDigest: input.expectedDigest
				});
			}
		}
	}

	return { invoke };
}
