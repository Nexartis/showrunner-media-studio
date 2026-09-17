import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';

const INTER_REGULAR_SHA256 = 'ab3e34ebd21c8f3c11a8d10945e881495a1914d37654c59e70a718b4864f2234';
const INTER_BOLD_SHA256 = '6a2cf4109b855d6311e2ac28e01029f66246c2d8e03f7df214fab2ebdaf6f9b4';

export interface PackagedFontAssets {
	fontFiles: Readonly<Record<string, string>>;
	extendedFontFiles?: Readonly<Record<string, string>>;
	captionsFontFile: string;
	captionsFontFamily: string;
}

function verifiedFont(root: string, fileName: string, expectedSha256: string): string {
	const lexicalPath = resolve(root, fileName);
	const info = lstatSync(lexicalPath);
	if (!info.isFile() || info.isSymbolicLink()) throw new Error(`packaged_font_invalid:${fileName}`);
	const path = realpathSync(lexicalPath);
	const sha256 = createHash('sha256').update(readFileSync(path)).digest('hex');
	if (sha256 !== expectedSha256) throw new Error(`packaged_font_digest_mismatch:${fileName}`);
	return path;
}

export function loadPackagedFontAssets(fontRoot: string): PackagedFontAssets {
	const regular = verifiedFont(fontRoot, 'inter-400-normal.ttf', INTER_REGULAR_SHA256);
	const bold = verifiedFont(fontRoot, 'inter-700-normal.ttf', INTER_BOLD_SHA256);
	const interFiles = Object.freeze({
		Inter: regular,
		'Inter:400': regular,
		'Inter:700': bold
	});

	const extended: Record<string, string> = { ...interFiles };
	try {
		const entries = readdirSync(fontRoot);
		for (const entry of entries) {
			if (!entry.endsWith('.ttf')) continue;
			const styleId = entry.replace(/\.ttf$/, '');
			const fullPath = resolve(fontRoot, entry);
			if (existsSync(fullPath)) {
				extended[styleId] = fullPath;
			}
		}
	} catch {
		// Ignore readdir failures in minimal environments
	}

	return {
		fontFiles: interFiles,
		extendedFontFiles: Object.freeze(extended),
		captionsFontFile: regular,
		captionsFontFamily: 'Inter'
	};
}

/**
 * Verify an Inter bold label face (the same pinned bytes the finishing path
 * loads) against the shared digest before any consumer binds it. Refuses a
 * swapped, symlinked, or non-file font so a replaced font can never silently
 * change a labelled artifact.
 */
export function verifyPackagedBoldFont(filePath: string): string {
	const absolute = resolve(filePath);
	return verifiedFont(dirname(absolute), basename(absolute), INTER_BOLD_SHA256);
}
