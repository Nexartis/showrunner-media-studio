// SPDX-License-Identifier: MIT
/**
 * Minimal sfnt/TrueType name-table reader — the only font metadata the
 * caption burn needs: family (name ID 1), full name (ID 4) and typographic
 * family (ID 16). libass matches the ASS Style Fontname against these
 * exact strings (corpus VT-26); a mismatch silently substitutes a machine
 * font, so the sidecar refuses instead. Pure bytes-in — no font library.
 * Platform 0/3 records are UTF-16BE, platform 1 is Mac Roman
 * (Microsoft Typography OpenType `name` table spec).
 */
export interface SfntFamilyNames {
	family: string | null;
	fullName: string | null;
	typographicFamily: string | null;
}

function fontUnreadable(detail: string): never {
	throw new Error(
		`captions_font_unreadable — the shipped caption font must be an sfnt (TTF/OTF) file: ${detail}`
	);
}

function decodeNameRecord(bytes: Uint8Array, platformID: number): string {
	let out = '';
	if (platformID === 1) {
		for (let index = 0; index < bytes.length; index += 1) {
			out += String.fromCharCode(bytes[index]);
		}
		return out;
	}
	for (let index = 0; index + 1 < bytes.length; index += 2) {
		out += String.fromCharCode((bytes[index] << 8) | bytes[index + 1]);
	}
	return out;
}

export function readSfntFamilyNames(bytes: Uint8Array): SfntFamilyNames {
	if (bytes.byteLength < 12) fontUnreadable('file is shorter than an sfnt header');
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const numTables = view.getUint16(4);
	if (numTables === 0) fontUnreadable('sfnt table directory is empty');
	let nameOffset = -1;
	for (let index = 0; index < numTables; index += 1) {
		const record = 12 + index * 16;
		if (record + 16 > bytes.byteLength) fontUnreadable('table directory is truncated');
		const tag = String.fromCharCode(
			bytes[record],
			bytes[record + 1],
			bytes[record + 2],
			bytes[record + 3]
		);
		if (tag === 'name') {
			nameOffset = view.getUint32(record + 8);
			break;
		}
	}
	if (nameOffset < 0) fontUnreadable("no 'name' table");
	if (nameOffset + 6 > bytes.byteLength) fontUnreadable('name table header is truncated');
	const count = view.getUint16(nameOffset + 2);
	const stringStorage = nameOffset + view.getUint16(nameOffset + 4);
	const best: {
		family: { value: string; preference: number } | null;
		fullName: { value: string; preference: number } | null;
		typographicFamily: { value: string; preference: number } | null;
	} = { family: null, fullName: null, typographicFamily: null };
	for (let index = 0; index < count; index += 1) {
		const record = nameOffset + 6 + index * 12;
		if (record + 12 > bytes.byteLength) fontUnreadable('name records are truncated');
		const platformID = view.getUint16(record);
		const nameID = view.getUint16(record + 6);
		if (nameID !== 1 && nameID !== 4 && nameID !== 16) continue;
		// Prefer Windows Unicode (3), then Unicode (0), then Mac Roman (1).
		const preference = platformID === 3 ? 0 : platformID === 0 ? 1 : 2;
		const target = nameID === 1 ? 'family' : nameID === 4 ? 'fullName' : 'typographicFamily';
		const length = view.getUint16(record + 8);
		const offset = view.getUint16(record + 10);
		const start = stringStorage + offset;
		if (start + length > bytes.byteLength) fontUnreadable('name record points outside the file');
		const decoded = decodeNameRecord(bytes.subarray(start, start + length), platformID).trim();
		if (!decoded) continue;
		const current = best[target];
		if (current === null || preference < current.preference) {
			best[target] = { value: decoded, preference };
		}
	}
	return {
		family: best.family?.value ?? null,
		fullName: best.fullName?.value ?? null,
		typographicFamily: best.typographicFamily?.value ?? null
	};
}

/**
 * libass matches the ASS Style Fontname against the font's name-table
 * family (ID 1) or full name (ID 4) — case-insensitively here to avoid
 * false refusals; any real mismatch (wrong family entirely) still fails.
 */
export function fontNameMatches(configuredFamily: string, names: SfntFamilyNames): boolean {
	const rawTarget = configuredFamily.trim().toLowerCase();
	const strippedTarget = rawTarget.replace(/^bl\s+/u, '');
	const candidates = [names.family, names.fullName, names.typographicFamily];
	for (const candidate of candidates) {
		if (candidate !== null) {
			const cand = candidate.trim().toLowerCase();
			if (cand === rawTarget || cand === strippedTarget) return true;
		}
	}
	return false;
}
