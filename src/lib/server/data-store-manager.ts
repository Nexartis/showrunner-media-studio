// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Resilient Server-Side Data Store Manager for Showrunner Media Studio.
// Supervises custom working storage (Synology NAS / external drive / local SSD):
//   - Single-flight verification & single-flight macOS SMB auto-reconnect
//   - macOS sleep/wake detection (wall-clock jump resets backoff & re-verifies)
//   - Adaptive exponential backoff (2s -> 4s -> 8s -> 15s -> 30s -> 60s)
//   - TCC / User-Cancel circuit breaker (-128 / -1743 / -1719) to avoid dialog spam
//     while passively detecting Finder mounts or Allow clicks via kernel mount table
//   - Event bus driving server control-plane bootstrap AND live SSE notifications

import { invalidateExternalDriveCache } from './show-compiler/external-drive';
import { logger } from './logger';
import {
	invalidateMountTableCache,
	readMountTableAsync,
	readStorageLocations,
	reconnectNasStorageLocation,
	type MountEntry,
	type StorageKind,
	type StorageLocation
} from './storage-locations';
import {
	checkMountedLocation,
	getWorkingStorageDiagnostics,
	invalidateWorkingStorageCache,
	TRANSIENT_STORAGE_ERROR_CODES,
	workingStorageAvailable
} from './working-storage';
import { parseWorkingStorage, type WorkingStorage } from './working-storage-plan';

export type DataStoreState =
	| 'online'
	| 'warming_up'
	| 'reconnecting'
	| 'offline'
	| 'permission_required';

export interface DataStoreSnapshot {
	state: DataStoreState;
	online: boolean;
	recoverable: boolean;
	locationId: string | null;
	label: string | null;
	kind: StorageKind | null;
	volumePath: string | null;
	mounted: boolean;
	lastVerifiedAt: string | null;
	lastErrorCode: string | null;
	lastErrorMessage: string | null;
	consecutiveFailures: number;
	reconnectAttempts: number;
	nextRetryAt: string | null;
	retryAfterMs: number | null;
	permissionBlockedUntil: string | null;
	updatedAt: string;
}

export type DataStoreListener = (
	snapshot: DataStoreSnapshot,
	previous: DataStoreSnapshot
) => void;

export interface DataStoreDeps {
	now?: () => number;
	platform?: () => NodeJS.Platform;
	getActivePlan?: () => WorkingStorage | null;
	readLocations?: () => StorageLocation[];
	readMountTable?: (opts?: { bypassCache?: boolean }) => Promise<Map<string, MountEntry>>;
	verifyWorkingStorage?: (mounts?: Map<string, MountEntry>) => Promise<boolean>;
	getDiagnostics?: () => {
		timedOut: boolean;
		lastErrorCode: string | null;
		lastVerifiedAt: string | null;
		consecutiveFailures: number;
	};
	reconnectNas?: (id: string) => Promise<{
		ok: boolean;
		message: string;
		permissionRequired?: boolean;
	}>;
	invalidateCaches?: () => void;
	backoffMs?: readonly number[];
	permissionCooldownMs?: number;
	heartbeatMs?: number;
	wakeThresholdMs?: number;
}

const DEFAULT_BACKOFF_MS = [2_000, 4_000, 8_000, 15_000, 30_000, 60_000] as const;
const DEFAULT_PERMISSION_COOLDOWN_MS = 10 * 60_000;
const DEFAULT_HEARTBEAT_MS = 10_000;
const DEFAULT_WAKE_THRESHOLD_MS = 25_000;

function defaultActivePlan(): WorkingStorage | null {
	const raw = process.env.MEDIA_STUDIO_WORKING_STORAGE;
	if (!raw) return null;
	try {
		return parseWorkingStorage(raw);
	} catch {
		return null;
	}
}

export class DataStoreManager {
	private readonly now: () => number;
	private readonly platform: () => NodeJS.Platform;
	private readonly getActivePlan: () => WorkingStorage | null;
	private readonly readLocations: () => StorageLocation[];
	private readonly readMountTable: (opts?: {
		bypassCache?: boolean;
	}) => Promise<Map<string, MountEntry>>;
	private readonly verifyWorkingStorage: (mounts?: Map<string, MountEntry>) => Promise<boolean>;
	private readonly getDiagnostics: () => {
		timedOut: boolean;
		lastErrorCode: string | null;
		lastVerifiedAt: string | null;
		consecutiveFailures: number;
	};
	private readonly reconnectNas: (id: string) => Promise<{
		ok: boolean;
		message: string;
		permissionRequired?: boolean;
	}>;
	private readonly invalidateCaches: () => void;
	private readonly backoffMs: readonly number[];
	private readonly permissionCooldownMs: number;
	private readonly heartbeatMs: number;
	private readonly wakeThresholdMs: number;

	private snapshot: DataStoreSnapshot;
	private listeners = new Set<DataStoreListener>();
	private verifyInFlight: Promise<DataStoreSnapshot> | null = null;
	private reconnectInFlight: Promise<{ ok: boolean; message: string; snapshot: DataStoreSnapshot }> | null =
		null;
	private retryTimer: ReturnType<typeof setTimeout> | null = null;
	private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
	private wakeTimer: ReturnType<typeof setTimeout> | null = null;
	private lastHeartbeatMs = 0;
	private permissionBlockedUntilMs = 0;
	private started = false;
	private backoffIndex = 0;

	constructor(deps: DataStoreDeps = {}) {
		this.now = deps.now ?? (() => Date.now());
		this.platform = deps.platform ?? (() => process.platform);
		this.getActivePlan = deps.getActivePlan ?? defaultActivePlan;
		this.readLocations = deps.readLocations ?? readStorageLocations;
		this.readMountTable = deps.readMountTable ?? readMountTableAsync;
		this.verifyWorkingStorage = deps.verifyWorkingStorage ?? workingStorageAvailable;
		this.getDiagnostics = deps.getDiagnostics ?? getWorkingStorageDiagnostics;
		this.reconnectNas = deps.reconnectNas ?? reconnectNasStorageLocation;
		this.invalidateCaches =
			deps.invalidateCaches ??
			(() => {
				invalidateMountTableCache();
				invalidateWorkingStorageCache();
				invalidateExternalDriveCache();
			});
		this.backoffMs = deps.backoffMs ?? DEFAULT_BACKOFF_MS;
		this.permissionCooldownMs = deps.permissionCooldownMs ?? DEFAULT_PERMISSION_COOLDOWN_MS;
		this.heartbeatMs = deps.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
		this.wakeThresholdMs = deps.wakeThresholdMs ?? DEFAULT_WAKE_THRESHOLD_MS;

		const plan = this.getActivePlan();
		const loc = plan ? this.findPlanLocation(plan) : null;
		this.snapshot = {
			state: plan ? 'warming_up' : 'online',
			online: !plan,
			recoverable: Boolean(plan),
			locationId: plan?.locationId ?? null,
			label: loc?.label ?? null,
			kind: loc?.kind ?? null,
			volumePath: plan?.volume ?? null,
			mounted: !plan,
			lastVerifiedAt: null,
			lastErrorCode: null,
			lastErrorMessage: null,
			consecutiveFailures: 0,
			reconnectAttempts: 0,
			nextRetryAt: null,
			retryAfterMs: null,
			permissionBlockedUntil: null,
			updatedAt: new Date(this.now()).toISOString()
		};
	}

	private findPlanLocation(plan: WorkingStorage): StorageLocation | null {
		return (
			this.readLocations().find(
				(l) => l.id === plan.locationId && l.enabled && l.path === plan.volume
			) ?? null
		);
	}

	getSnapshot(): DataStoreSnapshot {
		return { ...this.snapshot };
	}

	subscribe(listener: DataStoreListener): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	private updateSnapshot(patch: Partial<DataStoreSnapshot>): DataStoreSnapshot {
		const prev = this.snapshot;
		const next: DataStoreSnapshot = {
			...prev,
			...patch,
			updatedAt: new Date(this.now()).toISOString()
		};
		this.snapshot = next;
		const meaningfulChange =
			prev.state !== next.state ||
			prev.online !== next.online ||
			prev.mounted !== next.mounted ||
			prev.lastErrorCode !== next.lastErrorCode ||
			prev.reconnectAttempts !== next.reconnectAttempts;
		if (meaningfulChange) {
			for (const listener of this.listeners) {
				try {
					listener({ ...next }, { ...prev });
				} catch {
					// Never allow listener errors to disrupt storage supervision
				}
			}
		}
		return { ...next };
	}

	private clearRetryTimer(): void {
		if (this.retryTimer) {
			clearTimeout(this.retryTimer);
			this.retryTimer = null;
		}
	}

	private nextBackoffDelayMs(): number {
		const idx = Math.min(this.backoffIndex, this.backoffMs.length - 1);
		const delay = this.backoffMs[idx] ?? 60_000;
		this.backoffIndex = Math.min(this.backoffIndex + 1, this.backoffMs.length - 1);
		return delay;
	}

	private scheduleBackgroundRetry(allowAutoMount: boolean): void {
		if (!this.started) return;
		if (this.retryTimer) return;
		const delay = this.nextBackoffDelayMs();
		const nextAt = new Date(this.now() + delay).toISOString();
		this.updateSnapshot({ nextRetryAt: nextAt, retryAfterMs: delay });
		this.retryTimer = setTimeout(() => {
			this.retryTimer = null;
			void this.ensureOnline({ allowAutoMount });
		}, delay);
		this.retryTimer.unref?.();
	}

	start(): void {
		if (this.started) return;
		this.started = true;
		this.lastHeartbeatMs = this.now();
		this.heartbeatTimer = setInterval(() => {
			const nowMs = this.now();
			const elapsed = nowMs - this.lastHeartbeatMs;
			this.lastHeartbeatMs = nowMs;
			// Sleep/wake detector: a large wall-clock jump signals macOS woke from sleep.
			if (elapsed > this.wakeThresholdMs) {
				logger.info('data_store_wake_detected', { elapsedMs: elapsed });
				this.invalidateCaches();
				this.backoffIndex = 0;
				this.clearRetryTimer();
				if (this.wakeTimer) clearTimeout(this.wakeTimer);
				this.wakeTimer = setTimeout(() => {
					this.wakeTimer = null;
					void this.ensureOnline({ allowAutoMount: true });
				}, 2_000);
				this.wakeTimer.unref?.();
				return;
			}
			// Passively check if an offline/permission_required mount came back via Finder or Allow click.
			if (!this.snapshot.online && !this.retryTimer && !this.verifyInFlight && !this.reconnectInFlight) {
				void this.verifyNow({ bypassMountCache: true });
			}
		}, this.heartbeatMs);
		this.heartbeatTimer.unref?.();
	}

	stop(): void {
		this.started = false;
		this.clearRetryTimer();
		if (this.heartbeatTimer) {
			clearInterval(this.heartbeatTimer);
			this.heartbeatTimer = null;
		}
		if (this.wakeTimer) {
			clearTimeout(this.wakeTimer);
			this.wakeTimer = null;
		}
	}

	/**
	 * Synchronously transition an online snapshot to a recovering state when an
	 * active request hits the 503 gate so the very first 503 never reports a
	 * contradictory `storageState: "online"` and SSE emits `recovered` on restore.
	 */
	markDegraded(): DataStoreSnapshot {
		const plan = this.getActivePlan();
		if (!plan || !this.snapshot.online) return this.getSnapshot();
		const loc = this.findPlanLocation(plan);
		const isNasAuto = this.platform() === 'darwin' && loc?.kind === 'nas' && Boolean(loc.smbUrl);
		const permissionBlocked = this.now() < this.permissionBlockedUntilMs;
		const nextState: DataStoreState = permissionBlocked
			? 'permission_required'
			: isNasAuto
				? 'reconnecting'
				: 'warming_up';
		const retryAfterMs = permissionBlocked ? null : (this.backoffMs[0] ?? 2_000);
		return this.updateSnapshot({
			state: nextState,
			online: false,
			recoverable: !permissionBlocked,
			locationId: plan.locationId,
			label: loc?.label ?? plan.volume,
			kind: loc?.kind ?? null,
			volumePath: plan.volume,
			retryAfterMs,
			lastErrorMessage:
				nextState === 'reconnecting'
					? `Reconnecting to ${loc?.label ?? 'NAS working storage'}…`
					: nextState === 'permission_required'
						? `macOS permission is needed to access ${loc?.label ?? 'working storage'}.`
						: `${loc?.label ?? 'Working storage'} is waking up — retrying automatically.`
		});
	}

	/**
	 * Non-blocking nudge invoked when an incoming API request encounters a 503 gate.
	 * Respects single-flight locks and TCC permission circuit breaker.
	 */
	requestRecovery(): void {
		const plan = this.getActivePlan();
		if (!plan) return;
		if (this.snapshot.online) {
			this.markDegraded();
		}
		if (!this.started) return;
		if (this.verifyInFlight || this.reconnectInFlight) return;
		if (this.snapshot.state === 'permission_required' && this.now() < this.permissionBlockedUntilMs) {
			// Still allow passive mount/verify probe (never triggers osascript!) in case user clicked Allow.
			void this.verifyNow({ bypassMountCache: true });
			return;
		}
		if (!this.retryTimer) {
			void this.ensureOnline({ allowAutoMount: true });
		}
	}

	async verifyNow(options?: { bypassMountCache?: boolean }): Promise<DataStoreSnapshot> {
		if (this.verifyInFlight) return this.verifyInFlight;
		const run = (async () => {
			const plan = this.getActivePlan();
			if (!plan) {
				this.clearRetryTimer();
				this.backoffIndex = 0;
				return this.updateSnapshot({
					state: 'online',
					online: true,
					recoverable: false,
					locationId: null,
					label: null,
					kind: null,
					volumePath: null,
					mounted: true,
					lastErrorCode: null,
					lastErrorMessage: null,
					consecutiveFailures: 0,
					nextRetryAt: null,
					retryAfterMs: null,
					permissionBlockedUntil: null
				});
			}

			const loc = this.findPlanLocation(plan);
			const mounts = await this.readMountTable({ bypassCache: options?.bypassMountCache === true });
			const mounted = Boolean(loc && checkMountedLocation(loc, mounts));
			const ok = await this.verifyWorkingStorage(mounts);
			const diag = this.getDiagnostics();

			if (ok) {
				this.clearRetryTimer();
				this.backoffIndex = 0;
				this.permissionBlockedUntilMs = 0;
				return this.updateSnapshot({
					state: 'online',
					online: true,
					recoverable: true,
					locationId: plan.locationId,
					label: loc?.label ?? plan.volume,
					kind: loc?.kind ?? null,
					volumePath: plan.volume,
					mounted: true,
					lastVerifiedAt: diag.lastVerifiedAt ?? new Date(this.now()).toISOString(),
					lastErrorCode: null,
					lastErrorMessage: null,
					consecutiveFailures: 0,
					reconnectAttempts: 0,
					nextRetryAt: null,
					retryAfterMs: null,
					permissionBlockedUntil: null
				});
			}

			const errCode = diag.lastErrorCode;
			const isPermission = errCode === 'EACCES' || errCode === 'EPERM';
			const isTransient =
				diag.timedOut ||
				Boolean(errCode && TRANSIENT_STORAGE_ERROR_CODES.has(errCode));
			const canAutoMountNas =
				!mounted &&
				this.platform() === 'darwin' &&
				loc?.kind === 'nas' &&
				Boolean(loc.smbUrl);

			let nextState: DataStoreState;
			if (mounted && isPermission) {
				nextState = 'permission_required';
			} else if (this.now() < this.permissionBlockedUntilMs && !mounted) {
				nextState = 'permission_required';
			} else if (mounted && isTransient) {
				nextState = 'warming_up';
			} else if (canAutoMountNas) {
				nextState = 'reconnecting';
			} else {
				nextState = 'offline';
			}

			return this.updateSnapshot({
				state: nextState,
				online: false,
				recoverable:
					nextState === 'warming_up' || nextState === 'reconnecting' || canAutoMountNas,
				locationId: plan.locationId,
				label: loc?.label ?? plan.volume,
				kind: loc?.kind ?? null,
				volumePath: plan.volume,
				mounted,
				lastVerifiedAt: diag.lastVerifiedAt,
				lastErrorCode: errCode,
				lastErrorMessage:
					nextState === 'warming_up'
						? `${loc?.label ?? 'Working storage'} is waking up — retrying automatically.`
						: nextState === 'reconnecting'
							? `Reconnecting to ${loc?.label ?? 'NAS working storage'}…`
							: nextState === 'permission_required'
								? `macOS permission is needed to access ${loc?.label ?? 'working storage'}.`
								: `${loc?.label ?? 'Working storage'} is offline.`,
				consecutiveFailures: this.snapshot.consecutiveFailures + 1,
				permissionBlockedUntil:
					this.permissionBlockedUntilMs > this.now()
						? new Date(this.permissionBlockedUntilMs).toISOString()
						: null
			});
		})().finally(() => {
			if (this.verifyInFlight === run) this.verifyInFlight = null;
		});
		this.verifyInFlight = run;
		return run;
	}

	/**
	 * Ensures working storage is online; if an enabled NAS share with an `smbUrl`
	 * is unmounted and not permission-blocked, runs a single-flight auto-reconnect
	 * and schedules adaptive backoff retries if still degraded.
	 */
	async ensureOnline(options?: { allowAutoMount?: boolean }): Promise<DataStoreSnapshot> {
		const allowAutoMount = options?.allowAutoMount !== false;
		const snap = await this.verifyNow({ bypassMountCache: true });
		if (snap.online) return snap;

		const plan = this.getActivePlan();
		const loc = plan ? this.findPlanLocation(plan) : null;
		const canMount =
			allowAutoMount &&
			!snap.mounted &&
			this.platform() === 'darwin' &&
			loc?.kind === 'nas' &&
			Boolean(loc.smbUrl) &&
			this.now() >= this.permissionBlockedUntilMs;

		if (canMount && loc) {
			const res = await this.reconnectNow(loc.id, { userInitiated: false });
			if (res.snapshot.online) return res.snapshot;
			if (res.snapshot.state !== 'permission_required') {
				this.scheduleBackgroundRetry(true);
			}
			return res.snapshot;
		}

		if (snap.state === 'warming_up' || snap.state === 'reconnecting') {
			this.scheduleBackgroundRetry(allowAutoMount);
		} else if (snap.state === 'offline' && loc?.kind === 'nas' && Boolean(loc.smbUrl)) {
			this.scheduleBackgroundRetry(allowAutoMount);
		}
		return this.getSnapshot();
	}

	/**
	 * Single-flight SMB reconnect for the active working storage (or a specific
	 * configured NAS location ID). Explicit operator clicks (`userInitiated: true`)
	 * reset the TCC cooldown and backoff immediately.
	 */
	async reconnectNow(
		targetLocationId?: string,
		options?: { userInitiated?: boolean }
	): Promise<{ ok: boolean; message: string; snapshot: DataStoreSnapshot }> {
		if (this.reconnectInFlight) return this.reconnectInFlight;
		const run = (async () => {
			const plan = this.getActivePlan();
			const locId = targetLocationId?.trim() || plan?.locationId || '';
			if (!locId) {
				const snap = await this.verifyNow({ bypassMountCache: true });
				return { ok: snap.online, message: 'No working storage location configured.', snapshot: snap };
			}
			if (options?.userInitiated) {
				this.permissionBlockedUntilMs = 0;
				this.backoffIndex = 0;
				this.clearRetryTimer();
			} else if (this.now() < this.permissionBlockedUntilMs) {
				const snap = await this.verifyNow({ bypassMountCache: true });
				return {
					ok: snap.online,
					message: 'Waiting for macOS permission before attempting another SMB mount.',
					snapshot: snap
				};
			}

			const isWorkingTarget = Boolean(plan && plan.locationId === locId);
			if (isWorkingTarget) {
				this.updateSnapshot({
					state: 'reconnecting',
					reconnectAttempts: this.snapshot.reconnectAttempts + 1,
					lastErrorMessage: `Reconnecting to ${this.snapshot.label ?? 'NAS storage'}…`
				});
			}

			logger.info('data_store_reconnect_attempt', {
				locationId: locId,
				userInitiated: Boolean(options?.userInitiated),
				attempt: this.snapshot.reconnectAttempts
			});

			const res = await this.reconnectNas(locId);
			this.invalidateCaches();

			if (res.permissionRequired) {
				this.permissionBlockedUntilMs = this.now() + this.permissionCooldownMs;
				const snap = isWorkingTarget
					? this.updateSnapshot({
							state: 'permission_required',
							online: false,
							recoverable: false,
							lastErrorCode: 'EACCES',
							lastErrorMessage:
								'macOS blocked automatic mount or dialog was canceled. Mount in Finder or click Allow.',
							permissionBlockedUntil: new Date(this.permissionBlockedUntilMs).toISOString(),
							nextRetryAt: null,
							retryAfterMs: null
						})
					: await this.verifyNow({ bypassMountCache: true });
				return { ok: false, message: res.message, snapshot: snap };
			}

			const snap = await this.verifyNow({ bypassMountCache: true });
			if (snap.online) {
				logger.info('data_store_reconnected', { locationId: locId, label: snap.label });
			}
			return {
				ok: isWorkingTarget ? snap.online : res.ok,
				message: snap.online ? `Connected to ${snap.label ?? 'working storage'}.` : res.message,
				snapshot: snap
			};
		})().finally(() => {
			if (this.reconnectInFlight === run) this.reconnectInFlight = null;
		});
		this.reconnectInFlight = run;
		return run;
	}
}

let singleton: DataStoreManager | null = null;

export function createDataStoreManager(deps?: DataStoreDeps): DataStoreManager {
	return new DataStoreManager(deps);
}

export function getDataStoreManager(): DataStoreManager {
	if (!singleton) singleton = new DataStoreManager();
	return singleton;
}
