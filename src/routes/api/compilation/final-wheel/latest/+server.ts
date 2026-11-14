// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { env } from '$env/dynamic/private';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { refusalBody } from '$lib/server/api-response';
import { checkContainment, resolveArtifactRoot } from '$lib/server/media-boundary';
import { requireLocalControlPlane } from '../../../local/_control-plane';

const SHA256_PATTERN = /^[0-9a-f]{64}$/u;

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
		compilationId: stringField(parsed.compilationId),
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
		const projectIdFilter = event.url.searchParams.get('projectId')?.trim() || undefined;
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
				// The record itself must be contained too: a symlinked
				// `final-wheel.json` can point the whole record outside the tree
				// even when the artifact path it names would be contained.
				const recordVerdict = checkContainment(path, [artifactRoot]);
				if (!recordVerdict.allowed) continue;
				const parsed = JSON.parse(readFileSync(recordVerdict.canonical, 'utf8')) as Record<
					string,
					unknown
				>;
				// An optional project filter scopes the newest-wheel lookup without
				// changing the unfiltered contract existing callers rely on.
				if (projectIdFilter && parsed.projectId !== projectIdFilter) continue;
				const artifact = parsed.artifact as
					{ outputPath?: unknown; sha256?: unknown; byteLength?: unknown } | undefined;
				const outputPath = typeof artifact?.outputPath === 'string' ? artifact.outputPath : null;
				// The on-disk record names an absolute path; it is accepted only
				// when the same symlink-aware boundary the artifact route uses
				// contains it. The path itself is never placed on the wire.
				if (!outputPath) continue;
				const verdict = checkContainment(outputPath, [artifactRoot]);
				if (!verdict.allowed) continue;
				// A record that advertises a broken wheel is not a wheel. The
				// evidence must name a real 64-hex digest and the file must be
				// exactly that many bytes, or the candidate is skipped.
				if (typeof artifact?.sha256 !== 'string' || !SHA256_PATTERN.test(artifact.sha256)) {
					continue;
				}
				if (
					typeof artifact.byteLength !== 'number' ||
					!Number.isSafeInteger(artifact.byteLength) ||
					artifact.byteLength <= 0
				) {
					continue;
				}
				let size: number;
				try {
					const stat = statSync(verdict.canonical);
					if (!stat.isFile()) continue;
					size = stat.size;
				} catch {
					continue;
				}
				if (size !== artifact.byteLength) continue;
				candidates.push({
					wheel: projectWheel(parsed),
					mtime: statSync(recordVerdict.canonical).mtime.toISOString()
				});
			} catch {
				// A malformed wheel record is skipped; the next export remains visible.
			}
		}
		candidates.sort((a, b) => b.mtime.localeCompare(a.mtime));
		return json({ ok: true, wheel: candidates[0]?.wheel ?? null });
	} catch {
		return json(
			refusalBody('final_wheel_lookup_failed', 'The final wheel record could not be read.'),
			{ status: 500 }
		);
	}
};
