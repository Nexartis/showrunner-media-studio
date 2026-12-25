// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Startup readiness probe & safe non-interactive self-repair endpoint.
// Intentionally exempted from the working-storage-offline 503 gate in
// `src/hooks.server.ts` so the desktop setup guide can inspect and recover
// storage, Showrunner auth, and legacy catalog DIDs even before SQLite opens.

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import * as env from '$app/env/private';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

const execFileAsync = promisify(execFile);
import { getAgentBackendPublicView } from '$lib/server/agent-os/agent-backend';
import {
	getLastCatalogRepair,
	inspectCatalogHealth,
	repairCanonicalDids,
	resolveShowCompilerOutDir,
	type CatalogRepairResult
} from '$lib/server/catalog-self-repair';
import {
	ensureFreshDesktopSession,
	hydrateLegacyDesktopSessionDid,
	jwtSecondsRemaining,
	readStoredDesktopSession,
	refreshDesktopShowrunnerTokens,
	toPublicDesktopSession
} from '$lib/server/local-showrunner-session';
import { invalidateExternalDriveCache } from '$lib/server/show-compiler/external-drive';
import {
	listStorageLocationStatusesAsync,
	openMacPrivacyFilesSettings,
	readMountTableAsync
} from '$lib/server/storage-locations';
import { getDataStoreManager } from '$lib/server/data-store-manager';
import {
	getWorkingStorageDiagnostics,
	getWorkingStorageLastErrorCode,
	isWorkingStorageCheckTimedOut,
	TRANSIENT_STORAGE_ERROR_CODES,
	workingStorageAvailable,
	workingStorageStatus
} from '$lib/server/working-storage';
import { localApiError, requireLocalOperator } from '../_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;
const RECENT_REPAIR_WINDOW_MS = 15 * 60_000;

type ReadinessStatus = 'ok' | 'warn' | 'action_required';

type ReadinessActionKind =
	| 'reconnect_storage'
	| 'open_privacy_settings'
	| 'open_storage'
	| 'connect_showrunner'
	| 'refresh_showrunner'
	| 'repair_catalog'
	| 'open_codrive'
	| 'open_automation'
	| 'restart_app';

interface ReadinessAction {
	kind: ReadinessActionKind;
	label: string;
	storageId?: string;
}

interface ReadinessCheck {
	id:
		| 'media_engine'
		| 'working_storage'
		| 'showrunner_connection'
		| 'catalog_health'
		| 'codrive_and_automation';
	title: string;
	required: boolean;
	status: ReadinessStatus;
	summary: string;
	detail?: string;
	action?: ReadinessAction;
	secondaryAction?: ReadinessAction;
	autoRepairable?: boolean;
}

interface StorageSetupChecklistStep {
	id: string;
	label: string;
	ok: boolean;
	hint?: string;
}

interface ReadinessStorageSnapshot {
	mode: 'custom_working_storage' | 'built_in_mac';
	label: string;
	kind: 'local' | 'external' | 'nas';
	online: boolean;
	status: 'online' | 'warming_up' | 'reconnecting' | 'permission_required' | 'offline' | 'restart_pending';
	retryAfterMs?: number | null;
	totalBytes: number | null;
	freeBytes: number | null;
	usedBytes: number | null;
	usedPercent: number | null;
	mountedLocationsCount: number;
	configuredLocationsCount: number;
	restartRequired: boolean;
	lastVerifiedAt: string | null;
	setupChecklist: StorageSetupChecklistStep[];
}

interface ReadinessConfigSnapshot {
	mediaEngineLabel: string;
	mediaEngineOk: boolean;
	showrunnerName: string | null;
	showrunnerAccount: string | null;
	showrunnerConnected: boolean;
	codriveProvider: string | null;
	codriveReady: boolean;
	autopilotEnabled: boolean | null;
	catalogHealthy: boolean;
	catalogTotal: number;
}

interface ReadinessReport {
	ok: true;
	desktopRuntime: boolean;
	ready: boolean;
	needsAttentionCount: number;
	autoRepairableCount: number;
	checkedAt: string;
	checks: ReadinessCheck[];
	storageSnapshot: ReadinessStorageSnapshot;
	configSnapshot: ReadinessConfigSnapshot;
}

let cachedFfmpeg: {
	available: boolean;
	hardwareAcceleration: 'videotoolbox' | 'nvenc' | 'vaapi' | 'software' | 'unknown';
	drawtext: boolean;
} | null = null;

async function probeMediaEngine(): Promise<{
	available: boolean;
	hardwareAcceleration: 'videotoolbox' | 'nvenc' | 'vaapi' | 'software' | 'unknown';
	drawtext: boolean;
}> {
	if (cachedFfmpeg?.available) return cachedFfmpeg;
	if (typeof process === 'undefined' || typeof process.platform !== 'string') {
		return { available: false, hardwareAcceleration: 'unknown', drawtext: false };
	}
	const binary = process.env.MEDIA_STUDIO_FFMPEG_PATH?.trim() || 'ffmpeg';
	try {
		const [encodersRes, filtersRes] = await Promise.all([
			execFileAsync(binary, ['-hide_banner', '-encoders'], {
				encoding: 'utf8',
				timeout: 2500,
				maxBuffer: 2 * 1024 * 1024
			}),
			execFileAsync(binary, ['-hide_banner', '-filters'], {
				encoding: 'utf8',
				timeout: 2500,
				maxBuffer: 2 * 1024 * 1024
			}).catch(() => ({ stdout: '' }))
		]);
		const encoders = encodersRes.stdout ?? '';
		const filters = filtersRes.stdout ?? '';
		const drawtext = /\bdrawtext\b/u.test(filters);
		let hardwareAcceleration: 'videotoolbox' | 'nvenc' | 'vaapi' | 'software' | 'unknown' =
			'unknown';
		if (process.platform === 'darwin') {
			hardwareAcceleration = /\bh264_videotoolbox\b/u.test(encoders) ? 'videotoolbox' : 'software';
		} else if (process.platform === 'linux') {
			const vaapiDevice = process.env.MEDIA_STUDIO_VAAPI_DEVICE?.trim() || '/dev/dri/renderD128';
			if (/\bh264_nvenc\b/u.test(encoders) && existsSync('/dev/nvidiactl')) {
				hardwareAcceleration = 'nvenc';
			} else if (/\bh264_vaapi\b/u.test(encoders) && existsSync(vaapiDevice)) {
				hardwareAcceleration = 'vaapi';
			} else {
				hardwareAcceleration = 'software';
			}
		} else {
			hardwareAcceleration = 'software';
		}
		cachedFfmpeg = { available: true, hardwareAcceleration, drawtext };
		return cachedFfmpeg;
	} catch {
		// Never permanently cache a transient failure (e.g. macOS Gatekeeper cold scan)
		return { available: false, hardwareAcceleration: 'unknown', drawtext: false };
	}
}

function runtimeMap(platformEnv?: Record<string, unknown>): Record<string, unknown> {
	const nodeEnv = typeof process !== 'undefined' ? process.env : {};
	return { ...env, ...nodeEnv, ...(platformEnv ?? {}) };
}

async function buildReadinessReport(platformEnv?: Record<string, unknown>): Promise<ReadinessReport> {
	const runtime = runtimeMap(platformEnv);
	const desktopRuntime = runtime.MEDIA_STUDIO_DESKTOP_RUNTIME === '1';
	const checks: ReadinessCheck[] = [];

	// 1. Media engine (FFmpeg + drawtext + hardware encoder — async non-blocking)
	const ffmpeg = await probeMediaEngine();
	const accelLabel =
		ffmpeg.hardwareAcceleration === 'videotoolbox'
			? 'Apple VideoToolbox'
			: ffmpeg.hardwareAcceleration;
	if (!ffmpeg.available) {
		checks.push({
			id: 'media_engine',
			title: 'Media engine',
			required: true,
			status: 'action_required',
			summary: 'FFmpeg was not found on this machine.',
			detail: 'Reinstall Showrunner Media Studio or set MEDIA_STUDIO_FFMPEG_PATH to a valid binary.'
		});
	} else if (!ffmpeg.drawtext) {
		checks.push({
			id: 'media_engine',
			title: 'Media engine',
			required: false,
			status: 'warn',
			summary: `FFmpeg ready (${accelLabel}), without drawtext overlay support.`,
			detail: 'Install ffmpeg-full or launch the bundled desktop app for lower-third overlays.'
		});
	} else {
		checks.push({
			id: 'media_engine',
			title: 'Media engine',
			required: true,
			status: 'ok',
			summary: `FFmpeg ready (${accelLabel}, drawtext enabled).`
		});
	}

	// 2. Working storage
	let storageOnline = true;
	const wsDiag = getWorkingStorageDiagnostics();
	let storageSnapshot: ReadinessStorageSnapshot = {
		mode: 'built_in_mac',
		label: 'Local workspace storage',
		kind: 'local',
		online: true,
		status: 'online',
		totalBytes: null,
		freeBytes: null,
		usedBytes: null,
		usedPercent: null,
		mountedLocationsCount: 0,
		configuredLocationsCount: 0,
		restartRequired: false,
		lastVerifiedAt: wsDiag.lastVerifiedAt,
		setupChecklist: [
			{ id: 'volume', label: 'Storage volume mounted', ok: true },
			{ id: 'permissions', label: 'File access verified', ok: true },
			{ id: 'marker', label: 'Workspace ready', ok: true }
		]
	};
	if (desktopRuntime) {
		let ws: Awaited<ReturnType<typeof workingStorageStatus>> | null = null;
		let wsError: string | null = null;
		let locations: Awaited<ReturnType<typeof listStorageLocationStatusesAsync>> = [];
		try {
			const mounts = await readMountTableAsync();
			const [locList, status] = await Promise.all([
				listStorageLocationStatusesAsync(mounts),
				workingStorageStatus(mounts)
			]);
			locations = locList;
			ws = status;
		} catch (error) {
			wsError = error instanceof Error ? error.message : 'Working storage config is unreadable.';
			storageOnline = false;
		}

		const configuredLocationsCount = locations.filter((l) => l.enabled).length;
		const mountedLocationsCount = locations.filter((l) => l.enabled && l.online).length;
		const diagAfter = getWorkingStorageDiagnostics();

		if (wsError) {
			storageSnapshot = {
				mode: 'custom_working_storage',
				label: 'Working storage',
				kind: 'local',
				online: false,
				status: 'offline',
				totalBytes: null,
				freeBytes: null,
				usedBytes: null,
				usedPercent: null,
				mountedLocationsCount,
				configuredLocationsCount,
				restartRequired: false,
				lastVerifiedAt: diagAfter.lastVerifiedAt,
				setupChecklist: [
					{ id: 'config', label: 'Storage configuration readable', ok: false, hint: wsError },
					{ id: 'volume', label: 'Working storage mounted', ok: false },
					{ id: 'marker', label: 'Workspace identity verified', ok: false }
				]
			};
			checks.push({
				id: 'working_storage',
				title: 'Working storage',
				required: true,
				status: 'action_required',
				summary: 'Working storage settings could not be verified.',
				detail: wsError,
				action: { kind: 'open_storage', label: 'Open Storage settings' }
			});
		} else if (ws) {
			const activeId = ws.activeId ?? ws.selectedId;
			const loc = activeId ? locations.find((entry) => entry.id === activeId) : undefined;
			storageOnline = ws.online;
			const mountedButUnreadable = Boolean(loc?.online);
			const timedOut = !ws.online && mountedButUnreadable && isWorkingStorageCheckTimedOut();
			const errorCode = !ws.online && mountedButUnreadable ? getWorkingStorageLastErrorCode() : null;
			const transientIo = Boolean(errorCode && TRANSIENT_STORAGE_ERROR_CODES.has(errorCode));
			const permissionDenied = Boolean(errorCode === 'EACCES' || errorCode === 'EPERM');
			const isMac = typeof process !== 'undefined' && process.platform === 'darwin';
			const dsmSnap = getDataStoreManager().getSnapshot();
			const autoReconnectingNas = Boolean(
				!ws.online &&
					!mountedButUnreadable &&
					loc &&
					loc.kind === 'nas' &&
					loc.smbUrl &&
					dsmSnap.state === 'reconnecting'
			);
			const dsmPermissionBlocked = Boolean(
				!ws.online && !mountedButUnreadable && dsmSnap.state === 'permission_required'
			);

			storageSnapshot = {
				mode: 'custom_working_storage',
				label: loc?.label ?? 'Selected working storage',
				kind: loc?.kind ?? 'local',
				online: ws.online,
				status: ws.online
					? ws.restartRequired
						? 'restart_pending'
						: 'online'
					: timedOut || transientIo
						? 'warming_up'
						: autoReconnectingNas
							? 'reconnecting'
							: (mountedButUnreadable && isMac && permissionDenied) || dsmPermissionBlocked
								? 'permission_required'
								: 'offline',
				retryAfterMs: ws.online ? null : (dsmSnap.retryAfterMs ?? null),
				totalBytes: loc?.totalBytes ?? null,
				freeBytes: loc?.freeBytes ?? null,
				usedBytes: loc?.usedBytes ?? null,
				usedPercent: loc?.usedPercent ?? null,
				mountedLocationsCount,
				configuredLocationsCount,
				restartRequired: ws.restartRequired,
				lastVerifiedAt: diagAfter.lastVerifiedAt,
				setupChecklist: [
					{
						id: 'volume',
						label: loc?.kind === 'nas' ? 'NAS share mounted in macOS' : 'Working drive mounted',
						ok: Boolean(loc?.online),
						...(!loc?.online
							? { hint: 'Mount the drive in Finder or click Reconnect drive below.' }
							: {})
					},
					{
						id: 'permissions',
						label: isMac ? 'macOS Network / Volume permission granted' : 'Read/write access verified',
						ok: ws.online || (mountedButUnreadable && !permissionDenied && !timedOut),
						...((permissionDenied || timedOut) && mountedButUnreadable
							? {
									hint: isMac
										? 'Click Allow on the macOS network volume prompt (or enable Studio in System Settings → Privacy & Security → Files & Folders).'
										: 'Verify read/write access to the mounted volume.'
								}
							: {})
					},
					{
						id: 'marker',
						label: 'Studio workspace identity verified',
						ok: ws.online,
						...(!ws.online && mountedButUnreadable && !permissionDenied && !timedOut
							? { hint: 'Re-select the working drive in Storage settings to confirm the workspace marker.' }
							: {})
					},
					{
						id: 'resilience',
						label: 'Persistent master hash cache & auto-retry active',
						ok: ws.online && !ws.restartRequired,
						...(ws.restartRequired
							? { hint: 'Restart Studio once to activate your newly chosen working storage.' }
							: {})
					}
				]
			};

			if (!ws.online) {
				checks.push({
					id: 'working_storage',
					title: 'Working storage',
					required: true,
					status: timedOut || transientIo || autoReconnectingNas ? 'warn' : 'action_required',
					summary: timedOut
						? `${loc!.label} is busy right now (storage check timed out).`
						: transientIo
							? `${loc!.label} is mounted, but temporarily hit a file-system error (${errorCode}).`
							: autoReconnectingNas
								? `Reconnecting to ${loc!.label} automatically…`
								: mountedButUnreadable
									? isMac && permissionDenied
										? `${loc!.label} is mounted, but macOS has not granted Studio access yet.`
										: `${loc!.label} is mounted, but the Studio workspace marker could not be verified.`
									: `${loc?.label ?? 'Selected working storage'} is offline.`,
					detail: timedOut
						? `The drive is mounted, likely saturated by an active render, copy, or macOS permission dialog. Studio will automatically retry and clear once ready.`
						: transientIo
							? `The share is mounted, but a transient I/O or open-file limit error (${errorCode}) interrupted verification — typically caused by another heavy backup or scan sharing the same SMB session. Studio will retry automatically.`
							: autoReconnectingNas
								? `Studio's Data Store Manager is automatically remounting the NAS share in the background and will restore your workspace as soon as it responds.`
								: mountedButUnreadable
									? isMac && permissionDenied
										? `Click Allow on the macOS prompt for Showrunner Media Studio to access network or removable volumes (or enable it under System Settings → Privacy & Security → Files & Folders), then click Re-check all.`
										: `Verify read/write access and the workspace marker on ${loc?.label ?? 'working storage'}, then click Re-check all.`
									: 'Reconnect the drive or NAS share so media reads and renders can resume.',
					action:
						isMac && ((mountedButUnreadable && permissionDenied) || dsmPermissionBlocked)
							? { kind: 'open_privacy_settings', label: 'Open macOS Privacy Settings' }
							: !mountedButUnreadable && loc && loc.kind === 'nas' && loc.smbUrl
								? { kind: 'reconnect_storage', label: 'Reconnect drive', storageId: loc.id }
								: { kind: 'open_storage', label: 'Open Storage settings' },
					...(isMac && ((mountedButUnreadable && permissionDenied) || dsmPermissionBlocked)
						? { secondaryAction: { kind: 'open_storage', label: 'Storage settings' } }
						: !mountedButUnreadable && loc && loc.kind === 'nas' && loc.smbUrl
							? { secondaryAction: { kind: 'open_storage', label: 'Storage settings' } }
							: {})
				});
			} else if (ws.restartRequired) {
				checks.push({
					id: 'working_storage',
					title: 'Working storage',
					required: false,
					status: 'warn',
					summary: 'A new working storage location is selected and waiting for restart.',
					detail: ws.selectedPath ?? undefined,
					action: { kind: 'open_storage', label: 'Review storage' }
				});
			} else {
				checks.push({
					id: 'working_storage',
					title: 'Working storage',
					required: true,
					status: 'ok',
					summary: `${loc?.label ?? 'Working storage'} is online.`
				});
			}
		} else {
			const hasExternal = locations.some(
				(entry) => entry.enabled && (entry.kind === 'nas' || entry.kind === 'external')
			);
			storageSnapshot = {
				mode: 'built_in_mac',
				label: 'Built-in Mac storage',
				kind: 'local',
				online: true,
				status: 'online',
				totalBytes: null,
				freeBytes: null,
				usedBytes: null,
				usedPercent: null,
				mountedLocationsCount,
				configuredLocationsCount,
				restartRequired: false,
				lastVerifiedAt: diagAfter.lastVerifiedAt,
				setupChecklist: [
					{ id: 'volume', label: 'Built-in Mac storage active', ok: true },
					{
						id: 'external',
						label: 'Dedicated NAS or external drive configured',
						ok: hasExternal,
						...(!hasExternal
							? { hint: 'Recommended before staging large HD/4K broadcast libraries.' }
							: {})
					}
				]
			};
			checks.push({
				id: 'working_storage',
				title: 'Working storage',
				required: false,
				status: hasExternal ? 'ok' : 'warn',
				summary: hasExternal
					? 'Using default Mac storage with an external drive configured.'
					: 'Using built-in Mac storage.',
				detail: hasExternal
					? undefined
					: 'Attach an external drive or NAS in Settings before staging large broadcast libraries.',
				...(hasExternal ? {} : { action: { kind: 'open_storage', label: 'Configure storage' } })
			});
		}
	} else {
		checks.push({
			id: 'working_storage',
			title: 'Working storage',
			required: false,
			status: 'ok',
			summary: 'Local workspace storage is active.'
		});
	}

	// 3. Showrunner connection
	const stored = readStoredDesktopSession();
	const pub = toPublicDesktopSession(stored);
	if (!pub.connected) {
		checks.push({
			id: 'showrunner_connection',
			title: 'Showrunner connection',
			required: desktopRuntime,
			status: 'action_required',
			summary: 'Not connected to a Showrunner workspace.',
			detail: 'Sign in or pair to stream cloud clips, pull submissions, and publish wheels.',
			action: { kind: 'connect_showrunner', label: 'Connect Showrunner' }
		});
	} else if (pub.needsReconnect) {
		checks.push({
			id: 'showrunner_connection',
			title: 'Showrunner connection',
			required: true,
			status: 'action_required',
			summary: 'Showrunner session expired and needs reconnecting.',
			detail: pub.showrunnerBaseUrl ?? undefined,
			action: { kind: 'refresh_showrunner', label: 'Refresh session' },
			secondaryAction: { kind: 'connect_showrunner', label: 'Sign in again' },
			autoRepairable: true
		});
	} else {
		const targetLabel = pub.showrunnerName || pub.showrunnerBaseUrl || 'Showrunner';
		checks.push({
			id: 'showrunner_connection',
			title: 'Showrunner connection',
			required: true,
			status: 'ok',
			summary: `Connected to ${targetLabel}${pub.email ? ` (${pub.email})` : ''}.`,
			detail: pub.showrunnerBaseUrl ?? undefined
		});
	}

	// 4. Catalog cloud links & creator metadata health
	let catalogTotal = 0;
	if (!storageOnline) {
		checks.push({
			id: 'catalog_health',
			title: 'Catalog cloud links',
			required: false,
			status: 'warn',
			summary: 'Waiting for working storage before checking catalog links.'
		});
	} else {
		const outDir = resolveShowCompilerOutDir(runtime);
		const health = inspectCatalogHealth(outDir, { checkDiskExistence: false });
		catalogTotal = health.catalogTotal;
		const lastRepair = getLastCatalogRepair(outDir);
		const recentlyRepaired = Boolean(
			lastRepair &&
				lastRepair.result.remoteChecked &&
				Date.now() - lastRepair.at < RECENT_REPAIR_WINDOW_MS
		);
		const catalogLegacy = health.legacyContentDids + health.legacyMediaDids;
		if (health.activeCompLegacyDids > 0 && !recentlyRepaired) {
			checks.push({
				id: 'catalog_health',
				title: 'Catalog cloud links',
				required: true,
				status: 'action_required',
				summary: `${health.activeCompLegacyDids} compilation clip${health.activeCompLegacyDids === 1 ? '' : 's'} use outdated cloud links.`,
				detail: `${catalogLegacy} legacy catalog IDs and ${health.legacyIndexContentDids} legacy index entries can be upgraded automatically.`,
				action: { kind: 'repair_catalog', label: 'Auto-repair links' },
				autoRepairable: true
			});
		} else if (health.activeCompLegacyDids > 0 && recentlyRepaired) {
			checks.push({
				id: 'catalog_health',
				title: 'Catalog cloud links',
				required: false,
				status: 'warn',
				summary: `${health.activeCompLegacyDids} compilation clip${health.activeCompLegacyDids === 1 ? '' : 's'} still lack canonical Showrunner links.`,
				detail: 'Most recent automatic repair found no upstream match yet. Retry once Showrunner finishes syncing.',
				action: { kind: 'repair_catalog', label: 'Retry repair' }
			});
		} else if (health.needsRepair && !recentlyRepaired) {
			checks.push({
				id: 'catalog_health',
				title: 'Catalog cloud links',
				required: false,
				status: 'warn',
				summary:
					catalogLegacy > 0
						? `${catalogLegacy} cached catalog link${catalogLegacy === 1 ? '' : 's'} can be upgraded to canonical IDs.`
						: `${health.missingCreatorDids} catalog clip${health.missingCreatorDids === 1 ? '' : 's'} missing a creator ID.`,
				detail: `${health.catalogTotal} catalog items scanned (${health.legacyIndexContentDids} legacy index entries).`,
				action: { kind: 'repair_catalog', label: 'Upgrade links' },
				autoRepairable: true
			});
		} else {
			checks.push({
				id: 'catalog_health',
				title: 'Catalog cloud links',
				required: false,
				status: 'ok',
				summary:
					health.catalogTotal > 0
						? `Catalog ready (${health.catalogTotal} items checked).`
						: 'No local catalog items yet — ready for your first sync.',
				...(health.needsRepair
					? {
							detail: `${health.totalLegacyDids} older archived IDs remain without upstream matches; active compilations are clear.`
						}
					: {})
			});
		}
	}

	// 5. Co-Drive & automation (optional)
	const backend = getAgentBackendPublicView(runtime);
	let autopilotEnabled: boolean | null = null;
	if (storageOnline && desktopRuntime) {
		try {
			const { getShowrunnerAutopilot } = await import('$lib/server/showrunner-autopilot');
			autopilotEnabled = getShowrunnerAutopilot().getSnapshot().config.enabled;
		} catch {
			autopilotEnabled = null;
		}
	}
	if (backend.ready) {
		checks.push({
			id: 'codrive_and_automation',
			title: 'Co-Drive & automation',
			required: false,
			status: 'ok',
			summary: `Co-Drive ready (${backend.provider}).${autopilotEnabled === true ? ' Intake automation is on.' : ''}`,
			action: { kind: 'open_automation', label: 'Automation settings' }
		});
	} else {
		checks.push({
			id: 'codrive_and_automation',
			title: 'Co-Drive & automation',
			required: false,
			status: 'warn',
			summary: backend.statusNote || 'Select a Co-Drive provider to enable assistant chat.',
			action: { kind: 'open_codrive', label: 'Configure Co-Drive' }
		});
	}

	const ready = checks.every((check) => !check.required || check.status === 'ok');
	const needsAttentionCount = checks.filter((check) => check.status !== 'ok').length;
	const autoRepairableCount = checks.filter(
		(check) => check.status !== 'ok' && check.autoRepairable === true
	).length;
	const catalogCheck = checks.find((c) => c.id === 'catalog_health');
	const configSnapshot: ReadinessConfigSnapshot = {
		mediaEngineLabel: ffmpeg.available ? `FFmpeg · ${accelLabel}` : 'FFmpeg unavailable',
		mediaEngineOk: ffmpeg.available && ffmpeg.drawtext,
		showrunnerName: pub.connected ? (pub.showrunnerName || pub.showrunnerBaseUrl || 'Showrunner') : null,
		showrunnerAccount: pub.connected ? (pub.email ?? null) : null,
		showrunnerConnected: Boolean(pub.connected && !pub.needsReconnect),
		codriveProvider: backend.ready ? backend.provider : null,
		codriveReady: backend.ready,
		autopilotEnabled,
		catalogHealthy: catalogCheck?.status === 'ok',
		catalogTotal
	};

	return {
		ok: true,
		desktopRuntime,
		ready,
		needsAttentionCount,
		autoRepairableCount,
		checkedAt: new Date().toISOString(),
		checks,
		storageSnapshot,
		configSnapshot
	};
}

export const GET: RequestHandler = async (event) => {
	const operator = requireLocalOperator(event);
	if (operator instanceof Response) return operator;
	const report = await buildReadinessReport(
		event.platform?.env as Record<string, unknown> | undefined
	);
	return json(report, { headers: NO_STORE });
};

export const POST: RequestHandler = async (event) => {
	const operator = requireLocalOperator(event);
	if (operator instanceof Response) return operator;

	let body: Record<string, unknown> = {};
	const raw = (await event.request.text().catch(() => '')).trim();
	if (raw) {
		try {
			body = JSON.parse(raw) as Record<string, unknown>;
		} catch {
			return localApiError('invalid_json', 400, 'Request body must be valid JSON.');
		}
	}

	const action = typeof body.action === 'string' ? body.action.trim() : 'repair';
	const platformEnv = event.platform?.env as Record<string, unknown> | undefined;

	if (action === 'open_privacy_settings') {
		const opened = await openMacPrivacyFilesSettings();
		const report = await buildReadinessReport(platformEnv);
		return json(
			{
				...report,
				ok: opened.ok,
				message: opened.message
			},
			{ status: opened.ok ? 200 : 400, headers: NO_STORE }
		);
	}

	if (action === 'reconnect_storage') {
		const storageId = typeof body.storageId === 'string' ? body.storageId.trim() : '';
		if (!storageId) {
			return localApiError('storage_id_required', 400, 'Storage location id is required.');
		}
		const reconnect = await getDataStoreManager().reconnectNow(storageId, { userInitiated: true });
		invalidateExternalDriveCache();
		const report = await buildReadinessReport(platformEnv);
		return json(
			{
				...report,
				ok: reconnect.ok,
				message: reconnect.message
			},
			{ status: reconnect.ok ? 200 : 502, headers: NO_STORE }
		);
	}

	if (action === 'repair') {
		let sessionRefreshed = false;
		const stored = readStoredDesktopSession();
		if (stored) {
			const pub = toPublicDesktopSession(stored);
			const remaining = jwtSecondsRemaining(stored.accessToken);
			if (pub.needsReconnect || (remaining !== null && remaining <= 300)) {
				const refreshed = pub.needsReconnect
					? await refreshDesktopShowrunnerTokens({ session: stored, fetchFn: event.fetch }).catch(
							() => null
						)
					: await ensureFreshDesktopSession({
							session: stored,
							fetchFn: event.fetch,
							minTtlSeconds: 300
						}).catch(() => null);
				if (refreshed && refreshed.ok && refreshed.session.accessToken !== stored.accessToken) {
					sessionRefreshed = true;
				}
			}
			const latest = readStoredDesktopSession() ?? stored;
			await hydrateLegacyDesktopSessionDid({ session: latest, fetchFn: event.fetch }).catch(
				() => null
			);
		}

		let storageOnline = await workingStorageAvailable().catch(() => false);
		if (!storageOnline) {
			const recovered = await getDataStoreManager()
				.ensureOnline({ allowAutoMount: true })
				.catch(() => null);
			storageOnline = Boolean(recovered?.online);
		}
		let repair: CatalogRepairResult | null = null;
		if (storageOnline) {
			const outDir = resolveShowCompilerOutDir(runtimeMap(platformEnv));
			repair = await repairCanonicalDids({
				outDir,
				force: body.force === true,
				fetchFn: event.fetch
			});
		}

		const report = await buildReadinessReport(platformEnv);
		return json(
			{
				...report,
				sessionRefreshed,
				repair
			},
			{ headers: NO_STORE }
		);
	}

	return localApiError('invalid_action', 400, `Unknown readiness action: ${action}`);
};
