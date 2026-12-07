#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary

/**
 * Relative-link check for documentation that a wave touches.
 *
 * Only repository-relative targets are checked: external URLs, mail links and
 * in-page anchors are ignored, and a `#fragment` / `?query` is stripped before
 * the filesystem lookup. Exit 1 on any broken link, 2 on usage error.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const files = process.argv.slice(2);
if (files.length === 0) {
	console.error('usage: node scripts/docs-link-check.mjs <file...>');
	process.exit(2);
}

const LINK = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

let broken = 0;
for (const file of files) {
	if (!existsSync(file)) {
		console.error(`docs-link-check: ${file}: file not found`);
		broken += 1;
		continue;
	}
	const text = readFileSync(file, 'utf8');
	const base = dirname(file);
	for (const match of text.matchAll(LINK)) {
		const target = match[1];
		if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(target)) continue;
		const pathPart = target.split('#')[0].split('?')[0];
		if (!pathPart) continue;
		let decoded;
		try {
			decoded = decodeURIComponent(pathPart);
		} catch {
			console.error(`docs-link-check: ${file}: malformed link target ${target}`);
			broken += 1;
			continue;
		}
		if (!existsSync(resolve(base, decoded))) {
			console.error(`docs-link-check: ${file}: broken relative link -> ${target}`);
			broken += 1;
		}
	}
}

if (broken > 0) {
	console.error(`docs-link-check: ${broken} broken relative link(s)`);
	process.exit(1);
}
console.log(`docs-link-check: ${files.length} file(s) OK`);
