// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { isAbsolute } from 'node:path';
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
	compilationDraftSchema,
	COMPILATION_DRAFT_SCHEMA,
	compilationDuration,
	type CompilationDraft
} from '../compilation/draft.ts';
import type { ControlPlaneStore } from './local-sqlite/contracts.ts';
import { checkContainment } from './media-boundary.ts';
import { ControlPlaneConflictError } from './local-sqlite/errors.ts';

export class CompilationDraftError extends Error {
	constructor(
		readonly code: string,
		message: string,
		readonly status = 400
	) {
		super(message);
	}
}

/**
 * A project is bound to the first draft kind it holds. Revision numbers are
 * per project, so appending a different schema would silently hide the prior
 * kind from its own `get`/`list` view.
 */
export function findProjectDraftKindConflict(
	store: Pick<ControlPlaneStore, 'getLatestSpec'>,
	projectId: string,
	requestedSchema: string
): { existingSchema: string; requestedSchema: string } | undefined {
	const latest = store.getLatestSpec(projectId);
	if (!latest || latest.schema === requestedSchema) return undefined;
	return { existingSchema: latest.schema, requestedSchema };
}

export function projectDraftKindConflictMessage(
	projectId: string,
	conflict: { existingSchema: string; requestedSchema: string }
): string {
	return `Project ${projectId} holds a ${conflict.existingSchema} draft and cannot be saved as ${conflict.requestedSchema}`;
}

export function createCompilationDraftService(
	store: ControlPlaneStore,
	tenantRef: string,
	roots: readonly string[]
) {
	function get(projectId: string) {
		const project = store.getProject(projectId);
		if (!project)
			throw new CompilationDraftError(
				'compilation_draft_not_found',
				'Draft project not found',
				404
			);
		if (project.tenantRef !== tenantRef)
			throw new CompilationDraftError(
				'compilation_draft_tenant_mismatch',
				'Draft belongs to another tenant',
				403
			);
		const record = store.getLatestSpec(projectId);
		if (!record || record.schema !== COMPILATION_DRAFT_SCHEMA)
			throw new CompilationDraftError(
				'compilation_draft_not_found',
				'Compilation draft not found',
				404
			);
		return { project, record, draft: compilationDraftSchema.parse(record.spec) };
	}

	function validateSources(draft: CompilationDraft) {
		for (const clip of draft.clips) {
			for (const path of [clip.filePath, clip.originalFilePath]) {
				const verdict = checkContainment(path, [...roots]);
				if (
					!isAbsolute(path) ||
					!verdict.allowed ||
					!statSync(path).isFile() ||
					!/\.(mp4|mov|mkv|webm|m4v)$/i.test(path)
				)
					throw new CompilationDraftError(
						'compilation_draft_source_refused',
						`Source media is unavailable or outside configured intake roots: ${clip.id}`
					);
			}
		}
		for (const audio of draft.audioTracks) {
			const verdict = checkContainment(audio.filePath, [...roots]);
			if (!isAbsolute(audio.filePath) || !verdict.allowed || !statSync(audio.filePath).isFile())
				throw new CompilationDraftError(
					'compilation_draft_source_refused',
					'Audio source is outside configured intake roots'
				);
		}
	}

	function digestFile(path: string): string {
		const hash = createHash('sha256');
		const fd = openSync(path, 'r');
		const buffer = Buffer.allocUnsafe(1024 * 1024);
		try {
			for (;;) {
				const read = readSync(fd, buffer, 0, buffer.length, null);
				if (read <= 0) break;
				hash.update(buffer.subarray(0, read));
			}
		} finally {
			closeSync(fd);
		}
		return hash.digest('hex');
	}

	/**
	 * Audio sources are custody too: record the digest of the exact file the
	 * renderer will mix, so finalize can prove it has not been replaced. Clips
	 * already carry their digests from intake; audio tracks arrive as local
	 * files and are hashed on the first save. A digest that was already
	 * recorded is custody evidence, so it is never overwritten: the bytes on
	 * disk must still match it, and a mismatch is refused instead of silently
	 * adopting new audio under the same path.
	 */
	function recordAudioDigests(
		draft: CompilationDraft,
		priorTracks: readonly { readonly id: string; readonly sourceSha256?: string }[]
	): CompilationDraft {
		if (draft.audioTracks.length === 0) return draft;
		return {
			...draft,
			audioTracks: draft.audioTracks.map((track) => {
				const prior = priorTracks.find((candidate) => candidate.id === track.id);
				const expected = track.sourceSha256 ?? prior?.sourceSha256;
				const actual = digestFile(track.filePath);
				if (expected !== undefined && expected !== actual)
					throw new CompilationDraftError(
						'audio_source_digest_mismatch',
						`Audio source bytes do not match the recorded custody digest: ${track.id}`,
						409
					);
				return track.sourceSha256 === actual ? track : { ...track, sourceSha256: actual };
			})
		};
	}

	function createAtRevisionZero(projectId: string, draft: CompilationDraft) {
		const existing = store.getProject(projectId);
		if (existing && existing.tenantRef !== tenantRef)
			throw new CompilationDraftError(
				'compilation_draft_tenant_mismatch',
				'Draft belongs to another tenant',
				403
			);
		const latest = store.getLatestSpec(projectId);
		validateSources(draft);
		const createdDraft = recordAudioDigests(draft, []);
		if (latest && latest.schema === COMPILATION_DRAFT_SCHEMA) {
			// A create retried after its first response was lost is a replay,
			// not a conflict, when custody normalization lands on the same
			// bytes the stored draft already carries.
			const storedDraft = compilationDraftSchema.parse(latest.spec);
			if (existing && isDeepStrictEqual(storedDraft, createdDraft))
				return { project: existing, record: latest, draft: storedDraft, replayed: true };
			throw new CompilationDraftError(
				'compilation_draft_exists',
				'A compilation draft already exists for this project. Reload before saving.',
				409
			);
		}
		const { project } = store.createProjectIdempotently({
			id: projectId,
			tenantRef,
			name: draft.title
		});
		try {
			const record = store.appendImmutableSpec({
				projectId,
				schema: COMPILATION_DRAFT_SCHEMA,
				spec: createdDraft,
				expectedRevision: 0
			});
			return { project, record, draft: createdDraft, replayed: false };
		} catch (error) {
			if (error instanceof ControlPlaneConflictError)
				throw new CompilationDraftError(
					'expected_project_revision_mismatch',
					'Draft changed elsewhere. Reload before saving; your edits have not been overwritten.',
					409
				);
			throw error;
		}
	}

	return {
		get,
		list() {
			return store.listLatestSpecs(tenantRef, COMPILATION_DRAFT_SCHEMA).map((record) => {
				const draft = compilationDraftSchema.parse(record.spec);
				return {
					projectId: record.projectId,
					title: draft.title,
					revision: record.revision,
					sha256: record.sha256,
					clipCount: draft.clips.length,
					durationSeconds: compilationDuration(draft),
					holdCount: draft.clips.length
				};
			});
		},
		save(input: { projectId: string; expectedRevision: number; draft: unknown }) {
			const parsed = compilationDraftSchema.safeParse(input.draft);
			if (!parsed.success)
				throw new CompilationDraftError('compilation_draft_invalid', parsed.error.message);
			const draft = parsed.data;
			const project = store.getProject(input.projectId);
			if (project && project.tenantRef !== tenantRef)
				throw new CompilationDraftError(
					'compilation_draft_tenant_mismatch',
					'Draft belongs to another tenant',
					403
				);
			const conflict = findProjectDraftKindConflict(
				store,
				input.projectId,
				COMPILATION_DRAFT_SCHEMA
			);
			if (conflict)
				throw new CompilationDraftError(
					'project_draft_kind_conflict',
					projectDraftKindConflictMessage(input.projectId, conflict),
					409
				);

			// Revision zero creates once or replays the exact same custody-bound draft.
			if (input.expectedRevision === 0) return createAtRevisionZero(input.projectId, draft);

			const previous = get(input.projectId);
			for (const clip of draft.clips) {
				const prior = previous.draft.clips.find((c) => c.id === clip.id);
				// Editing credits/order is not authority to replace custody or clear review holds.
				if (
					!prior ||
					[
						'contentDid',
						'creatorDid',
						'filePath',
						'sourceSha256',
						'originalFilePath',
						'originalSha256',
						'sourceDurationSeconds',
						'sourceKind'
					].some((key) => clip[key] !== prior[key]) ||
					!isDeepStrictEqual(clip.metadataEvidence, prior.metadataEvidence) ||
					prior.holdReasons.some((reason) => !clip.holdReasons.includes(reason))
				)
					throw new CompilationDraftError(
						'compilation_draft_custody_immutable',
						'Source custody, submitted metadata, and existing holds cannot be changed by draft editing'
					);
			}
			validateSources(draft);
			for (const audio of draft.audioTracks) {
				const prior = previous.draft.audioTracks.find((track) => track.id === audio.id);
				// An audio track is custody too: repointing the path or dropping
				// a recorded digest would let an edit silently adopt new bytes
				// while keeping readiness green and finalize permanently red.
				if (
					prior &&
					(prior.filePath !== audio.filePath ||
						(prior.sourceSha256 !== undefined && prior.sourceSha256 !== audio.sourceSha256))
				)
					throw new CompilationDraftError(
						'compilation_draft_custody_immutable',
						'Audio source custody cannot be replaced by draft editing'
					);
			}
			const savedDraft = recordAudioDigests(draft, previous.draft.audioTracks);
			try {
				const record = store.appendImmutableSpec({
					projectId: input.projectId,
					schema: COMPILATION_DRAFT_SCHEMA,
					spec: savedDraft,
					expectedRevision: input.expectedRevision,
					replayIfUnchanged: true
				});
				return {
					project: previous.project,
					record,
					draft: savedDraft,
					replayed: record.revision === previous.record.revision
				};
			} catch (error) {
				if (error instanceof ControlPlaneConflictError)
					throw new CompilationDraftError(
						'expected_project_revision_mismatch',
						'Draft changed elsewhere. Reload before saving; your edits have not been overwritten.',
						409
					);
				throw error;
			}
		}
	};
}
