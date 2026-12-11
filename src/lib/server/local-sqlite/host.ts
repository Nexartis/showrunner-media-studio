// SPDX-License-Identifier: MIT
import type { ControlPlaneStore } from './contracts.ts';

const HOST_KEY = '__musicVideoShowMediaStudioLocalControlPlane';

interface HostState {
	store: ControlPlaneStore;
	leases: number;
}

type HostGlobal = typeof globalThis & {
	[HOST_KEY]?: HostState;
};

/**
 * Acquire the process-local store. Vite may overlap old/new server lifecycles
 * during a config restart, so leases prevent the old server from closing the
 * store underneath the new server.
 */
export function acquireLocalControlPlaneStore(factory: () => ControlPlaneStore): {
	store: ControlPlaneStore;
	release(): void;
} {
	const host = globalThis as HostGlobal;
	const state = host[HOST_KEY] ?? { store: factory(), leases: 0 };
	host[HOST_KEY] = state;
	state.leases += 1;
	let released = false;
	return {
		store: state.store,
		release() {
			if (released) return;
			released = true;
			state.leases -= 1;
			if (state.leases === 0 && host[HOST_KEY] === state) {
				delete host[HOST_KEY];
				state.store.close();
			}
		}
	};
}

export function getLocalControlPlaneStore(): ControlPlaneStore | undefined {
	return (globalThis as HostGlobal)[HOST_KEY]?.store;
}
