// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	customBrandingFontsDir,
	deleteCustomBrandingFont,
	findBrandingFontById,
	installBrandingFontUpload,
	listBrandingFonts,
	resolveActiveBrandingFont,
	setActiveBrandingFontId
} from '$lib/server/branding-fonts';
import { requireLocalControlPlane } from '../../_control-plane';

export const GET: RequestHandler = async (event) => {
	const gate = requireLocalControlPlane(event);
	if (gate instanceof Response) return gate;

	const requestedId = event.url.searchParams.get('file')?.trim();
	if (requestedId) {
		const font = findBrandingFontById(requestedId);
		if (!font) {
			return json(
				{ ok: false, error: 'font_not_found', message: 'Font not found.' },
				{ status: 404 }
			);
		}
		try {
			const bytes = readFileSync(font.filePath);
			return new Response(bytes, {
				status: 200,
				headers: {
					'content-type': font.format === 'otf' ? 'font/otf' : 'font/ttf',
					'content-length': String(bytes.byteLength),
					'cache-control': 'public, max-age=86400'
				}
			});
		} catch {
			return json(
				{ ok: false, error: 'font_read_failed', message: 'Could not read font file.' },
				{ status: 500 }
			);
		}
	}

	const fonts = listBrandingFonts();
	const active = resolveActiveBrandingFont();
	return json({
		ok: true,
		activeFontId: active?.id ?? null,
		activeFontName: active?.name ?? null,
		fontsDir: customBrandingFontsDir(),
		fonts
	});
};

export const POST: RequestHandler = async (event) => {
	const gate = requireLocalControlPlane(event);
	if (gate instanceof Response) return gate;

	const contentType = event.request.headers.get('content-type') ?? '';
	if (contentType.includes('multipart/form-data')) {
		const form = await event.request.formData();
		const files = form.getAll('files').filter((entry): entry is File => entry instanceof File);
		if (files.length === 0) {
			return json(
				{
					ok: false,
					error: 'font_file_required',
					message: 'Drop one or more .ttf, .otf, or .zip font files.'
				},
				{ status: 400 }
			);
		}
		const allInstalled = [];
		const allSkipped: string[] = [];
		for (const file of files) {
			const buf = Buffer.from(await file.arrayBuffer());
			const { installed, skipped } = installBrandingFontUpload(file.name, buf);
			allInstalled.push(...installed);
			allSkipped.push(...skipped);
		}
		if (allInstalled.length > 0) {
			setActiveBrandingFontId(allInstalled[0].id);
		}
		const fonts = listBrandingFonts();
		const active = resolveActiveBrandingFont();
		return json({
			ok: allInstalled.length > 0,
			installed: allInstalled,
			skipped: allSkipped,
			activeFontId: active?.id ?? null,
			activeFontName: active?.name ?? null,
			fontsDir: customBrandingFontsDir(),
			fonts,
			message:
				allInstalled.length > 0
					? `Installed ${allInstalled.length} font${allInstalled.length === 1 ? '' : 's'}.`
					: (allSkipped[0] ?? 'No valid .ttf or .otf fonts found.')
		});
	}

	const body = (await event.request.json().catch(() => null)) as {
		action?: string;
		fontId?: string;
	} | null;

	if (body?.action === 'select' && typeof body.fontId === 'string') {
		const chosen = setActiveBrandingFontId(body.fontId);
		if (!chosen) {
			return json(
				{ ok: false, error: 'font_not_found', message: 'Selected font was not found.' },
				{ status: 404 }
			);
		}
		return json({
			ok: true,
			activeFontId: chosen.id,
			activeFontName: chosen.name,
			fonts: listBrandingFonts()
		});
	}

	if (body?.action === 'delete' && typeof body.fontId === 'string') {
		const removed = deleteCustomBrandingFont(body.fontId);
		if (!removed) {
			return json(
				{
					ok: false,
					error: 'font_delete_refused',
					message: 'Only custom uploaded fonts can be deleted.'
				},
				{ status: 400 }
			);
		}
		const active = resolveActiveBrandingFont();
		return json({
			ok: true,
			activeFontId: active?.id ?? null,
			activeFontName: active?.name ?? null,
			fonts: listBrandingFonts()
		});
	}

	return json(
		{ ok: false, error: 'invalid_action', message: 'Unsupported font library action.' },
		{ status: 400 }
	);
};
