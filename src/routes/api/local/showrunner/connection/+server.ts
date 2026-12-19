// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	clearStoredDesktopSession,
	detectCubiBridgeAvailability,
	discoverAccessibleShowrunners,
	ensureFreshDesktopSession,
	importCubiBridgeSession,
	jwtSecondsRemaining,
	listDesktopShowrunners,
	pollDesktopSentinelLogin,
	readStoredDesktopSession,
	refreshDesktopShowrunnerTokens,
	removeDesktopContentSource,
	selectDesktopShowrunner,
	startDesktopSentinelLogin,
	toPublicDesktopSession,
	upsertDesktopContentSource
} from '$lib/server/local-showrunner-session';
import {
	inspectCatalogHealth,
	repairCanonicalDids,
	resolveShowCompilerOutDir
} from '$lib/server/catalog-self-repair';
import { getShowrunnerAutopilot } from '$lib/server/showrunner-autopilot';
import { getShowrunnerDownloadManager } from '$lib/server/showrunner-downloads';
import { completeShowrunnerPairing } from '$lib/server/showrunner-pairing-client';
import { isResponse, localApiError, requireLocalControlPlane } from '../../_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

function scheduleCatalogSelfRepair(fetchFn: typeof fetch): void {
	if (process.env.MEDIA_STUDIO_DISABLE_AUTOPILOT === '1') return;
	try {
		const outDir = resolveShowCompilerOutDir(process.env);
		if (!inspectCatalogHealth(outDir).needsRepair) return;
		void repairCanonicalDids({ outDir, fetchFn, minIntervalMs: 60_000 }).catch(() => undefined);
	} catch {
		// Best-effort post-connect catalog self-repair.
	}
}

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	let stored = readStoredDesktopSession();
	// On a fresh launch after an expired JWT, verify/refresh once (single-flight)
	// so the UI does not falsely show "Connected" before any API call runs.
	if (stored && event.url.searchParams.get('verify') !== '0') {
		const initialPublic = toPublicDesktopSession(stored);
		const remaining = jwtSecondsRemaining(stored.accessToken);
		if (!initialPublic.needsReconnect && remaining !== null && remaining <= 0) {
			await ensureFreshDesktopSession({
				session: stored,
				fetchFn: event.fetch,
				minTtlSeconds: 60
			});
			stored = readStoredDesktopSession();
		}
	}
	const cubiBridgeAvailable = detectCubiBridgeAvailability();

	if (event.url.searchParams.get('directory') === '1' && stored) {
		const directory = await listDesktopShowrunners({
			session: stored,
			fetchFn: event.fetch
		});
		// Recompute session AFTER listDesktopShowrunners so any 401 refresh failure
		// immediately propagates `needsReconnect: true` in the same response.
		const session = toPublicDesktopSession(readStoredDesktopSession());
		return json(
			{
				ok: true,
				session,
				cubiBridgeAvailable,
				directory: directory.ok
					? {
							ok: true,
							plane: directory.plane,
							showrunners: directory.showrunners,
							coverage: directory.coverage,
							note: directory.note
						}
					: {
							ok: false,
							error: directory.code,
							...('needsReconnect' in directory && directory.needsReconnect
								? { needsReconnect: true }
								: {}),
							message: directory.message
						}
			},
			{ headers: NO_STORE }
		);
	}

	const session = toPublicDesktopSession(stored);
	return json({ ok: true, session, cubiBridgeAvailable }, { headers: NO_STORE });
};

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	let body: Record<string, unknown>;
	try {
		body = (await event.request.json()) as Record<string, unknown>;
	} catch {
		return localApiError('invalid_json', 400, 'Request body must be valid JSON.');
	}

	const action = typeof body.action === 'string' ? body.action.trim() : '';

	if (action === 'start_login') {
		const email = typeof body.email === 'string' ? body.email : '';
		const plane = body.plane === 'dev' ? 'dev' : 'prod';
		const customShowrunnerUrl =
			typeof body.customShowrunnerUrl === 'string' ? body.customShowrunnerUrl : null;
		const result = await startDesktopSentinelLogin({
			email,
			plane,
			customShowrunnerUrl,
			fetchFn: event.fetch
		});
		if (!result.ok) {
			return localApiError(result.code, result.status, result.message);
		}
		return json(result, { headers: NO_STORE });
	}

	if (action === 'poll_login') {
		const pendingId = typeof body.pendingId === 'string' ? body.pendingId.trim() : '';
		if (!pendingId) {
			return localApiError('pending_id_required', 400, 'Login transaction id is required.');
		}
		const result = await pollDesktopSentinelLogin({
			pendingId,
			fetchFn: event.fetch
		});
		if (!result.ok) {
			return localApiError(result.code, result.status, result.message);
		}
		if (result.status === 'completed') {
			const retried = getShowrunnerDownloadManager().retryAuthFailed();
			const autopilot = getShowrunnerAutopilot();
			if (autopilot.getSnapshot().config.enabled) {
				void autopilot.pollNow('boot');
			}
			scheduleCatalogSelfRepair(event.fetch);
			return json({ ...result, retriedDownloads: retried }, { headers: NO_STORE });
		}
		return json(result, { headers: NO_STORE });
	}

	if (action === 'import_cubi_bridge') {
		const result = await importCubiBridgeSession({
			plane: body.plane === 'dev' ? 'dev' : 'prod',
			overwrite: body.overwrite === true,
			fetchFn: event.fetch
		});
		if (!result.ok) {
			return localApiError(result.code, result.status, result.message);
		}
		const retried = getShowrunnerDownloadManager().retryAuthFailed();
		const autopilot = getShowrunnerAutopilot();
		if (autopilot.getSnapshot().config.enabled) {
			void autopilot.pollNow('boot');
		}
		scheduleCatalogSelfRepair(event.fetch);
		return json({ ok: true, session: result.session, retriedDownloads: retried }, { headers: NO_STORE });
	}

	if (action === 'select') {
		const showrunnerBaseUrl =
			typeof body.showrunnerBaseUrl === 'string' ? body.showrunnerBaseUrl : '';
		const result = await selectDesktopShowrunner({
			showrunnerBaseUrl,
			showrunnerDid: typeof body.showrunnerDid === 'string' ? body.showrunnerDid : null,
			showrunnerSlug: typeof body.showrunnerSlug === 'string' ? body.showrunnerSlug : null,
			showrunnerName: typeof body.showrunnerName === 'string' ? body.showrunnerName : null,
			siteDid: typeof body.siteDid === 'string' ? body.siteDid : null,
			siteSlug: typeof body.siteSlug === 'string' ? body.siteSlug : null,
			siteLabel: typeof body.siteLabel === 'string' ? body.siteLabel : null,
			fetchFn: event.fetch
		});
		if (!result.ok) {
			if (result.status === 401 && 'needsReconnect' in result && result.needsReconnect) {
				return json(
					{
						ok: false,
						error: result.code,
						message: result.message,
						needsReconnect: true,
						session: toPublicDesktopSession(readStoredDesktopSession())
					},
					{ status: 401, headers: NO_STORE }
				);
			}
			return localApiError(result.code, result.status, result.message);
		}
		getShowrunnerDownloadManager().retryAuthFailed();
		const autopilot = getShowrunnerAutopilot();
		if (autopilot.getSnapshot().config.enabled) {
			void autopilot.pollNow('boot');
		}
		scheduleCatalogSelfRepair(event.fetch);
		return json(result, { headers: NO_STORE });
	}

	if (action === 'discover_sources') {
		const result = await discoverAccessibleShowrunners({
			autoEnableAccessible: body.autoEnableAccessible === true,
			fetchFn: event.fetch
		});
		if (!result.ok) {
			return localApiError(result.code, result.status, result.message);
		}
		return json(result, { headers: NO_STORE });
	}

	if (action === 'upsert_source') {
		const rawTags = Array.isArray(body.tags)
			? body.tags.filter((v): v is string => typeof v === 'string')
			: typeof body.tags === 'string'
				? body.tags.split(',').map((t) => t.trim()).filter(Boolean)
				: undefined;
		const result = upsertDesktopContentSource({
			id: typeof body.id === 'string' ? body.id : undefined,
			type: body.type === 'ocmeco' ? 'ocmeco' : 'showrunner',
			name: typeof body.name === 'string' ? body.name : undefined,
			baseUrl: typeof body.baseUrl === 'string' ? body.baseUrl : '',
			slug: typeof body.slug === 'string' ? body.slug : undefined,
			showrunnerDid: typeof body.showrunnerDid === 'string' ? body.showrunnerDid : undefined,
			enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
			autoDownload: typeof body.autoDownload === 'boolean' ? body.autoDownload : undefined,
			tags: rawTags,
			includeAllOriginUploads:
				typeof body.includeAllOriginUploads === 'boolean'
					? body.includeAllOriginUploads
					: undefined
		});
		if (!result.ok) {
			return localApiError(result.code, result.status, result.message);
		}
		return json(result, { headers: NO_STORE });
	}

	if (action === 'remove_source') {
		const id = typeof body.id === 'string' ? body.id.trim() : '';
		if (!id) return localApiError('source_id_required', 400, 'Source id is required.');
		const result = removeDesktopContentSource(id);
		if (!result.ok) {
			return localApiError(result.code, result.status, result.message);
		}
		return json(result, { headers: NO_STORE });
	}

	if (action === 'refresh') {
		const result = await refreshDesktopShowrunnerTokens({ fetchFn: event.fetch });
		if (!result.ok) {
			return localApiError(result.code, 401, result.message);
		}
		const retried = getShowrunnerDownloadManager().retryAuthFailed();
		const autopilot = getShowrunnerAutopilot();
		if (autopilot.getSnapshot().config.enabled) {
			void autopilot.pollNow('boot');
		}
		scheduleCatalogSelfRepair(event.fetch);
		return json(
			{ ok: true, session: toPublicDesktopSession(result.session), retriedDownloads: retried },
			{ headers: NO_STORE }
		);
	}

	if (action === 'disconnect') {
		clearStoredDesktopSession();
		return json(
			{ ok: true, session: toPublicDesktopSession(null) },
			{ headers: NO_STORE }
		);
	}

	if (action === 'complete_pairing') {
		const siteUrl = typeof body.siteUrl === 'string' ? body.siteUrl : '';
		const pairCode = typeof body.pairCode === 'string' ? body.pairCode : '';
		const ephemeralKey = typeof body.ephemeralKey === 'string' ? body.ephemeralKey : '';
		const allowCustomOrigin = body.allowCustomOrigin === true;
		const result = await completeShowrunnerPairing({
			siteUrl,
			pairCode,
			ephemeralKey,
			allowCustomOrigin,
			fetchFn: event.fetch
		});
		if (!result.ok) {
			return localApiError(result.code, result.status, result.message);
		}
		const retried = getShowrunnerDownloadManager().retryAuthFailed();
		const autopilot = getShowrunnerAutopilot();
		if (autopilot.getSnapshot().config.enabled) {
			void autopilot.pollNow('boot');
		}
		scheduleCatalogSelfRepair(event.fetch);
		return json(
			{
				ok: true,
				siteOrigin: result.siteOrigin,
				email: result.email,
				session: result.session,
				...(result.bindingWarning ? { bindingWarning: result.bindingWarning } : {}),
				retriedDownloads: retried
			},
			{ headers: NO_STORE }
		);
	}

	return localApiError(
		'unsupported_action',
		400,
		'Action must be one of: start_login, poll_login, select, refresh, disconnect.'
	);
};
