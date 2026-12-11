// SPDX-License-Identifier: MIT
import { KrakenClient, type KrakenRoom } from '$lib/collaboration/kraken-client';
import * as Y from 'yjs';

import { parseMediaStudioRoomId } from './kraken-room';
import { MEDIA_STUDIO_YJS_KEYS } from './revision-snapshot';
import type { StudioReference } from '$lib/local';
import { CONTENT_COLOR_SIGNAL } from '$lib/studio/content-colors';

export type StudioCollaborationStatus =
	'connecting' | 'connected' | 'offline' | 'revoked' | 'blocked';
const CREATIVE_FIELDS = [
	'projectKind',
	'episodeId',
	'episodeTitle',
	'clipNumber',
	'clipSequence',
	'projectName',
	'purpose',
	'brief',
	'prompt',
	'durationSeconds',
	'resolution',
	'aspectRatio',
	'settingStyle',
	'cameraDirection',
	'audioDirection',
	'storyboard',
	'negativeConstraints',
	'continuityNotes',
	'advancedPromptEnabled',
	'advancedPromptOverride'
] as const;
export type StudioProposalField = (typeof CREATIVE_FIELDS)[number] | 'references';
type CreativeTextField = Exclude<StudioProposalField, 'references'>;

export interface StudioProposalSnapshot {
	projectKind: string;
	episodeId: string;
	episodeTitle: string;
	clipNumber: string;
	clipSequence: string;
	projectName: string;
	purpose: string;
	brief: string;
	prompt: string;
	durationSeconds: string;
	resolution: string;
	aspectRatio: string;
	settingStyle: string;
	cameraDirection: string;
	audioDirection: string;
	storyboard: string;
	negativeConstraints: string;
	continuityNotes: string;
	advancedPromptEnabled: string;
	advancedPromptOverride: string;
	references: StudioReference[];
}

export interface StudioCollaborationState {
	status: StudioCollaborationStatus;
	detail: string;
	conflicts: StudioProposalField[];
	collaboratorCount: number;
}

interface KrakenAccessResponse {
	token: string;
	url: string;
	roomId: string;
	expires_at?: number;
}

interface RoomFactory {
	(input: { url: string; token: string; roomId: string }): KrakenRoom;
}

export interface StudioCollaborationControllerOptions {
	projectId: string;
	initial: Pick<StudioProposalSnapshot, 'prompt' | 'storyboard'> & Partial<StudioProposalSnapshot>;
	presence?: { userId: string; name: string; color?: string };
	fetcher?: typeof fetch;
	roomFactory?: RoomFactory;
}

const LOCAL_ORIGIN = Symbol('media-studio-local-proposal');
const REMOTE_ORIGIN = Symbol('media-studio-remote-proposal');
const INITIAL_ROOM_SYNC_TIMEOUT_MS = 10_000;

async function waitForInitialRoomSync(room: KrakenRoom): Promise<boolean> {
	if (room.provider.synced) return true;
	return new Promise((resolve) => {
		let settled = false;
		const finish = (synced: boolean) => {
			if (settled) return;
			settled = true;
			clearTimeout(timeout);
			room.provider.off('sync', onSync);
			resolve(synced);
		};
		const onSync = (synced: boolean) => {
			if (synced) finish(true);
		};
		const timeout = setTimeout(() => finish(false), INITIAL_ROOM_SYNC_TIMEOUT_MS);
		room.provider.on('sync', onSync);
		// Close the small race between the first check and listener registration.
		if (room.provider.synced) finish(true);
	});
}

export class StudioProposalDocument {
	readonly doc: Y.Doc;
	readonly #pending = new Set<StudioProposalField>();
	readonly #conflicts = new Set<StudioProposalField>();
	readonly #listeners = new Set<(snapshot: StudioProposalSnapshot) => void>();
	#offline = true;

	constructor(
		initial: Pick<StudioProposalSnapshot, 'prompt' | 'storyboard'> &
			Partial<StudioProposalSnapshot>,
		doc = new Y.Doc()
	) {
		this.doc = doc;
		for (const field of CREATIVE_FIELDS) this.#seed(field, initial[field] ?? '');
		for (const reference of initial.references ?? []) this.#seedReference(reference);
		this.#map().observe((event, transaction) => {
			for (const field of CREATIVE_FIELDS) {
				if (
					event.keysChanged.has(field) &&
					transaction.origin !== LOCAL_ORIGIN &&
					this.#pending.has(field)
				) {
					this.#conflicts.add(field);
				}
			}
			this.#emit();
		});
		this.#references().observe((event, transaction) => {
			if (
				event.keysChanged.size > 0 &&
				transaction.origin !== LOCAL_ORIGIN &&
				this.#pending.has('references')
			) {
				this.#conflicts.add('references');
			}
			this.#emit();
		});
	}

	get snapshot(): StudioProposalSnapshot {
		return {
			projectKind: this.#map().get('projectKind') ?? 'bumper',
			episodeId: this.#map().get('episodeId') ?? '',
			episodeTitle: this.#map().get('episodeTitle') ?? '',
			clipNumber: this.#map().get('clipNumber') ?? '1',
			clipSequence: this.#map().get('clipSequence') ?? '[]',
			projectName: this.#map().get('projectName') ?? '',
			purpose: this.#map().get('purpose') ?? '',
			brief: this.#map().get('brief') ?? '',
			prompt: this.#map().get('prompt') ?? '',
			durationSeconds: this.#map().get('durationSeconds') ?? '8',
			resolution: this.#map().get('resolution') ?? '1080p',
			aspectRatio: this.#map().get('aspectRatio') ?? '16:9',
			settingStyle: this.#map().get('settingStyle') ?? '',
			cameraDirection: this.#map().get('cameraDirection') ?? '',
			audioDirection: this.#map().get('audioDirection') ?? '',
			storyboard: this.#map().get('storyboard') ?? '',
			negativeConstraints: this.#map().get('negativeConstraints') ?? '',
			continuityNotes: this.#map().get('continuityNotes') ?? '',
			advancedPromptEnabled: this.#map().get('advancedPromptEnabled') ?? 'false',
			advancedPromptOverride: this.#map().get('advancedPromptOverride') ?? '',
			references: [...this.#references().values()]
				.map((value) => this.#parseReference(value))
				.filter((value): value is StudioReference => value !== null)
		};
	}

	get conflicts(): StudioProposalField[] {
		return [...this.#conflicts];
	}

	setConnected(connected: boolean): void {
		this.#offline = !connected;
		if (connected && this.#conflicts.size === 0) this.#pending.clear();
	}

	seedMissing(
		initial: Pick<StudioProposalSnapshot, 'prompt' | 'storyboard'> & Partial<StudioProposalSnapshot>
	): void {
		this.doc.transact(() => {
			for (const field of CREATIVE_FIELDS) this.#seed(field, initial[field] ?? '');
			for (const reference of initial.references ?? []) this.#seedReference(reference);
		}, REMOTE_ORIGIN);
		this.#emit();
	}

	set(field: CreativeTextField, value: string): void {
		if (!CREATIVE_FIELDS.includes(field)) {
			throw new Error('collaboration_field_forbidden');
		}
		if (this.#map().get(field) === value) return;
		this.doc.transact(() => this.#map().set(field, value), LOCAL_ORIGIN);
		if (this.#offline) this.#pending.add(field);
	}

	setReference(reference: StudioReference): void {
		this.doc.transact(
			() => this.#references().set(reference.id, JSON.stringify(reference)),
			LOCAL_ORIGIN
		);
		if (this.#offline) this.#pending.add('references');
	}

	removeReference(referenceId: string): void {
		this.doc.transact(() => this.#references().delete(referenceId), LOCAL_ORIGIN);
		if (this.#offline) this.#pending.add('references');
	}

	applyRemoteUpdate(update: Uint8Array): void {
		Y.applyUpdate(this.doc, update, REMOTE_ORIGIN);
	}

	encodeUpdate(stateVector?: Uint8Array): Uint8Array {
		return Y.encodeStateAsUpdate(this.doc, stateVector);
	}

	encodeStateVector(): Uint8Array {
		return Y.encodeStateVector(this.doc);
	}

	acknowledgeConflicts(): void {
		this.#conflicts.clear();
		this.#pending.clear();
		this.#emit();
	}

	onChange(listener: (snapshot: StudioProposalSnapshot) => void): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	destroy(): void {
		this.#listeners.clear();
		this.doc.destroy();
	}

	#seed(field: CreativeTextField, value: string): void {
		if (!this.#map().has(field) && value) this.#map().set(field, value);
	}

	#seedReference(reference: StudioReference): void {
		if (!this.#references().has(reference.id)) {
			this.#references().set(reference.id, JSON.stringify(reference));
		}
	}

	#parseReference(value: string): StudioReference | null {
		try {
			const parsed = JSON.parse(value) as StudioReference;
			return parsed && typeof parsed.id === 'string' && typeof parsed.name === 'string'
				? parsed
				: null;
		} catch {
			return null;
		}
	}

	#map(): Y.Map<string> {
		return this.doc.getMap<string>(MEDIA_STUDIO_YJS_KEYS.proposal);
	}

	#references(): Y.Map<string> {
		return this.doc.getMap<string>('media-studio/references');
	}

	#emit(): void {
		const snapshot = this.snapshot;
		for (const listener of this.#listeners) listener(snapshot);
	}
}

export class StudioCollaborationController {
	readonly proposal: StudioProposalDocument;
	readonly #projectId: string;
	readonly #fetcher: typeof fetch;
	readonly #roomFactory: RoomFactory;
	readonly #presence: { userId: string; name: string; color?: string };
	readonly #initial: Pick<StudioProposalSnapshot, 'prompt' | 'storyboard'> &
		Partial<StudioProposalSnapshot>;
	readonly #stateListeners = new Set<(state: StudioCollaborationState) => void>();
	#room: KrakenRoom | null = null;
	#status: StudioCollaborationStatus = 'connecting';
	#detail = 'Connecting to the shared proposal room.';
	#offRoomStatus: (() => void) | null = null;
	#offLocalUpdate: (() => void) | null = null;
	#offRemoteUpdate: (() => void) | null = null;
	#offPresence: (() => void) | null = null;
	#collaboratorCount = 1;

	constructor(options: StudioCollaborationControllerOptions) {
		this.#projectId = options.projectId;
		this.#fetcher =
			options.fetcher ??
			((input, init) => {
				const runtimeFetch = globalThis.fetch;
				return typeof runtimeFetch === 'function'
					? runtimeFetch(input, init)
					: Promise.reject(new Error('fetch_unavailable'));
			});
		this.#roomFactory =
			options.roomFactory ??
			((input) =>
				new KrakenClient({ url: input.url, token: input.token }).createRoom(input.roomId));
		this.#presence = options.presence ?? {
			userId: 'studio-collaborator',
			name: 'Studio collaborator',
			color: CONTENT_COLOR_SIGNAL
		};
		this.#initial = options.initial;
		// Room state is authoritative on first join. Defaults are seeded only after an empty-room check.
		this.proposal = new StudioProposalDocument({ prompt: '', storyboard: '' });
	}

	get state(): StudioCollaborationState {
		return {
			status: this.#status,
			detail: this.#detail,
			conflicts: this.proposal.conflicts,
			collaboratorCount: this.#collaboratorCount
		};
	}

	async open(): Promise<void> {
		this.#setState('connecting', 'Connecting to the shared proposal room.');
		let response: Response;
		try {
			response = await this.#fetcher(
				`/api/kraken/token?project=${encodeURIComponent(this.#projectId)}`,
				{ credentials: 'same-origin' }
			);
		} catch {
			this.proposal.seedMissing(this.#initial);
			this.proposal.setConnected(false);
			this.#setState(
				'offline',
				'Shared editing is offline. Local proposal edits remain available.'
			);
			return;
		}

		const body = (await response.json().catch(() => ({}))) as Partial<KrakenAccessResponse> & {
			error_class?: string;
			message?: string;
		};
		if (!response.ok) {
			this.proposal.seedMissing(this.#initial);
			this.proposal.setConnected(false);
			if (response.status === 401 || response.status === 403) {
				this.#setState(
					'revoked',
					'Shared editing access was revoked. Local editing remains available.'
				);
			} else if (body.error_class === 'kraken_unconfigured') {
				this.#setState(
					'blocked',
					body.message ?? 'Kraken credentials are required before shared editing can start.'
				);
			} else {
				this.#setState('offline', body.message ?? 'Shared editing is temporarily offline.');
			}
			return;
		}

		if (!body.token || !body.url || !body.roomId) {
			this.proposal.seedMissing(this.#initial);
			this.proposal.setConnected(false);
			this.#setState('blocked', 'Kraken returned an incomplete room configuration.');
			return;
		}
		const parsed = parseMediaStudioRoomId(body.roomId);
		if (parsed.projectId !== this.#projectId) {
			this.proposal.setConnected(false);
			this.#setState('revoked', 'Shared editing room scope does not match this project.');
			return;
		}

		this.#detachRoom();
		const room = this.#roomFactory({ url: body.url, token: body.token, roomId: body.roomId });
		this.#room = room;
		room.setPresence({ ...this.#presence, activeProject: this.#projectId });
		const updatePresence = (users: Map<number, unknown>) => {
			this.#collaboratorCount = Math.max(1, users.size);
			this.#emitState();
		};
		updatePresence(room.getPresences());
		const offPresence = room.onPresenceChange(updatePresence);
		this.#offPresence = typeof offPresence === 'function' ? offPresence : null;
		if (!(await waitForInitialRoomSync(room))) {
			this.proposal.seedMissing(this.#initial);
			this.proposal.setConnected(false);
			this.#detachRoom();
			this.#setState(
				'offline',
				'Shared editing did not finish its initial sync. Local edits remain private and were not sent.'
			);
			return;
		}
		const applyLocal = (update: Uint8Array, origin: unknown) => {
			if (origin !== REMOTE_ORIGIN) Y.applyUpdate(room.doc, update, LOCAL_ORIGIN);
		};
		const applyRemote = (update: Uint8Array, origin: unknown) => {
			if (origin !== LOCAL_ORIGIN) this.proposal.applyRemoteUpdate(update);
		};
		const roomHasCreativeState =
			room.doc.getMap(MEDIA_STUDIO_YJS_KEYS.proposal).size > 0 ||
			room.doc.getMap('media-studio/references').size > 0;
		if (roomHasCreativeState) {
			Y.applyUpdate(this.proposal.doc, Y.encodeStateAsUpdate(room.doc), REMOTE_ORIGIN);
			this.proposal.seedMissing(this.#initial);
			Y.applyUpdate(room.doc, this.proposal.encodeUpdate(), LOCAL_ORIGIN);
		} else {
			this.proposal.seedMissing(this.#initial);
			Y.applyUpdate(room.doc, this.proposal.encodeUpdate(), LOCAL_ORIGIN);
		}
		this.proposal.doc.on('update', applyLocal);
		room.doc.on('update', applyRemote);
		this.#offLocalUpdate = () => this.proposal.doc.off('update', applyLocal);
		this.#offRemoteUpdate = () => room.doc.off('update', applyRemote);
		const offStatus = room.onStatusChange((status) => {
			if (status === 'connected') {
				this.proposal.setConnected(true);
				this.#setState('connected', 'Proposal room connected.');
			} else if (status === 'disconnected') {
				this.proposal.setConnected(false);
				this.#setState('offline', 'Shared editing disconnected. Local edits will wait to sync.');
			} else {
				this.#setState('connecting', 'Reconnecting to the shared proposal room.');
			}
		});
		this.#offRoomStatus = typeof offStatus === 'function' ? offStatus : null;
		this.proposal.setConnected(true);
		this.#setState('connected', 'Proposal room connected.');
	}

	onStateChange(listener: (state: StudioCollaborationState) => void): () => void {
		this.#stateListeners.add(listener);
		listener(this.state);
		return () => this.#stateListeners.delete(listener);
	}

	acknowledgeConflicts(): void {
		this.proposal.acknowledgeConflicts();
		this.#emitState();
	}

	destroy(): void {
		this.#detachRoom();
		this.proposal.destroy();
		this.#stateListeners.clear();
	}

	#detachRoom(): void {
		this.#offRoomStatus?.();
		this.#offLocalUpdate?.();
		this.#offRemoteUpdate?.();
		this.#offPresence?.();
		this.#offRoomStatus = null;
		this.#offLocalUpdate = null;
		this.#offRemoteUpdate = null;
		this.#offPresence = null;
		this.#collaboratorCount = 1;
		this.#room?.destroy();
		this.#room = null;
	}

	#setState(status: StudioCollaborationStatus, detail: string): void {
		this.#status = status;
		this.#detail = detail;
		this.#emitState();
	}

	#emitState(): void {
		const state = this.state;
		for (const listener of this.#stateListeners) listener(state);
	}
}
