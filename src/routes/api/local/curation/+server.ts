// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import * as env from '$app/env/private';
import { join } from 'node:path';
import { json, type RequestEvent, type RequestHandler } from '@sveltejs/kit';

import { isResponse, localApiError, requireLocalControlPlane } from '../_control-plane';
import { curationQuerySchema, curationSequenceSaveRequestSchema } from '$lib/curation/contracts';
import { filterAndSort } from '$lib/curation/query';
import {
	CurationInventoryError,
	createFileInventoryCache,
	createFileSha256Hasher,
	createFfprobeProbe,
	resolveCurationRoots,
	scanCurationInventory,
	type CurationAnalysis
} from '$lib/curation/inventory';
import { createSafetyClassifierFromEnv } from '$lib/server/analysis/safety';
import { readOrAnalyzeClip } from '$lib/server/analysis/pipeline';
import { resolveMediaRoots } from '$lib/server/media-boundary';
import {
	CurationSequenceError,
	createCurationSequenceStore,
	resolveCurationStoreRoot
} from '$lib/curation/sequence-store';
import {
	MAX_LOCAL_JSON_BYTES,
	readBoundedJson,
	RequestBodyError
} from '$lib/server/local-request-guard';

const TEXT_QUERY_PARAMS = ['q', 'sort', 'dir', 'safety', 'genre', 'platform'] as const;
const NUMERIC_QUERY_PARAMS = ['limit', 'offset'] as const;

function runtimeEnv(event: RequestEvent): Record<string, unknown> {
	const nodeEnv = typeof process !== 'undefined' ? process.env : {};
	return { ...env, ...nodeEnv, ...event.platform?.env };
}

function parseCurationQuery(url: URL) {
	const raw: Record<string, string | number> = {};
	for (const key of TEXT_QUERY_PARAMS) {
		const value = url.searchParams.get(key);
		if (value !== null && value.trim() !== '') raw[key] = value;
	}
	for (const key of NUMERIC_QUERY_PARAMS) {
		const value = url.searchParams.get(key);
		if (value === null || value.trim() === '') continue;
		const parsed = Number(value);
		if (!Number.isFinite(parsed)) return null;
		raw[key] = parsed;
	}
	const parsed = curationQuerySchema.safeParse(raw);
	return parsed.success ? parsed.data : null;
}

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	const wantsSequences = event.url.searchParams.get('sequences');
	const sequenceId = event.url.searchParams.get('sequenceId');
	if (sequenceId !== null || wantsSequences === '1' || wantsSequences === 'true') {
		try {
			const store = createCurationSequenceStore({
				root: resolveCurationStoreRoot(runtimeEnv(event))
			});
			if (sequenceId !== null) {
				const sequence = await store.loadSequence(sequenceId);
				if (!sequence) {
					return localApiError(
						'curation_sequence_not_found',
						404,
						`Curation sequence ${sequenceId} was not found`
					);
				}
				return json({ ok: true, sequence });
			}
			return json({ ok: true, sequences: await store.listSequences() });
		} catch (error) {
			return failure(error);
		}
	}

	const query = parseCurationQuery(event.url);
	if (!query) {
		return localApiError(
			'curation_query_invalid',
			400,
			'Curation query parameters are invalid'
		);
	}

	try {
		const runtime = runtimeEnv(event);
		const roots = resolveCurationRoots(runtime);
		const { artifactRoot } = resolveMediaRoots(runtime);
		const safetyEnv: Record<string, string | undefined> = {};
		for (const [key, value] of Object.entries(runtime)) {
			if (typeof value === 'string') safetyEnv[key] = value;
		}
		const classifier = createSafetyClassifierFromEnv(safetyEnv);
		// Analysis runs after the content digest is known, so a verdict belongs
		// to the bytes. A failed pass is a loud per-item warning, never `clear`.
		const analysis: CurationAnalysis | undefined = classifier
			? async ({ path, sha256 }) => {
					if (!sha256) throw new Error('curation_analysis_sha_missing');
					const { record } = await readOrAnalyzeClip({
						path,
						sha256,
						classifier,
						artifactRoot
					});
					return { safety: record.safety.status };
				}
			: undefined;
		const inventory = await scanCurationInventory({
			roots,
			probe: createFfprobeProbe(),
			hash: createFileSha256Hasher(),
			cache: createFileInventoryCache(join(artifactRoot, 'curation-inventory-cache.json')),
			...(analysis ? { analysis } : {})
		});
		const result = filterAndSort(inventory.items, query);
		return json({
			ok: true,
			items: result.items,
			total: result.total,
			facets: result.facets,
			offset: result.offset,
			limit: result.limit,
			query,
			roots: inventory.roots,
			warnings: inventory.warnings
		});
	} catch (error) {
		return failure(error);
	}
};

export const PUT: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	let body: unknown;
	try {
		body = await readBoundedJson(event.request, MAX_LOCAL_JSON_BYTES);
	} catch (error) {
		if (error instanceof RequestBodyError) {
			return localApiError(error.errorClass, error.status, error.message);
		}
		return localApiError(
			'curation_sequence_request_invalid',
			400,
			'The curation sequence request is not valid JSON'
		);
	}

	const parsed = curationSequenceSaveRequestSchema.safeParse(body);
	if (!parsed.success) {
		return localApiError(
			'curation_sequence_request_invalid',
			400,
			'Expected { expectedRevision, sequence: { id, name, items } }'
		);
	}

	try {
		const store = createCurationSequenceStore({
			root: resolveCurationStoreRoot(runtimeEnv(event))
		});
		const sequence = await store.saveSequence(parsed.data.sequence, parsed.data.expectedRevision);
		return json({ ok: true, sequence });
	} catch (error) {
		return failure(error);
	}
};

function failure(error: unknown) {
	if (error instanceof RequestBodyError) {
		return localApiError(error.errorClass, error.status, error.message);
	}
	if (error instanceof CurationSequenceError) {
		return localApiError(error.code, error.status, error.message);
	}
	if (error instanceof CurationInventoryError) {
		return localApiError(error.code, error.status, error.message);
	}
	return localApiError(
		'curation_request_failed',
		500,
		error instanceof Error ? error.message : 'Curation operation failed'
	);
}
