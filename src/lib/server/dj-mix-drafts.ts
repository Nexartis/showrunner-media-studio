// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { isAbsolute } from 'node:path';
import { statSync, lstatSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import {
	DJ_MIX_DRAFT_SCHEMA,
	djMixDraftSchema,
	djMixDuration,
	type DjMixDraft
} from '../dj-mix/contracts.ts';
import type { ControlPlaneStore } from './local-sqlite/contracts.ts';
import { checkContainment } from './media-boundary.ts';
import { audioMediaTypeForFileName } from './intake/audio-source-node.ts';
import { ControlPlaneConflictError } from './local-sqlite/errors.ts';
import {
	findProjectDraftKindConflict,
	projectDraftKindConflictMessage
} from './compilation-drafts.ts';

const PROJECT_ID = /^[a-z0-9](?:[a-z0-9_-]{0,126}[a-z0-9])?$/;

/**
 * Fields that define audio custody. Editing tracks, branding, title or output
 * is permitted; replacing or mutating the underlying audio sources is not.
 */
const AUDIO_CUSTODY_KEYS = [
	'id',
	'filePath',
	'sha256',
	'byteLength',
	'durationSeconds',
	'sampleRate',
	'channels',
	'bitDepth',
	'codec',
	'startOffsetSeconds'
] as const;

export class DjMixDraftError extends Error {
	constructor(
		readonly code: string,
		message: string,
		readonly status = 400
	) {
		super(message);
		this.name = 'DjMixDraftError';
	}
}

function assertProjectId(projectId: string): void {
	if (!PROJECT_ID.test(projectId))
		throw new DjMixDraftError(
			'dj_mix_draft_project_invalid',
			'Project id must be a lowercase slug (letters, digits, dash or underscore)',
			400
		);
}

function assertAudioSources(draft: DjMixDraft, roots: readonly string[]): void {
	for (const source of draft.audio.sources) {
		const refuse = () =>
			new DjMixDraftError(
				'dj_mix_draft_source_refused',
				`Audio source is unavailable, outside the configured media roots, or not a supported audio file: ${source.id}`,
				400
			);
		if (!isAbsolute(source.filePath)) throw refuse();
		if (!checkContainment(source.filePath, [...roots]).allowed) throw refuse();
		let isFile: boolean;
		try {
			isFile = statSync(source.filePath).isFile();
		} catch {
			isFile = false;
		}
		if (!isFile) throw refuse();
		try {
			audioMediaTypeForFileName(source.filePath);
		} catch {
			throw refuse();
		}
	}
}

function assertAudioCustody(previous: DjMixDraft, next: DjMixDraft): void {
	const refuse = () =>
		new DjMixDraftError(
			'dj_mix_draft_audio_immutable',
			'Audio source custody cannot be changed by draft editing',
			400
		);
	const priorById = new Map(previous.audio.sources.map((source) => [source.id, source]));
	if (priorById.size !== next.audio.sources.length) throw refuse();
	for (const source of next.audio.sources) {
		const prior = priorById.get(source.id);
		if (!prior) throw refuse();
		for (const key of AUDIO_CUSTODY_KEYS) {
			if (source[key] !== prior[key]) throw refuse();
		}
	}
}

function assertEncodedAssembly(draft: DjMixDraft, roots: readonly string[]): void {
	const assembly = draft.encodedAssembly;
	if (!assembly) return;
	for (const source of [assembly.editEvidence, assembly.soundtrack, ...assembly.parts]) {
		if (!isAbsolute(source.filePath) || !checkContainment(source.filePath, [...roots]).allowed)
			throw new DjMixDraftError(
				'dj_mix_assembly_source_refused',
				'Encoded assembly source is outside the configured media roots.'
			);
		try {
			if (lstatSync(source.filePath).isFile()) continue;
		} catch {
			// Refuse paths that disappeared before the draft was saved.
		}
		throw new DjMixDraftError(
			'dj_mix_assembly_source_refused',
			'Encoded assembly sources must be regular files.'
		);
	}
}

function assertDraftCustody(previous: DjMixDraft, next: DjMixDraft): void {
	assertAudioCustody(previous, next);
	if (previous.encodedAssembly && !isDeepStrictEqual(previous, next))
		throw new DjMixDraftError(
			'dj_mix_assembly_immutable',
			'An encoded assembly revision is locked. Create a new project for an edited assembly.',
			409
		);
}

function assertProductionSources(draft: DjMixDraft, roots: readonly string[]): void {
	if (!draft.production) return;
	for (const source of [
		...draft.production.videoLayers.flatMap((layer) => layer.clips),
		...draft.production.audioLayers.flatMap((layer) => layer.clips)
	]) {
		let allowed: boolean;
		try {
			allowed =
				isAbsolute(source.filePath) &&
				checkContainment(source.filePath, [...roots]).allowed &&
				lstatSync(source.filePath).isFile();
		} catch {
			allowed = false;
		}
		if (!allowed)
			throw new DjMixDraftError(
				'dj_mix_production_source_refused',
				'Production assets must be regular files inside the configured media roots.'
			);
	}
}

export function createDjMixDraftService(
	store: ControlPlaneStore,
	tenantRef: string,
	roots: readonly string[]
) {
	function get(projectId: string) {
		assertProjectId(projectId);
		const project = store.getProject(projectId);
		if (!project)
			throw new DjMixDraftError('dj_mix_draft_not_found', 'DJ mix draft project not found', 404);
		if (project.tenantRef !== tenantRef)
			throw new DjMixDraftError(
				'dj_mix_draft_tenant_mismatch',
				'DJ mix draft belongs to another tenant',
				403
			);
		const latest = store.getLatestSpec(projectId);
		if (!latest || latest.schema !== DJ_MIX_DRAFT_SCHEMA)
			throw new DjMixDraftError('dj_mix_draft_not_found', 'DJ mix draft not found', 404);
		return {
			project,
			record: { projectId: latest.projectId, revision: latest.revision, sha256: latest.sha256 },
			draft: djMixDraftSchema.parse(latest.spec)
		};
	}

	return {
		get,
		list() {
			return store
				.listLatestSpecs(tenantRef, DJ_MIX_DRAFT_SCHEMA)
				.map((record) => {
					const draft = djMixDraftSchema.parse(record.spec);
					return {
						projectId: record.projectId,
						title: draft.title,
						artist: draft.artist,
						revision: record.revision,
						sha256: record.sha256,
						trackCount: draft.tracks.length,
						durationSeconds: djMixDuration(draft)
					};
				})
				.sort((left, right) => left.title.localeCompare(right.title));
		},
		save(input: { projectId: string; expectedRevision: number; draft: unknown }) {
			assertProjectId(input.projectId);
			const parsed = djMixDraftSchema.safeParse(input.draft);
			if (!parsed.success)
				throw new DjMixDraftError('dj_mix_draft_invalid', parsed.error.message, 400);
			const draft = parsed.data;

			let project = store.getProject(input.projectId);
			if (project && project.tenantRef !== tenantRef)
				throw new DjMixDraftError(
					'dj_mix_draft_tenant_mismatch',
					'DJ mix draft belongs to another tenant',
					403
				);
			const latest = project ? store.getLatestSpec(input.projectId) : undefined;
			const conflict = project
				? findProjectDraftKindConflict(store, input.projectId, DJ_MIX_DRAFT_SCHEMA)
				: undefined;
			if (conflict)
				throw new DjMixDraftError(
					'project_draft_kind_conflict',
					projectDraftKindConflictMessage(input.projectId, conflict),
					409
				);
			let previous =
				latest && latest.schema === DJ_MIX_DRAFT_SCHEMA
					? { record: latest, draft: djMixDraftSchema.parse(latest.spec) }
					: undefined;

			assertAudioSources(draft, roots);
			assertProductionSources(draft, roots);
			assertEncodedAssembly(draft, roots);
			// Audio custody is immutable across edits; tracks and branding are not custody.
			if (previous) assertDraftCustody(previous.draft, draft);

			if (!project) {
				// Two first-saves race on the same project id; create idempotently and
				// re-read so the loser replays or gets a revision conflict, never SQLite noise.
				const created = store.createProjectIdempotently({
					id: input.projectId,
					tenantRef,
					name: draft.title
				});
				project = created.project;
				if (project.tenantRef !== tenantRef)
					throw new DjMixDraftError(
						'dj_mix_draft_tenant_mismatch',
						'DJ mix draft belongs to another tenant',
						403
					);
				if (!created.created && !previous) {
					const racedConflict = findProjectDraftKindConflict(
						store,
						input.projectId,
						DJ_MIX_DRAFT_SCHEMA
					);
					if (racedConflict)
						throw new DjMixDraftError(
							'project_draft_kind_conflict',
							projectDraftKindConflictMessage(input.projectId, racedConflict),
							409
						);
					const raced = store.getLatestSpec(input.projectId);
					if (raced?.schema === DJ_MIX_DRAFT_SCHEMA) {
						previous = { record: raced, draft: djMixDraftSchema.parse(raced.spec) };
						assertDraftCustody(previous.draft, draft);
					}
				}
			}

			try {
				const record = store.appendImmutableSpec({
					projectId: input.projectId,
					schema: DJ_MIX_DRAFT_SCHEMA,
					spec: draft,
					expectedRevision: input.expectedRevision,
					replayIfUnchanged: true
				});
				return {
					project,
					record: { projectId: record.projectId, revision: record.revision, sha256: record.sha256 },
					draft,
					replayed: previous !== undefined && record.revision === previous.record.revision
				};
			} catch (error) {
				if (error instanceof ControlPlaneConflictError)
					throw new DjMixDraftError(
						'expected_project_revision_mismatch',
						'DJ mix draft changed elsewhere. Reload before saving; your edits have not been overwritten.',
						409
					);
				throw error;
			}
		}
	};
}
