// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Single-flight async coordinator & session-expiry registry generalized from
// musicvideoshow-media-studio (f2f2f46 / 0bfbbb7) so single-use Sentinel refresh
// tokens are never invalidated by concurrent polling, downloads, or multi-source fetches.

export class SingleFlightCoordinator<T> {
	private readonly inFlight = new Map<string, Promise<T>>();

	/**
	 * Runs `task` at most once concurrently per `key`. Concurrent callers with the
	 * same `key` share the exact in-flight promise until it settles.
	 */
	run(key: string, task: () => Promise<T>): Promise<T> {
		const existing = this.inFlight.get(key);
		if (existing) return existing;

		const promise = Promise.resolve().then(task);
		this.inFlight.set(key, promise);

		const cleanup = () => {
			if (this.inFlight.get(key) === promise) {
				this.inFlight.delete(key);
			}
		};
		promise.then(cleanup, cleanup);
		return promise;
	}

	isInFlight(key: string): boolean {
		return this.inFlight.has(key);
	}

	activeCount(): number {
		return this.inFlight.size;
	}
}

export interface SessionExpiryState {
	accountKey: string;
	expired: boolean;
	reason?: string;
	expiredAt?: string;
}

/**
 * Tracks expired auth sessions across dock UI, modals, background polling, and
 * paused downloads so every surface reflects Reconnect state consistently.
 */
export class SessionExpiryRegistry {
	private readonly expired = new Map<string, { reason: string; expiredAt: string }>();

	markExpired(accountKey: string, reason = 'session_expired', now = new Date()): void {
		const key = accountKey.trim().toLowerCase();
		if (!key) return;
		this.expired.set(key, { reason, expiredAt: now.toISOString() });
	}

	clearExpired(accountKey: string): void {
		const key = accountKey.trim().toLowerCase();
		if (!key) return;
		this.expired.delete(key);
	}

	getState(accountKey: string): SessionExpiryState {
		const key = accountKey.trim().toLowerCase();
		const entry = this.expired.get(key);
		if (!entry) {
			return { accountKey: key, expired: false };
		}
		return {
			accountKey: key,
			expired: true,
			reason: entry.reason,
			expiredAt: entry.expiredAt
		};
	}

	listExpired(): SessionExpiryState[] {
		return [...this.expired.entries()].map(([accountKey, entry]) => ({
			accountKey,
			expired: true,
			reason: entry.reason,
			expiredAt: entry.expiredAt
		}));
	}
}
