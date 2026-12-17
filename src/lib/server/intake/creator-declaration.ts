// SPDX-License-Identifier: MIT
import { linkSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';

const declaration = z
	.object({
		title: z.string().trim().min(1).max(200),
		creatorName: z.string().trim().min(1).max(200),
		creatorEmail: z.string().trim().email().max(254).toLowerCase(),
		creatorDid: z
			.string()
			.trim()
			.regex(/^did:[a-z0-9]+:[^\s]+$/u)
			.max(512)
			.optional(),
		genre: z.string().trim().max(120)
	})
	.strict();

export function parseDeclaration(raw: string | null) {
	if (raw === null) return undefined;
	try {
		return declaration.parse(JSON.parse(decodeURIComponent(raw)));
	} catch {
		throw new Error('source_media_creator_declaration_invalid');
	}
}

// A declaration is an operator draft. It cannot confer a Registry binding, content DID or approval.
export function saveDeclaration(path: string, sha256: string, input: z.infer<typeof declaration>) {
	const sidecar = path + '.meta.json';
	const temp = sidecar + '.' + randomUUID();
	const bytes = JSON.stringify({
		...declaration.parse(input),
		sourceSha256: sha256,
		creditStatus: 'declared'
	});
	try {
		writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600 });
		try {
			linkSync(temp, sidecar);
			return 'declared';
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
			// Never overwrite a different credit or a Showrunner download's metadata.
			return readFileSync(sidecar, 'utf8') === bytes ? 'declared' : 'conflict';
		} finally {
			unlinkSync(temp);
		}
	} catch {
		return 'unavailable';
	}
}
