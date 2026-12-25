// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import { RequestBodyError, readBoundedJson } from '$lib/server/local-request-guard';
import {
	exportStudioProfileBundle,
	importStudioProfileBundle,
	StudioProfileBundleError
} from '$lib/server/studio-profile-bundle';
import { isResponse, requireLocalControlPlane } from '../../_control-plane';
import type { RequestHandler } from './$types';

const MAX_PROFILE_BUNDLE_BYTES = 32 * 1024 * 1024;

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	const { url } = event;
	try {
		const includeBranding = url.searchParams.get('includeBranding') !== '0';
		const includeCatalogIntelligence = url.searchParams.get('includeCatalogIntelligence') !== '0';
		const includeSignal = url.searchParams.get('includeSignal') !== '0';
		const download = url.searchParams.get('download') === '1';

		const bundle = exportStudioProfileBundle({
			includeBranding,
			includeCatalogIntelligence,
			includeSignal,
			runtimeEnv: { ...process.env }
		});

		if (download) {
			const slug = (bundle.payload.identity.showrunnerSlug || 'showrunner')
				.replace(/[^a-z0-9-]+/giu, '-')
				.toLowerCase();
			const day = new Date().toISOString().slice(0, 10);
			return new Response(`${JSON.stringify(bundle, null, 2)}\n`, {
				status: 200,
				headers: {
					'content-type': 'application/json; charset=utf-8',
					'content-disposition': `attachment; filename="showrunner-studio-profile-${slug}-${day}.json"`,
					'cache-control': 'no-store'
				}
			});
		}

		return json({ ok: true, bundle });
	} catch (err) {
		if (err instanceof StudioProfileBundleError) {
			return json({ ok: false, error: err.code, message: err.message }, { status: err.status });
		}
		return json(
			{
				ok: false,
				error: 'profile_bundle_export_failed',
				message: err instanceof Error ? err.message : String(err)
			},
			{ status: 500 }
		);
	}
};

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	try {
		let parsed: unknown;
		try {
			parsed = await readBoundedJson(event.request, MAX_PROFILE_BUNDLE_BYTES);
		} catch (err) {
			if (err instanceof RequestBodyError) {
				return json(
					{ ok: false, error: err.errorClass, message: err.message },
					{ status: err.status }
				);
			}
			return json(
				{ ok: false, error: 'invalid_json', message: 'Expected JSON request body.' },
				{ status: 400 }
			);
		}

		const body =
			parsed && typeof parsed === 'object' && !Array.isArray(parsed)
				? (parsed as {
						action?: 'export' | 'preview' | 'import';
						mode?: 'merge' | 'replace';
						includeBranding?: boolean;
						includeCatalogIntelligence?: boolean;
						includeSignal?: boolean;
						uiPreferences?: Record<string, unknown>;
						bundle?: unknown;
					})
				: null;

		if (!body) {
			return json({ ok: false, error: 'invalid_json', message: 'Expected JSON request body.' }, { status: 400 });
		}

		if (body.action === 'export') {
			const bundle = exportStudioProfileBundle({
				includeBranding: body.includeBranding !== false,
				includeCatalogIntelligence: body.includeCatalogIntelligence !== false,
				includeSignal: body.includeSignal !== false,
				uiPreferences: body.uiPreferences,
				runtimeEnv: { ...process.env }
			});
			return json({ ok: true, bundle });
		}

		const report = importStudioProfileBundle(body.bundle, {
			mode: body.mode === 'replace' ? 'replace' : 'merge',
			dryRun: body.action === 'preview',
			includeBranding: body.includeBranding !== false,
			includeCatalogIntelligence: body.includeCatalogIntelligence !== false,
			includeSignal: body.includeSignal !== false,
			runtimeEnv: { ...process.env }
		});
		return json(report);
	} catch (err) {
		if (err instanceof StudioProfileBundleError) {
			return json({ ok: false, error: err.code, message: err.message }, { status: err.status });
		}
		return json(
			{
				ok: false,
				error: 'profile_bundle_import_failed',
				message: err instanceof Error ? err.message : String(err)
			},
			{ status: 500 }
		);
	}
};
