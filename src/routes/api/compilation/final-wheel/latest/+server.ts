// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { env } from '$env/dynamic/private';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { resolveArtifactRoot } from '$lib/server/media-boundary';
import { requireLocalControlPlane } from '../../../local/_control-plane';

function stringField(value: unknown): string | null {
	return typeof value === 'string' ? value : null;
}

function numberField(value: unknown): number | null {
	return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * The wire record is a whitelist, never a spread of the on-disk evidence file.
 * `final-wheel.json` carries an absolute `outputPath` for the local renderer;
 * the Home card needs identity and artifact evidence, so only that crosses.
 */
function projectWheel(parsed: Record<string, unknown>): Record<string, unknown> {
	const artifact =
		parsed.artifact && typeof parsed.artifact === 'object'
			? (parsed.artifact as Record<string, unknown>)
			: {};
	const review =
		parsed.review && typeof parsed.review === 'object'
			? (parsed.review as Record<string, unknown>)
			: null;
	const playlist =
		review?.playlist && typeof review.playlist === 'object'
			? (review.playlist as Record<string, unknown>)
			: null;
	const operator =
		review?.operator && typeof review.operator === 'object'
			? (review.operator as Record<string, unknown>)
			: null;
	const curator =
		review?.curator && typeof review.curator === 'object'
			? (review.curator as Record<string, unknown>)
			: null;

	return {
		schema: stringField(parsed.schema),
		projectId: stringField(parsed.projectId),
		revision: numberField(parsed.revision),
		finalizedAt: stringField(parsed.finalizedAt),
		artifact: {
			sha256: stringField(artifact.sha256),
			byteLength: numberField(artifact.byteLength),
			totalDurationSeconds: numberField(artifact.totalDurationSeconds),
			artifactUri: stringField(artifact.artifactUri)
		},
		review: review
			? {
					schemaVersion: numberField(review.schemaVersion),
					playlistTitle: stringField(playlist?.title),
					genre: stringField(playlist?.genre),
					operatorDecision: stringField(operator?.decision),
					curatorDecision: stringField(curator?.decision)
				}
			: null
	};
}

export const GET: RequestHandler = (event) => {
	const context = requireLocalControlPlane(event);
	if (context instanceof Response) return context;
	try {
		const runtime = { ...env, ...(event.platform?.env ?? {}) } as Record<string, unknown>;
		const artifactRoot = resolveArtifactRoot(runtime);
		const compilations = join(artifactRoot, 'compilations');
		if (!existsSync(compilations)) return json({ ok: true, wheel: null });
		const candidates: Array<{ wheel: Record<string, unknown>; mtime: string }> = [];
		for (const entry of readdirSync(compilations, { withFileTypes: true })) {
			if (!entry.isDirectory()) continue;
			const path = join(compilations, entry.name, 'final-wheel.json');
			if (!existsSync(path)) continue;
			try {
				const parsed = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
				const artifact = parsed.artifact as { outputPath?: unknown } | undefined;
				const outputPath = typeof artifact?.outputPath === 'string' ? artifact.outputPath : null;
				// Existence is checked from the on-disk record; the path itself is
				// never placed on the wire.
				if (!outputPath || !existsSync(outputPath)) continue;
				candidates.push({
					wheel: projectWheel(parsed),
					mtime: statSync(path).mtime.toISOString()
				});
			} catch {
				// A malformed wheel record is skipped; the next export remains visible.
			}
		}
		candidates.sort((a, b) => b.mtime.localeCompare(a.mtime));
		return json({ ok: true, wheel: candidates[0]?.wheel ?? null });
	} catch {
		return json(
			{
				ok: false,
				error: 'final_wheel_lookup_failed',
				message: 'The final wheel record could not be read.'
			},
			{ status: 500 }
		);
	}
};
