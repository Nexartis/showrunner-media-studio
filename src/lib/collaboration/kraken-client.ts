// SPDX-FileCopyrightText: 2026 Nexartis, LLC
// SPDX-License-Identifier: MIT

import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';

export type ConnectionStatus = 'connecting' | 'connected' | 'disconnected';

export interface UserPresence {
	id?: string;
	name?: string;
	color?: string;
	cursor?: unknown;
	[key: string]: unknown;
}

export interface KrakenConfig {
	url: string;
	token: string;
}

export interface KrakenRoom {
	readonly doc: Y.Doc;
	readonly provider: WebsocketProvider;
	readonly roomId: string;
	getText(name: string): Y.Text;
	getMap<T = unknown>(name: string): Y.Map<T>;
	getArray<T = unknown>(name: string): Y.Array<T>;
	setPresence(user: UserPresence): void;
	getPresences(): Map<number, UserPresence>;
	onPresenceChange(callback: (presences: Map<number, UserPresence>) => void): () => void;
	onStatusChange(callback: (status: ConnectionStatus) => void): () => void;
	destroy(): void;
}

export function stripTrailingSlashes(url: string): string {
	return url.replace(/\/+$/, '');
}

export class KrakenClient {
	readonly config: KrakenConfig;

	constructor(config: KrakenConfig) {
		this.config = config;
	}

	createRoom(roomId: string): KrakenRoom {
		const doc = new Y.Doc();
		const baseUrl = `${stripTrailingSlashes(this.config.url)}/doc`;
		const provider = new WebsocketProvider(baseUrl, roomId, doc, {
			params: { token: this.config.token }
		});
		const room: KrakenRoom = {
			doc,
			provider,
			roomId,
			getText(name: string) {
				return doc.getText(name);
			},
			getMap<T = unknown>(name: string) {
				return doc.getMap<T>(name);
			},
			getArray<T = unknown>(name: string) {
				return doc.getArray<T>(name);
			},
			setPresence(user: UserPresence) {
				provider.awareness.setLocalState(user);
			},
			getPresences() {
				const states = new Map<number, UserPresence>();
				provider.awareness.getStates().forEach((state, clientId) => {
					if (state) states.set(clientId, state as UserPresence);
				});
				return states;
			},
			onPresenceChange(callback: (presences: Map<number, UserPresence>) => void) {
				const listener = () => callback(room.getPresences());
				provider.awareness.on('change', listener);
				return () => {
					provider.awareness.off('change', listener);
				};
			},
			onStatusChange(callback: (status: ConnectionStatus) => void) {
				const listener = ({ status }: { status: ConnectionStatus }) => {
					callback(status);
				};
				provider.on('status', listener);
				return () => {
					provider.off('status', listener);
				};
			},
			destroy() {
				provider.destroy();
				doc.destroy();
			}
		};
		return room;
	}

	getUrl(): string {
		return this.config.url;
	}
}
