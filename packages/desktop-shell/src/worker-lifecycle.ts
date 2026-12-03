// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Worker PID liveness tracking, orphaned detached-job recovery (generalized from
// musicvideoshow-media-studio@6cbf970), and cross-platform host capability contracts.

import { statSync } from 'node:fs';

export type DesktopHostPlatform = 'linux-omarchy' | 'macos-darwin' | 'other';
export type CredentialBackendKind = 'secret-tool' | 'macos-keychain' | 'env-only';
export type HardwareVideoAccelKind = 'vaapi' | 'v4l2m2m' | 'videotoolbox' | 'software';

export interface PlatformHostCapabilities {
	platform: DesktopHostPlatform;
	arch: string;
	credentialBackend: CredentialBackendKind;
	videoAccel: HardwareVideoAccelKind;
	singleInstanceMechanism: 'hyprctl' | 'osascript' | 'lockfile-only';
	dataDir: string;
}

export interface TrackedWorkerJobRecord {
	id: string;
	status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
	startedAt: string;
	pid?: number;
	completedAt?: string;
	error?: string;
	watchedPaths?: string[];
}

export interface WorkerHealthAssessment {
	alive: boolean;
	staleOrDead: boolean;
	reason:
		| 'not_running'
		| 'pid_alive'
		| 'pid_missing_esrch'
		| 'activity_recent'
		| 'activity_stale';
	latestActivityMs?: number;
}

export interface AssessWorkerHealthOptions {
	nowMs?: number;
	staleThresholdMs?: number;
	isPidAlive?: (pid: number) => boolean;
	getFileMtimeMs?: (path: string) => number | null;
}

export function isProcessAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		const code = (error as NodeJS.ErrnoException)?.code;
		// EPERM means the PID exists under another user/sandbox; ESRCH means dead.
		if (code === 'EPERM') return true;
		return false;
	}
}

function defaultFileMtimeMs(filePath: string): number | null {
	try {
		return statSync(filePath).mtimeMs;
	} catch {
		return null;
	}
}

/**
 * Determines whether a detached background worker job (FFmpeg render, branding,
 * Blender world clip, or local Vulkan generation) is still alive or has been
 * orphaned by a host reboot / crash.
 */
export function assessWorkerHealth(
	job: TrackedWorkerJobRecord,
	options: AssessWorkerHealthOptions = {}
): WorkerHealthAssessment {
	if (job.status !== 'running') {
		return { alive: false, staleOrDead: false, reason: 'not_running' };
	}

	const checkPid = options.isPidAlive ?? isProcessAlive;
	if (typeof job.pid === 'number' && job.pid > 0) {
		if (checkPid(job.pid)) {
			return { alive: true, staleOrDead: false, reason: 'pid_alive' };
		}
		return { alive: false, staleOrDead: true, reason: 'pid_missing_esrch' };
	}

	// Legacy record without PID: fall back to latest file modification timestamp.
	const nowMs = options.nowMs ?? Date.now();
	const staleThresholdMs = options.staleThresholdMs ?? 5 * 60 * 1000;
	const getMtime = options.getFileMtimeMs ?? defaultFileMtimeMs;

	let latestActivityMs = Date.parse(job.startedAt) || 0;
	for (const candidate of job.watchedPaths ?? []) {
		const mtime = getMtime(candidate);
		if (mtime !== null && mtime > latestActivityMs) {
			latestActivityMs = mtime;
		}
	}

	if (latestActivityMs > 0 && nowMs - latestActivityMs > staleThresholdMs) {
		return {
			alive: false,
			staleOrDead: true,
			reason: 'activity_stale',
			latestActivityMs
		};
	}

	return {
		alive: true,
		staleOrDead: false,
		reason: 'activity_recent',
		latestActivityMs
	};
}

export function recoverOrphanedJob<T extends TrackedWorkerJobRecord>(
	job: T,
	errorCode = 'worker_job_interrupted',
	options: AssessWorkerHealthOptions = {}
): { recovered: boolean; job: T; assessment: WorkerHealthAssessment } {
	const assessment = assessWorkerHealth(job, options);
	if (!assessment.staleOrDead) {
		return { recovered: false, job, assessment };
	}
	const completedAt = new Date(options.nowMs ?? Date.now()).toISOString();
	const updated: T = {
		...job,
		status: 'failed',
		completedAt,
		error: errorCode
	};
	return { recovered: true, job: updated, assessment };
}
