// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash } from 'node:crypto';
import { musicalContextSchema } from '../dj-mix/provenance';
import {
	libraryTrackSnapshotSchema,
	visualRecipeSchema,
	type LibraryCatalogView,
	type LibraryTrack,
	type VisualRecipe
} from '../dj-mix/visual-recipe';
export class LibraryConnectorError extends Error {
	constructor(
		readonly code: string,
		readonly status: number,
		message: string
	) {
		super(message);
	}
}
function canonical(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonical);
	if (value && typeof value === 'object')
		return Object.fromEntries(
			Object.entries(value)
				.sort(([a], [b]) => a.localeCompare(b))
				.filter(([, v]) => v !== undefined)
				.map(([k, v]) => [k, canonical(v)])
		);
	return value;
}
export function librarySnapshotSha256(value: unknown): string {
	return createHash('sha256')
		.update(JSON.stringify(canonical(value)))
		.digest('hex');
}
export function librarySourceUrl(environment: Record<string, unknown> = {}): string {
	const raw = environment.MEDIA_STUDIO_LIBRARY_URL ?? 'http://127.0.0.1:47831';
	try {
		const url = new URL(String(raw));
		if (
			url.protocol !== 'http:' ||
			!['127.0.0.1', 'localhost'].includes(url.hostname) ||
			url.username ||
			url.password ||
			url.pathname !== '/' ||
			url.search ||
			url.hash
		)
			throw Error();
		return url.origin;
	} catch {
		throw new LibraryConnectorError(
			'library_url_refused',
			503,
			'Music library URL must be a local loopback HTTP origin'
		);
	}
}
function optionalNumber(value: unknown) {
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
function text(value: unknown) {
	return typeof value === 'string' ? value : '';
}
export function normalizeLibraryTrack(
	raw: Record<string, unknown>,
	versionId?: string
): LibraryTrack {
	const versions = (Array.isArray(raw.versions) ? raw.versions : []).map(
		(v: Record<string, unknown>) => ({
			id: text(v.id),
			...(/^[a-f0-9]{64}$/.test(text(v.sha256)) ? { sha256: text(v.sha256) } : {}),
			...(optionalNumber(v.durationSeconds) !== undefined
				? { durationSeconds: optionalNumber(v.durationSeconds) }
				: {}),
			...(typeof v.audioAvailable === 'boolean' ? { audioAvailable: v.audioAvailable } : {})
		})
	);
	const sourceField = (fields: string[]) =>
		fields.find((key) => raw[key] !== undefined && raw[key] !== null && raw[key] !== '');
	const bpmField = sourceField(['verifiedBpm', 'measuredBpm', 'requestedBpm']),
		keyField = sourceField(['verifiedKey', 'detectedKey', 'requestedKey']);
	const recipe =
		raw.visualRecipe === undefined || raw.visualRecipe === null
			? undefined
			: visualRecipeSchema.parse(raw.visualRecipe);
	const redactedMetadataPaths: string[] = [];
	function redact(value: unknown, path = 'generationProvenance'): unknown {
		if (Array.isArray(value)) return value.map((item, i) => redact(item, path + '.' + i));
		if (value && typeof value === 'object')
			return Object.fromEntries(
				Object.entries(value).map(([key, item]) => {
					if (
						/(?:api.?key|authorization|credential|password|access.?token|secret|^token$)/i.test(key)
					) {
						redactedMetadataPaths.push(path + '.' + key);
						return [key, '[redacted]'];
					}
					return [key, redact(item, path + '.' + key)];
				})
			);
		return value;
	}
	const snapshot = libraryTrackSnapshotSchema.parse({
		title: text(raw.title),
		artist: text(raw.artist),
		genre: text(raw.genre),
		...(bpmField ? { bpm: optionalNumber(raw[bpmField]) } : {}),
		...(keyField ? { key: text(raw[keyField]) } : {}),
		metadataSources: {
			...(bpmField ? { bpm: bpmField } : {}),
			...(keyField ? { key: keyField } : {})
		},
		prompt: text(raw.prompt),
		lyrics: text(raw.lyrics),
		generationProvenance: redact(
			raw.generationProvenance && typeof raw.generationProvenance === 'object'
				? raw.generationProvenance
				: {}
		),
		redactedMetadataPaths,
		...(recipe ? { visualRecipe: recipe } : {}),
		selectedVersionId: text(raw.selectedVersionId),
		versions
	});
	const id = text(raw.id),
		revision = Number.isSafeInteger(raw.revision) ? Number(raw.revision) : 0;
	const selected = versions.find((v) => v.id === (versionId ?? snapshot.selectedVersionId));
	const hash =
		selected?.sha256 ??
		(selected?.id === 'original' && /^[a-f0-9]{64}$/.test(text(raw.sourceSha256))
			? text(raw.sourceSha256)
			: undefined);

	if (selected?.id === 'original' && hash && !selected.sha256) {
		selected.sha256 = hash;
		const original = snapshot.versions.find((version) => version.id === 'original');
		if (original) original.sha256 = hash;
	}
	if (selected && hash) {
		const sourceVersion = (Array.isArray(raw.versions) ? raw.versions : []).find(
			(version: Record<string, unknown>) => version.id === selected.id
		) as Record<string, unknown> | undefined;
		const review = raw.arrangementReview as Record<string, unknown> | undefined;
		const warnings: string[] = [];
		if (selected.audioAvailable === false)
			warnings.push(
				'Audio is unavailable; this historical metadata reference does not admit audio bytes.'
			);
		if (review && review.versionId !== selected.id)
			warnings.push('Arrangement review belongs to another audio version; it was not inherited.');
		snapshot.musicalContext = musicalContextSchema.parse({
			versionId: selected.id,
			sourceSha256: hash,
			...(review?.versionId === selected.id ? { arrangementReview: review } : {}),
			...(sourceVersion
				? {
						versionLineage: {
							...(typeof sourceVersion.sourceVersionId === 'string'
								? { sourceVersionId: sourceVersion.sourceVersionId }
								: {}),
							...(typeof sourceVersion.label === 'string' ? { label: sourceVersion.label } : {}),
							...(typeof sourceVersion.kind === 'string' ? { kind: sourceVersion.kind } : {}),
							...(typeof sourceVersion.masteringStatus === 'string'
								? { masteringStatus: sourceVersion.masteringStatus }
								: {}),
							...(sourceVersion.settings && typeof sourceVersion.settings === 'object'
								? {
										settings: redact(
											sourceVersion.settings,
											'musicalContext.versionLineage.settings'
										)
									}
								: {})
						}
					}
				: {}),
			warnings
		});
	}

	snapshot.redactedMetadataPaths = redactedMetadataPaths;
	const reference =
		selected && hash
			? {
					libraryId: 'solunaria-local' as const,
					trackId: id,
					versionId: selected.id,
					sourceSha256: hash,
					sourceRevision: revision,
					snapshotSha256: librarySnapshotSha256(snapshot),
					snapshot
				}
			: undefined;
	return {
		...snapshot,
		id,
		revision,
		...(recipe ? { visualRecipe: recipe } : {}),
		...(reference ? { reference } : {}),
		linkStatus: reference ? 'resolved' : 'unavailable',
		...(reference
			? selected?.audioAvailable === false
				? { linkMessage: 'Historical metadata linked; audio for this version is unavailable.' }
				: {}
			: {
					linkMessage: 'Requested audio version is missing or has no recorded source hash'
				})
	};
}
export function createLibraryConnector(
	options: { environment?: Record<string, unknown>; fetcher?: typeof fetch } = {}
) {
	const origin = librarySourceUrl(options.environment),
		fetcher = options.fetcher ?? fetch;
	async function request(path: string, init: RequestInit = {}) {
		let response: Response;
		try {
			response = await fetcher(origin + path, {
				...init,
				redirect: 'error',
				signal: AbortSignal.timeout(15000)
			});
		} catch {
			throw new LibraryConnectorError(
				'library_unavailable',
				503,
				'Local music library is not reachable'
			);
		}
		if (!response.ok) {
			await response.body?.cancel();
			throw new LibraryConnectorError(
				response.status === 409 ? 'library_revision_mismatch' : 'library_request_failed',
				response.status === 409 ? 409 : response.status === 404 ? 404 : 400,
				response.status === 409
					? 'Music metadata changed; refresh before saving'
					: 'Music library refused the operation'
			);
		}
		if (Number(response.headers.get('content-length')) > 32000000) {
			await response.body?.cancel();
			throw new LibraryConnectorError(
				'library_response_too_large',
				503,
				'Music library response exceeds supported size'
			);
		}
		const bytes = await response.arrayBuffer();
		if (bytes.byteLength > 32000000)
			throw new LibraryConnectorError(
				'library_response_too_large',
				503,
				'Music library response exceeds supported size'
			);
		try {
			return JSON.parse(new TextDecoder().decode(bytes));
		} catch {
			throw new LibraryConnectorError(
				'library_response_invalid',
				503,
				'Music library returned invalid metadata'
			);
		}
	}
	async function list(
		input: { query?: string; trackId?: string; versionId?: string } = {}
	): Promise<LibraryCatalogView> {
		// Filter upstream before transfer: the full analysis catalog can exceed the response cap.
		// Exact audio references still pin revision + version hash + snapshot, never catalogVersion.
		const query = input.query?.trim() ?? '';
		const params = new URLSearchParams({ limit: '100', offset: '0' });
		if (input.trackId) params.set('trackId', input.trackId);
		else if (query) params.set('query', query);
		let data;
		try {
			data = await request('/api/studio/catalog?' + params);
		} catch (error) {
			if (error instanceof LibraryConnectorError && error.status === 404)
				throw new LibraryConnectorError(
					'library_projection_unavailable',
					503,
					'Music library needs the Studio metadata endpoint; update the local library service'
				);
			throw error;
		}
		if (
			!data ||
			!Array.isArray(data.tracks) ||
			data.tracks.length > 100 ||
			!Number.isSafeInteger(data.total) ||
			data.total < data.tracks.length ||
			typeof data.catalogVersion !== 'string' ||
			data.tracks.some(
				(track: unknown) =>
					!track ||
					typeof track !== 'object' ||
					(input.trackId && (track as Record<string, unknown>).id !== input.trackId)
			)
		)
			throw new LibraryConnectorError(
				'library_response_invalid',
				503,
				'Music library returned an invalid Studio catalog'
			);
		const tracks: LibraryTrack[] = data.tracks.map((track: Record<string, unknown>) =>
			normalizeLibraryTrack(track, input.trackId === track.id ? input.versionId : undefined)
		);
		return {
			ok: true,
			libraryId: 'solunaria-local',
			catalogVersion: data.catalogVersion,
			// Digest covers this returned view; each track reference has its own snapshot digest.
			catalogSha256: librarySnapshotSha256(tracks),
			tracks,
			total: data.total
		};
	}
	async function saveRecipe(input: {
		trackId: string;
		expectedRevision: number;
		recipe: VisualRecipe | null;
	}): Promise<LibraryCatalogView> {
		if (
			typeof input.trackId !== 'string' ||
			!input.trackId ||
			input.trackId.length > 300 ||
			!Number.isSafeInteger(input.expectedRevision) ||
			input.expectedRevision < 0
		)
			throw new LibraryConnectorError(
				'library_recipe_request_invalid',
				400,
				'Track identity and exact source revision are required'
			);
		const recipe = input.recipe === null ? null : visualRecipeSchema.parse(input.recipe);
		await request('/api/tracks/' + encodeURIComponent(input.trackId), {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ revision: input.expectedRevision, visualRecipe: recipe })
		});
		return list({ trackId: input.trackId });
	}
	return { list, saveRecipe };
}

/** Candidate discovery only; the caller must explicitly bind the chosen identity. */
export function resolveLibraryTrackMatch(
	tracks: LibraryTrack[],
	input: { title?: string; artist?: string; sourceSha256?: string }
) {
	const normalize = (value: string) => value.normalize('NFKC').trim().toLocaleLowerCase();
	const byHash = input.sourceSha256
		? tracks.filter((track) =>
				track.versions.some((version) => version.sha256 === input.sourceSha256)
			)
		: [];
	const candidates = input.sourceSha256
		? byHash
		: tracks.filter(
				(track) =>
					input.title &&
					normalize(track.title) === normalize(input.title) &&
					(!input.artist || normalize(track.artist) === normalize(input.artist))
			);
	return {
		status:
			candidates.length === 1
				? ('resolved' as const)
				: candidates.length
					? ('ambiguous' as const)
					: ('unmatched' as const),
		evidence: input.sourceSha256 ? ('source-sha256' as const) : ('exact-metadata' as const),
		candidates: candidates.map((track) => ({
			trackId: track.id,
			versionId: input.sourceSha256
				? track.versions.find((version) => version.sha256 === input.sourceSha256)?.id
				: track.selectedVersionId
		}))
	};
}
