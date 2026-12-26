// SPDX-License-Identifier: MIT
import { cpus } from 'node:os';
import sharp from 'sharp';

export function resolveSharpConcurrency(
	env: Record<string, string | undefined> = process.env,
	cpuCount: number = cpus().length
): number {
	const raw = env.MEDIA_STUDIO_SHARP_CONCURRENCY?.trim();
	if (raw && /^\d+$/u.test(raw)) {
		const parsed = Number.parseInt(raw, 10);
		if (Number.isSafeInteger(parsed) && parsed >= 1) {
			return Math.min(16, parsed);
		}
	}
	const safeCpus = Number.isFinite(cpuCount) && cpuCount > 0 ? Math.floor(cpuCount) : 4;
	return Math.max(2, Math.min(4, Math.floor(safeCpus / 2)));
}

sharp.cache({ memory: 64, items: 50 });
sharp.concurrency(resolveSharpConcurrency());

export { sharp };
export default sharp;
