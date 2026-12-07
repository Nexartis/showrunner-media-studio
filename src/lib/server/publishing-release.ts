// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, isAbsolute, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
	publishingReleaseSchema,
	PUBLISHING_DRAFT_SCHEMA,
	publishingReadiness,
	publicPublishingMetadata,
	type PublishingRelease
} from '../publishing/release.ts';
import {
	launchEvidenceConflict,
	publishingDestinationPlan,
	publishingHandoffRequest,
	publishingLaunchRecordRequest,
	type PublishingDestination,
	type RecordedLaunchEvidence
} from '../publishing/delivery.ts';
import type { ControlPlaneStore } from './local-sqlite/contracts.ts';
import { checkContainment } from './media-boundary.ts';
import { ControlPlaneConflictError } from './local-sqlite/errors.ts';
import { findProjectDraftKindConflict } from './compilation-drafts.ts';

export class PublishingReleaseError extends Error {
	constructor(
		readonly code: string,
		message: string,
		readonly status = 400
	) {
		super(message);
		this.name = 'PublishingReleaseError';
	}
}
import type { PublishingArtworkProvider } from './publishing-artwork.ts';
type Cover = PublishingRelease['albumArtwork'];
type ArtworkTake = {
	id: string;
	slot: number;
	state: 'quoted' | 'starting' | 'processing' | 'ready' | 'failed';
	model: string;
	prompt?: string;
	quoteId?: string;
	expiresAt?: string;
	credits?: number;
	jobId?: string;
	asset?: Cover;
};
type StoredRelease = {
	packageRoot: string;
	release: PublishingRelease;
	verifiedAt: string;
	artworkTakes?: ArtworkTake[];
	launchEvidence?: RecordedLaunchEvidence[];
};
type ArtworkAction = { projectId: string; expectedRevision: number; slot: number; takeId?: string };
const activeTakes = new Set<string>();

const fail = (code: string, message: string, status = 400) =>
	new PublishingReleaseError(code, message, status);
const validProjectId = (id: string) => /^publishing-[a-z0-9][a-z0-9_-]{0,100}$/.test(id);
function custody(release: PublishingRelease) {
	return {
		releaseId: release.releaseId,
		destination: release.destination,
		artistHandle: release.artistHandle,
		albumArtwork: { ...release.albumArtwork, review: undefined },
		tracks: release.tracks.map((track) => ({
			order: track.order,
			source: track.source,
			audio: track.audio,
			artwork: { ...track.artwork, review: undefined }
		}))
	};
}
async function hashFile(path: string) {
	const hash = createHash('sha256');
	for await (const chunk of createReadStream(path)) hash.update(chunk);
	return hash.digest('hex');
}
export function createPublishingReleaseService(
	store: ControlPlaneStore,
	tenantRef: string,
	roots: readonly string[],
	artworkProvider?: PublishingArtworkProvider
) {
	function bounded(path: string) {
		const allowed = checkContainment(path, [...roots]);
		if (!isAbsolute(path) || !allowed.allowed)
			throw fail(
				'publishing_source_refused',
				'Release files must be inside the configured media intake roots.'
			);
		return allowed.canonical;
	}
	function stored(projectId: string) {
		if (!validProjectId(projectId))
			throw fail('publishing_project_invalid', 'Choose a publishing release project.');
		const project = store.getProject(projectId);
		if (!project) throw fail('publishing_not_found', 'Release review not found.', 404);
		if (project.tenantRef !== tenantRef)
			throw fail('publishing_tenant_mismatch', 'Release belongs to another tenant.', 403);
		const record = store.getLatestSpec(projectId);
		if (record?.schema !== PUBLISHING_DRAFT_SCHEMA)
			throw fail('publishing_not_found', 'Release review not found.', 404);
		const raw = record.spec as StoredRelease;
		const release = publishingReleaseSchema.parse(raw.release);
		return { record, data: { ...raw, release } };
	}
	function releaseHash(release: PublishingRelease) {
		return createHash('sha256')
			.update(JSON.stringify(publicPublishingMetadata(release)))
			.digest('hex');
	}
	function response(projectId: string) {
		const { record, data } = stored(projectId);
		const stream = (path: string) =>
			'/api/compilation/stream?path=' + encodeURIComponent(resolve(data.packageRoot, path));
		return {
			record: { projectId, revision: record.revision, sha256: record.sha256 },
			release: data.release,
			verifiedAt: data.verifiedAt,
			artworkGenerationAvailable: Boolean(artworkProvider),
			artworkTakes: (data.artworkTakes ?? []).map((take) => ({
				id: take.id,
				slot: take.slot,
				model: take.model,
				state: take.state,
				prompt: take.prompt,
				credits: take.credits,
				expiresAt: take.expiresAt,
				sha256: take.asset?.sha256,
				preview: take.asset ? stream(take.asset.relativePath) : undefined
			})),
			readiness: publishingReadiness(data.release),
			releaseSha256: releaseHash(data.release),
			launchEvidence: data.launchEvidence ?? [],
			media: {
				albumArtwork: stream(data.release.albumArtwork.relativePath),
				tracks: data.release.tracks.map((track) => ({
					order: track.order,
					audio: stream(track.audio.relativePath),
					artwork: stream(track.artwork.relativePath)
				}))
			}
		};
	}
	async function verify(release: PublishingRelease, packageRoot: string) {
		bounded(packageRoot);
		const files = [
			{ file: release.albumArtwork, kind: 'image' },
			...release.tracks.flatMap((track) => [
				{ file: track.audio, kind: 'audio' },
				{ file: track.artwork, kind: 'image' }
			])
		];
		for (const { file, kind } of files) {
			const path = bounded(resolve(packageRoot, file.relativePath));
			if (!checkContainment(path, [packageRoot]).allowed)
				throw fail('publishing_source_refused', 'A release file resolves outside its package.');
			const suffix = extname(path).toLowerCase();
			if (
				!(
					kind === 'audio'
						? ['.wav', '.flac', '.mp3', '.m4a', '.aac', '.ogg']
						: ['.jpg', '.jpeg', '.png', '.webp']
				).includes(suffix)
			)
				throw fail('publishing_format_invalid', 'Use supported audio and artwork files.');
			let info;
			try {
				info = await stat(path);
			} catch {
				throw fail('publishing_media_missing', 'A release file is unavailable.', 404);
			}
			if (!info.isFile() || info.size !== file.bytes || (await hashFile(path)) !== file.sha256)
				throw fail(
					'publishing_media_changed',
					'A release file differs from its pinned size or checksum.',
					409
				);
		}
	}
	function persist(projectId: string, expectedRevision: number, data: StoredRelease) {
		if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
			throw fail(
				'publishing_revision_invalid',
				'Expected revision must be a non-negative integer.'
			);
		let project = store.getProject(projectId);
		if (!store.getLatestSpec(projectId) && expectedRevision !== 0)
			throw fail('publishing_revision_conflict', 'A new release must start at revision zero.', 409);
		if (project && project.tenantRef !== tenantRef)
			throw fail('publishing_tenant_mismatch', 'Release belongs to another tenant.', 403);
		if (findProjectDraftKindConflict(store, projectId, PUBLISHING_DRAFT_SCHEMA))
			throw fail(
				'project_draft_kind_conflict',
				'Use a dedicated publishing project for this release.',
				409
			);
		if (!project)
			project = store.createProjectIdempotently({
				id: projectId,
				name: data.release.title,
				tenantRef
			}).project;
		if (project.tenantRef !== tenantRef)
			throw fail('publishing_tenant_mismatch', 'Release belongs to another tenant.', 403);
		if (findProjectDraftKindConflict(store, projectId, PUBLISHING_DRAFT_SCHEMA))
			throw fail(
				'project_draft_kind_conflict',
				'Use a dedicated publishing project for this release.',
				409
			);
		try {
			store.appendImmutableSpec({
				projectId,
				schema: PUBLISHING_DRAFT_SCHEMA,
				spec: data,
				expectedRevision,
				replayIfUnchanged: true
			});
		} catch (error) {
			if (error instanceof ControlPlaneConflictError)
				throw fail(
					'publishing_revision_conflict',
					'Release changed elsewhere. Reload the saved revision before saving your edits.',
					409
				);
			throw error;
		}
		return response(projectId);
	}
	function cover(data: StoredRelease, slot: number): Cover {
		if (slot === 0) return data.release.albumArtwork;
		const track = data.release.tracks.find((row) => row.order === slot);
		if (!track) throw fail('publishing_artwork_slot_invalid', 'Choose a cover from this release.');
		return track.artwork;
	}
	function artworkState(input: ArtworkAction) {
		const prior = stored(input.projectId);
		if (prior.record.revision !== input.expectedRevision)
			throw fail(
				'publishing_revision_conflict',
				'Release changed elsewhere. Reopen the saved release before reviewing artwork.',
				409
			);
		cover(prior.data, input.slot);
		return prior;
	}
	function findTake(data: StoredRelease, input: ArtworkAction) {
		const take = data.artworkTakes?.find(
			(entry) => entry.slot === input.slot && entry.id === input.takeId
		);
		if (!take) throw fail('publishing_artwork_take_missing', 'Choose a take from this cover.', 404);
		return take;
	}
	function storeTake(input: ArtworkAction, take: ArtworkTake) {
		const prior = stored(input.projectId);
		const takes = prior.data.artworkTakes ?? [];
		return persist(input.projectId, prior.record.revision, {
			...prior.data,
			artworkTakes: takes.map((entry) => (entry.id === take.id ? take : entry))
		});
	}
	async function withTake<T>(input: ArtworkAction, work: () => Promise<T>) {
		const key = tenantRef + ':' + input.projectId + ':' + input.takeId;
		if (activeTakes.has(key))
			throw fail(
				'publishing_artwork_busy',
				'This take is already being checked. Try again shortly.',
				409
			);
		activeTakes.add(key);
		try {
			return await work();
		} finally {
			activeTakes.delete(key);
		}
	}
	function provider() {
		if (!artworkProvider)
			throw fail(
				'publishing_artwork_unconfigured',
				'This Studio has no AethrMusik artwork connection.',
				503
			);
		return artworkProvider;
	}
	async function checkCover(data: StoredRelease, asset: Cover) {
		const path = bounded(resolve(data.packageRoot, asset.relativePath));
		if (
			!checkContainment(path, [data.packageRoot]).allowed ||
			(await stat(path)).size !== asset.bytes ||
			(await hashFile(path)) !== asset.sha256
		)
			throw fail('publishing_media_changed', 'The artwork differs from its saved checksum.', 409);
	}
	async function saveTakeFile(
		data: StoredRelease,
		take: ArtworkTake,
		bytes: Buffer
	): Promise<Cover> {
		const root = bounded(data.packageRoot);
		const folder = resolve(root, 'artwork-takes');
		await mkdir(folder, { recursive: true });
		const resolved = checkContainment(folder, [root]);
		if (!resolved.allowed || resolved.canonical !== folder)
			throw fail(
				'publishing_source_refused',
				'Artwork takes must stay inside their release package.'
			);
		const relativePath = 'artwork-takes/' + take.id + '.jpg';
		const path = resolve(folder, take.id + '.jpg');
		const asset = {
			relativePath,
			bytes: bytes.length,
			sha256: createHash('sha256').update(bytes).digest('hex'),
			review: 'pending' as const
		};
		try {
			await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
			await checkCover(data, asset);
		}
		return asset;
	}
	return {
		get: response,
		list() {
			return store.listLatestSpecs(tenantRef, PUBLISHING_DRAFT_SCHEMA).map((record) => {
				const release = publishingReleaseSchema.parse((record.spec as StoredRelease).release);
				return {
					projectId: record.projectId,
					title: release.title,
					artist: release.artist,
					revision: record.revision,
					...publishingReadiness(release)
				};
			});
		},
		async importPackage(input: { packagePath: string; expectedRevision: number }) {
			const path = bounded(input.packagePath);
			if (extname(path).toLowerCase() !== '.json')
				throw fail('publishing_package_invalid', 'Choose the release-review.json manifest.');
			const info = await stat(path);
			if (!info.isFile() || info.size > 2 * 1024 ** 2)
				throw fail(
					'publishing_package_invalid',
					'Release manifest must be a JSON file smaller than 2 MB.'
				);
			let parsed;
			try {
				parsed = publishingReleaseSchema.parse(JSON.parse(await readFile(path, 'utf8')));
			} catch {
				throw fail(
					'publishing_release_invalid',
					'Release manifest does not match the publishing review contract.'
				);
			}
			const projectId = 'publishing-' + parsed.releaseId;
			const project = store.getProject(projectId);
			if (project && project.tenantRef !== tenantRef)
				throw fail('publishing_tenant_mismatch', 'Release belongs to another tenant.', 403);
			if (findProjectDraftKindConflict(store, projectId, PUBLISHING_DRAFT_SCHEMA))
				throw fail(
					'project_draft_kind_conflict',
					'Use a dedicated publishing project for this release.',
					409
				);
			const prior = store.getLatestSpec(projectId) ? stored(projectId) : undefined;
			if (prior && resolve(prior.data.packageRoot) !== dirname(path))
				throw fail(
					'publishing_package_location_changed',
					'Open the saved release from its original package location.',
					409
				);
			if (prior && !isDeepStrictEqual(custody(prior.data.release), custody(parsed)))
				throw fail(
					'publishing_custody_immutable',
					'Create a new release identity when replacing audio or artwork.',
					409
				);
			if (prior && !isDeepStrictEqual(prior.data.release, parsed))
				throw fail(
					'publishing_reimport_changed',
					'The imported release already has review edits. Open that release to continue.',
					409
				);
			const packageRoot = dirname(path);
			await verify(parsed, packageRoot);
			return persist(
				projectId,
				input.expectedRevision,
				prior?.data ?? { packageRoot, release: parsed, verifiedAt: new Date().toISOString() }
			);
		},
		async save(input: { projectId: string; expectedRevision: number; release: unknown }) {
			const prior = stored(input.projectId);
			const parsed = publishingReleaseSchema.safeParse(input.release);
			if (!parsed.success)
				throw fail('publishing_release_invalid', 'Check release metadata and review fields.');
			if (!isDeepStrictEqual(custody(prior.data.release), custody(parsed.data)))
				throw fail(
					'publishing_custody_immutable',
					'Review edits must preserve the account, source masters and artwork.',
					409
				);
			const albumCopy = (release: PublishingRelease) => ({
				title: release.title,
				artist: release.artist,
				description: release.description,
				releaseDate: release.releaseDate
			});
			const trackCopy = (track: PublishingRelease['tracks'][number]) => ({
				title: track.title,
				artist: track.artist,
				genre: track.genre,
				tags: track.tags,
				description: track.description,
				explicit: track.explicit,
				language: track.language,
				isrc: track.isrc
			});
			if (!isDeepStrictEqual(albumCopy(prior.data.release), albumCopy(parsed.data)))
				parsed.data.review.metadata = 'pending';
			for (const [index, track] of parsed.data.tracks.entries()) {
				if (!isDeepStrictEqual(trackCopy(prior.data.release.tracks[index]), trackCopy(track)))
					track.review.metadata = 'pending';
				if (track.explicit !== prior.data.release.tracks[index].explicit)
					track.review.explicit = 'pending';
			}
			await verify(parsed.data, prior.data.packageRoot);
			return persist(input.projectId, input.expectedRevision, {
				...prior.data,
				release: parsed.data
			});
		},
		async quoteArtwork(input: ArtworkAction & { prompt: string }) {
			const prior = artworkState(input);
			const takes = prior.data.artworkTakes ?? [];
			if (
				takes.some(
					(take) => take.slot === input.slot && ['starting', 'processing'].includes(take.state)
				)
			)
				throw fail('publishing_artwork_busy', 'Check the active take for this cover first.', 409);
			const quote = await provider().quote(prior.data.release.artistHandle, input.prompt);
			const take: ArtworkTake = {
				id: randomUUID(),
				slot: input.slot,
				state: 'quoted',
				prompt: input.prompt,
				...quote
			};
			return persist(input.projectId, input.expectedRevision, {
				...prior.data,
				artworkTakes: [
					...takes.filter((entry) => !(entry.slot === input.slot && entry.state === 'quoted')),
					take
				]
			});
		},
		async startArtwork(input: ArtworkAction & { credits: number }) {
			return withTake(input, async () => {
				const prior = artworkState(input);
				const take = findTake(prior.data, input);
				if (take.state === 'ready' || take.state === 'processing') return response(input.projectId);
				if (
					!take.quoteId ||
					take.credits !== input.credits ||
					!['quoted', 'starting'].includes(take.state)
				)
					throw fail(
						'publishing_artwork_quote_changed',
						'Review the price for this take again.',
						409
					);
				if (take.state === 'quoted' && Date.parse(take.expiresAt ?? '') <= Date.now())
					throw fail(
						'publishing_artwork_quote_expired',
						'The quote expired. Request the current price.',
						409
					);
				const connection = provider();
				if (take.state === 'quoted') storeTake(input, { ...take, state: 'starting' });
				const jobId = await connection.start(take.quoteId);
				return storeTake(input, { ...take, state: 'processing', jobId });
			});
		},
		async pollArtwork(input: ArtworkAction) {
			return withTake(input, async () => {
				const prior = artworkState(input);
				const take = findTake(prior.data, input);
				if (take.state !== 'processing' || !take.jobId) return response(input.projectId);
				const result = await provider().status(take.jobId, input.slot === 0 ? 3000 : 1200);
				if (result.state === 'processing') return response(input.projectId);
				if (!('bytes' in result)) return storeTake(input, { ...take, state: 'failed' });
				const asset = await saveTakeFile(prior.data, take, result.bytes);
				return storeTake(input, { ...take, state: 'ready', asset });
			});
		},
		async approveArtwork(input: ArtworkAction) {
			const prior = artworkState(input);
			const current = cover(prior.data, input.slot);
			const take = input.takeId ? findTake(prior.data, input) : undefined;
			const asset = take ? take.asset : current;
			if (!asset || (take && take.state !== 'ready'))
				throw fail('publishing_artwork_not_ready', 'Select a completed artwork take.', 409);
			await checkCover(prior.data, asset);
			const release = prior.data.release;
			const takes = prior.data.artworkTakes ?? [];
			const history = takes.some(
				(entry) => entry.slot === input.slot && entry.asset?.sha256 === current.sha256
			)
				? takes
				: [
						...takes,
						{
							id: randomUUID(),
							slot: input.slot,
							model: 'Original cover',
							state: 'ready' as const,
							asset: current
						}
					];
			const selected = { ...asset, review: 'approved' as const };
			if (input.slot === 0) release.albumArtwork = selected;
			else release.tracks[input.slot - 1].artwork = selected;
			return persist(input.projectId, input.expectedRevision, {
				...prior.data,
				release,
				artworkTakes: history
			});
		},
		destinationPlan(projectId: string, destination: PublishingDestination) {
			const { data, record } = stored(projectId);
			return {
				projectId,
				revision: record.revision,
				...publishingDestinationPlan(data.release, destination)
			};
		},
		async prepareHandoff(raw: unknown) {
			const input = publishingHandoffRequest.parse(raw);
			const { data, record } = stored(input.projectId);
			if (record.revision !== input.expectedRevision)
				throw fail(
					'publishing_revision_conflict',
					'Reopen the release before preparing a handoff.',
					409
				);
			const plan = publishingDestinationPlan(data.release, input.destination);
			if (!plan.ready) throw fail('publishing_handoff_blocked', plan.blockers.join(' '), 409);
			await verify(data.release, data.packageRoot);
			if (stored(input.projectId).record.revision !== record.revision)
				throw fail(
					'publishing_revision_conflict',
					'The release changed while checking the files.',
					409
				);
			return {
				schema: 'showrunner-publishing-handoff/v1',
				destination: input.destination,
				delivery: plan.albumHandoff,
				releaseRevision: record.revision,
				releaseSha256: releaseHash(data.release),
				metadata: { ...publicPublishingMetadata(data.release), destination: input.destination }
			};
		},
		recordLaunchEvidence(raw: unknown) {
			const input = publishingLaunchRecordRequest.parse(raw);
			const prior = stored(input.projectId);
			const observedAt = new Date(input.evidence.observedAt).toISOString();
			const evidence =
				input.evidence.step === 'teaser-scheduled'
					? {
							...input.evidence,
							observedAt,
							scheduledAt: new Date(input.evidence.scheduledAt).toISOString()
						}
					: { ...input.evidence, observedAt };
			const saved = prior.data.launchEvidence ?? [];
			const current = saved.find((entry) => entry.step === evidence.step);
			if (current) {
				if (
					Object.entries(evidence).every(([key, value]) => Reflect.get(current, key) === value) &&
					current.releaseSha256 === releaseHash(prior.data.release)
				)
					return response(input.projectId);
			}
			if (prior.record.revision !== input.expectedRevision)
				throw fail(
					'publishing_revision_conflict',
					'Reopen the release before recording the check.',
					409
				);
			const recordedAt = new Date().toISOString();
			const conflict = launchEvidenceConflict(evidence, saved, recordedAt);
			if (conflict) throw fail('publishing_launch_evidence_conflict', conflict, 409);
			return persist(input.projectId, input.expectedRevision, {
				...prior.data,
				launchEvidence: [
					...saved.filter((entry) => entry.step !== evidence.step),
					{
						...evidence,
						recordedAt,
						releaseRevision: prior.record.revision,
						releaseSha256: releaseHash(prior.data.release)
					}
				]
			});
		},
		async exportMetadata(projectId: string) {
			const { data } = stored(projectId);
			await verify(data.release, data.packageRoot);
			return publicPublishingMetadata(data.release);
		}
	};
}
