import { KrakenClient, type KrakenRoom } from '@nexartis/kraken-sdk/core';
import * as Y from 'yjs';

import { parseMediaStudioRoomId } from './kraken-room';
import { MEDIA_STUDIO_YJS_KEYS } from './revision-snapshot';

export type StudioCollaborationStatus =
	'connecting' | 'connected' | 'offline' | 'revoked' | 'blocked';
export type StudioProposalField = 'prompt' | 'storyboard';

export interface StudioProposalSnapshot {
	prompt: string;
	storyboard: string;
}

export interface StudioCollaborationState {
	status: StudioCollaborationStatus;
	detail: string;
	conflicts: StudioProposalField[];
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
	initial: StudioProposalSnapshot;
	fetcher?: typeof fetch;
	roomFactory?: RoomFactory;
}

const LOCAL_ORIGIN = Symbol('media-studio-local-proposal');
const REMOTE_ORIGIN = Symbol('media-studio-remote-proposal');

export class StudioProposalDocument {
	readonly doc: Y.Doc;
	readonly #pending = new Set<StudioProposalField>();
	readonly #conflicts = new Set<StudioProposalField>();
	readonly #listeners = new Set<(snapshot: StudioProposalSnapshot) => void>();
	#offline = true;

	constructor(initial: StudioProposalSnapshot, doc = new Y.Doc()) {
		this.doc = doc;
		this.#seed('prompt', initial.prompt);
		this.#seed('storyboard', initial.storyboard);
		this.#map().observe((event, transaction) => {
			for (const field of ['prompt', 'storyboard'] as const) {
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
	}

	get snapshot(): StudioProposalSnapshot {
		return {
			prompt: this.#map().get('prompt') ?? '',
			storyboard: this.#map().get('storyboard') ?? ''
		};
	}

	get conflicts(): StudioProposalField[] {
		return [...this.#conflicts];
	}

	setConnected(connected: boolean): void {
		this.#offline = !connected;
		if (connected && this.#conflicts.size === 0) this.#pending.clear();
	}

	set(field: StudioProposalField, value: string): void {
		if (field !== 'prompt' && field !== 'storyboard') {
			throw new Error('collaboration_field_forbidden');
		}
		if (this.#map().get(field) === value) return;
		this.doc.transact(() => this.#map().set(field, value), LOCAL_ORIGIN);
		if (this.#offline) this.#pending.add(field);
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

	#seed(field: StudioProposalField, value: string): void {
		if (!this.#map().has(field) && value) this.#map().set(field, value);
	}

	#map(): Y.Map<string> {
		return this.doc.getMap<string>(MEDIA_STUDIO_YJS_KEYS.proposal);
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
	readonly #stateListeners = new Set<(state: StudioCollaborationState) => void>();
	#room: KrakenRoom | null = null;
	#status: StudioCollaborationStatus = 'connecting';
	#detail = 'Connecting to the shared proposal room.';
	#offRoomStatus: (() => void) | null = null;
	#offLocalUpdate: (() => void) | null = null;
	#offRemoteUpdate: (() => void) | null = null;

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
		this.proposal = new StudioProposalDocument(options.initial);
	}

	get state(): StudioCollaborationState {
		return { status: this.#status, detail: this.#detail, conflicts: this.proposal.conflicts };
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
		const applyLocal = (update: Uint8Array, origin: unknown) => {
			if (origin !== REMOTE_ORIGIN) Y.applyUpdate(room.doc, update, LOCAL_ORIGIN);
		};
		const applyRemote = (update: Uint8Array, origin: unknown) => {
			if (origin !== LOCAL_ORIGIN) this.proposal.applyRemoteUpdate(update);
		};
		this.proposal.doc.on('update', applyLocal);
		room.doc.on('update', applyRemote);
		this.#offLocalUpdate = () => this.proposal.doc.off('update', applyLocal);
		this.#offRemoteUpdate = () => room.doc.off('update', applyRemote);
		Y.applyUpdate(room.doc, this.proposal.encodeUpdate(), LOCAL_ORIGIN);
		Y.applyUpdate(this.proposal.doc, Y.encodeStateAsUpdate(room.doc), REMOTE_ORIGIN);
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
		this.#offRoomStatus = null;
		this.#offLocalUpdate = null;
		this.#offRemoteUpdate = null;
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
