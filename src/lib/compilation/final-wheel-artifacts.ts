// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { FinalReview } from './draft';
import type {
	FinalArtifact,
	FinalReviewReadiness,
	ShowrunnerPlaylistHandoff
} from './final-review';

function canonicalJson(value: unknown): string {
	if (value === null || typeof value !== 'object') return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
	return `{${Object.entries(value as Record<string, unknown>)
		.filter(([, child]) => child !== undefined)
		.sort(([left], [right]) => left.localeCompare(right))
		.map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`)
		.join(',')}}`;
}

export async function sha256File(path: string): Promise<string> {
	const hash = createHash('sha256');
	for await (const chunk of createReadStream(path)) hash.update(chunk);
	return hash.digest('hex');
}

/**
 * The ONE compilation identity used by every finalize path. HTTP export and the
 * MCP control plane must derive the same id for the same persisted draft
 * revision and review, or the same wheel appears under two identities and Home
 * can only see one of them.
 */
export function compilationId(
	projectId: string,
	draftRecordSha256: string,
	review: FinalReview
): string {
	return `media-compilation-${createHash('sha256')
		.update(canonicalJson({ projectId, draftSha256: draftRecordSha256, review }))
		.digest('hex')
		.slice(0, 32)}`;
}

function writeJsonAtomic(path: string, value: unknown): void {
	// pid alone is not unique within one process: two concurrent finalize
	// requests share it and would write the same temp path. pid + random UUID
	// keeps the atomic write isolated without serializing the whole route.
	const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
	writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
	renameSync(temporary, path);
}

export interface FinalWheelArtifactInput {
	artifactRoot: string;
	compilationId: string;
	projectId: string;
	revision: number;
	draftSha256: string;
	artifact: FinalArtifact;
	readiness: FinalReviewReadiness;
	review: FinalReview;
	playlistHandoff: ShowrunnerPlaylistHandoff;
	finalizedAt?: string;
}

export interface FinalWheelArtifactPaths {
	artifactDir: string;
	finalWheelPath: string;
	handoffPath: string;
}

/**
 * Write the evidence Home reads (`final-wheel.json`) and the handoff the
 * Showrunner session consumes, atomically and from every finalize path.
 */
export function writeFinalWheelArtifacts(input: FinalWheelArtifactInput): FinalWheelArtifactPaths {
	const artifactDir = resolve(input.artifactRoot, 'compilations', input.compilationId);
	mkdirSync(artifactDir, { recursive: true });
	const finalWheelPath = resolve(artifactDir, 'final-wheel.json');
	const handoffPath = resolve(artifactDir, 'showrunner-playlist-handoff.json');
	writeJsonAtomic(finalWheelPath, {
		schema: 'aimvs-final-wheel/v1',
		compilationId: input.compilationId,
		projectId: input.projectId,
		revision: input.revision,
		finalizedAt: input.finalizedAt ?? new Date().toISOString(),
		draftSha256: input.draftSha256,
		artifact: input.artifact,
		readiness: input.readiness,
		review: input.review
	});
	writeJsonAtomic(handoffPath, input.playlistHandoff);
	return { artifactDir, finalWheelPath, handoffPath };
}
