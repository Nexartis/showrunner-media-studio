// SPDX-License-Identifier: MIT
import type { WatchedFileSample, WatchedFolderDiff } from './contracts.ts';

export const WATCHED_VIDEO_EXTENSIONS = ['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi'] as const;

export function isWatchedVideoFileName(name: string): boolean {
	if (!name || name.startsWith('.') || name.includes('/') || name.includes('\\')) return false;
	const dot = name.lastIndexOf('.');
	return dot > 0 && WATCHED_VIDEO_EXTENSIONS.includes(name.slice(dot).toLowerCase() as never);
}

export function watchedFileKey(bindingId: string, sample: WatchedFileSample): string {
	if (!bindingId.trim() || bindingId.includes('\0')) throw new Error('watched_binding_id_invalid');
	if (!isWatchedVideoFileName(sample.name)) throw new Error('watched_file_name_invalid');
	if (!Number.isSafeInteger(sample.size) || sample.size <= 0)
		throw new Error('watched_file_size_invalid');
	if (!Number.isFinite(sample.mtimeMs) || sample.mtimeMs <= 0)
		throw new Error('watched_file_mtime_invalid');
	return `${bindingId}:${sample.name}:${sample.size}:${Math.trunc(sample.mtimeMs)}`;
}

export function diffWatchedFolderScans(
	previous: readonly WatchedFileSample[],
	current: readonly WatchedFileSample[]
): WatchedFolderDiff {
	const before = new Map(previous.map((sample) => [sample.name, sample]));
	const added: WatchedFileSample[] = [];
	const stable: WatchedFileSample[] = [];
	const unsettled: WatchedFileSample[] = [];
	for (const sample of current) {
		const prior = before.get(sample.name);
		if (!prior) added.push(sample);
		else if (prior.size === sample.size && prior.mtimeMs === sample.mtimeMs) stable.push(sample);
		else unsettled.push(sample);
	}
	const names = new Set(current.map((sample) => sample.name));
	const removed = previous.filter((sample) => !names.has(sample.name)).map((sample) => sample.name);
	return { added, stable, unsettled, removed };
}

export function watchedPrompt(template: string, sample: WatchedFileSample): string {
	const prompt = template.replaceAll('{filename}', sample.name).trim();
	if (!template.includes('{filename}') || prompt.length < 20) {
		throw new Error('watched_prompt_template_invalid');
	}
	return prompt;
}
