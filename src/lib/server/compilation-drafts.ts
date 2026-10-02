// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { isAbsolute } from 'node:path';
import { statSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import {
	compilationDraftSchema,
	COMPILATION_DRAFT_SCHEMA,
	compilationDuration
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
			try {
				const record = store.appendImmutableSpec({
					projectId: input.projectId,
					schema: COMPILATION_DRAFT_SCHEMA,
					spec: draft,
					expectedRevision: input.expectedRevision,
					replayIfUnchanged: true
				});
				return {
					project: previous.project,
					record,
					draft,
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
