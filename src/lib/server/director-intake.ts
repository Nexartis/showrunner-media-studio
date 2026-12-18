// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { writeJsonAtomicSync } from './atomic-file';

const policy = z.object({ enabled: z.boolean(), brandAimv: z.boolean() }).strict();
const status = z.object({
	checkedAt: z.string().datetime({ offset: true }),
	arrivals: z.number().int().nonnegative(),
	awaiting: z.number().int().nonnegative(),
	worksheet: z.number().int().nonnegative(),
	branded: z.number().int().nonnegative(),
	ocme: z.number().int().nonnegative()
});
function load(root: string, name: string) {
	try {
		return JSON.parse(readFileSync(join(root, name), 'utf8')) as unknown;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
		throw error;
	}
}
export function readDirectorIntake(root: string) {
	const config = load(root, 'director-intake.json');
	const last = load(root, 'director-intake-status.json');
	return {
		linked: config !== null,
		settings: config === null ? { enabled: false, brandAimv: false } : policy.parse(config),
		last: last === null ? null : status.parse(last)
	};
}
export function updateDirectorIntake(root: string, input: unknown) {
	const next = policy.parse(input);
	if (!readDirectorIntake(root).linked) throw new Error('No local hourly check is linked');
	writeJsonAtomicSync(join(root, 'director-intake.json'), next, 0o600);
	return readDirectorIntake(root);
}
