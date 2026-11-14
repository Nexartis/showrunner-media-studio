// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { env } from '$env/dynamic/private';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { resolveArtifactRoot } from '$lib/server/media-boundary';
import { requireLocalControlPlane } from '../../../local/_control-plane';

interface WheelRecord extends Record<string, unknown> {
	handoffPath: string;
	mtime: string;
}

export const GET: RequestHandler = (event) => {
	const context = requireLocalControlPlane(event);
	if (context instanceof Response) return context;
	try {
		const runtime = { ...env, ...(event.platform?.env ?? {}) } as Record<string, unknown>;
		const artifactRoot = resolveArtifactRoot(runtime);
		const compilations = join(artifactRoot, 'compilations');
		if (!existsSync(compilations)) return json({ ok: true, wheel: null });
		const candidates: WheelRecord[] = [];
		for (const entry of readdirSync(compilations, { withFileTypes: true })) {
			if (!entry.isDirectory()) continue;
			const path = join(compilations, entry.name, 'final-wheel.json');
			if (!existsSync(path)) continue;
			try {
				const parsed = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
				candidates.push({
					...parsed,
					handoffPath: join(compilations, entry.name, 'showrunner-playlist-handoff.json'),
					mtime: statSync(path).mtime.toISOString()
				});
			} catch {
				// A malformed wheel record is skipped; the next export remains visible.
			}
		}
		candidates.sort((a, b) => b.mtime.localeCompare(a.mtime));
		return json({ ok: true, wheel: candidates[0] ?? null });
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return json({ ok: false, error: 'final_wheel_lookup_failed', message }, { status: 500 });
	}
};
