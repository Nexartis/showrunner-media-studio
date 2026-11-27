// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { parseAnalysisRecord, type AnalysisRecord } from './contracts.ts';

/**
 * Durable per-clip analysis records, keyed by the media content digest.
 *
 * The digest is the identity: two paths holding the same bytes share one
 * verdict, and a clip whose bytes changed can never inherit the old verdict.
 * Writes are temp+rename so a kill leaves either the previous record or the
 * new one, never a half-written JSON document.
 */

export const ANALYSIS_DIR = 'analysis';

export function analysisRecordPath(artifactRoot: string, sha256: string): string {
	if (!/^[a-f0-9]{64}$/u.test(sha256))
		throw new Error('analysis_record_sha_invalid');
	return join(artifactRoot, ANALYSIS_DIR, `${sha256}.json`);
}

export async function readAnalysisRecord(
	artifactRoot: string,
	sha256: string
): Promise<AnalysisRecord | null> {
	const path = analysisRecordPath(artifactRoot, sha256);
	let text: string;
	try {
		text = await readFile(path, 'utf8');
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
		throw error;
	}
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		throw new Error('analysis_record_invalid');
	}
	return parseAnalysisRecord(raw);
}

export async function writeAnalysisRecord(
	artifactRoot: string,
	record: AnalysisRecord
): Promise<string> {
	const parsed = parseAnalysisRecord(record);
	const path = analysisRecordPath(artifactRoot, parsed.sha256);
	await mkdir(join(artifactRoot, ANALYSIS_DIR), { recursive: true, mode: 0o700 });
	const temp = `${path}.${randomUUID()}.tmp`;
	await writeFile(temp, JSON.stringify(parsed, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
	await rename(temp, path);
	return path;
}
