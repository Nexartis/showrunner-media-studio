// SPDX-License-Identifier: MIT
import type { ControlPlaneStore, ControlPlaneStoreFactory } from './contracts';

export class ControlPlaneAdapterUnavailableError extends Error {
	constructor(runtime: string) {
		super(`Control-plane persistence adapter is not configured for runtime: ${runtime}`);
		this.name = 'ControlPlaneAdapterUnavailableError';
	}
}

/**
 * Runtime-neutral adapter seam. Worker/browser code may import this module:
 * it never imports the native SQLite implementation. The Node sidecar injects
 * the factory exported by `./node` at its composition root.
 */
export function createControlPlaneStore(input: {
	runtime: 'local-node' | 'cloudflare';
	adapter?: ControlPlaneStoreFactory;
}): ControlPlaneStore {
	if (!input.adapter) throw new ControlPlaneAdapterUnavailableError(input.runtime);
	return input.adapter();
}
