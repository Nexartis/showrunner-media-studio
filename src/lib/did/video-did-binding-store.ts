// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
/**
 * Durable video DID binding records, keyed by the content digest.
 *
 * The digest is the identity: two paths with the same bytes share one record,
 * and a clip whose bytes changed can never inherit the old binding. Writes are
 * temp+rename and revision-fenced, so a kill leaves either the previous record
 * or the new one — never a half-written document, and never a same-revision
 * rewrite.
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import {
	computeVideoBindingDigest,
	videoDidBindingRecordSchema,
	VideoDidBindingError,
	type VideoDidBindingRecord
} from './video-did-binding.ts';

export const VIDEO_DID_BINDING_DIR = 'did-bindings';

export type VideoDidBindingWriteEffect = 'created' | 'updated' | 'noop';

export interface VideoDidBindingWriteResult {
	path: string;
	effect: VideoDidBindingWriteEffect;
}

export function videoDidBindingRecordPath(artifactRoot: string, sha256: string): string {
	if (!/^[a-f0-9]{64}$/u.test(sha256)) throw new Error('video_did_binding_sha_invalid');
	return join(artifactRoot, VIDEO_DID_BINDING_DIR, `${sha256}.json`);
}

export async function readVideoDidBindingRecord(
	artifactRoot: string,
	sha256: string
): Promise<VideoDidBindingRecord | null> {
	const path = videoDidBindingRecordPath(artifactRoot, sha256);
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
		throw new VideoDidBindingError({
			code: 'did_doc_invalid',
			message: 'The stored video DID binding record is not valid JSON',
			details: { sha256 }
		});
	}
	const parsed = videoDidBindingRecordSchema.safeParse(raw);
	if (!parsed.success) {
		throw new VideoDidBindingError({
			code: 'did_doc_invalid',
			message: 'The stored video DID binding record does not match the contract',
			details: { sha256, issues: parsed.error.issues.map((issue) => issue.path.join('.')) }
		});
	}
	return parsed.data;
}

/**
 * Persist a record for its bytes. A strictly newer revision updates; a
 * same-revision rewrite and an older revision both refuse `did_doc_stale_revision`.
 */
export async function writeVideoDidBindingRecord(input: {
	artifactRoot: string;
	record: VideoDidBindingRecord;
}): Promise<VideoDidBindingWriteResult> {
	const record = videoDidBindingRecordSchema.parse(input.record);
	const recomputed = await computeVideoBindingDigest(record.binding);
	if (recomputed !== record.bindingDigest) {
		throw new VideoDidBindingError({
			code: 'did_doc_digest_mismatch',
			message: 'The binding digest does not match the binding bytes'
		});
	}
	const sha256 = record.subject.sha256;
	const path = videoDidBindingRecordPath(input.artifactRoot, sha256);
	const existing = await readVideoDidBindingRecord(input.artifactRoot, sha256);
	if (existing) {
		if (existing.bindingDigest === record.bindingDigest) {
			return { path, effect: 'noop' };
		}
		if (record.binding.revision <= existing.binding.revision) {
			throw new VideoDidBindingError({
				code: 'did_doc_stale_revision',
				message:
					'The binding revision is not newer than the recorded revision; same-revision rewrites are refused',
				details: {
					recordedRevision: existing.binding.revision,
					incomingRevision: record.binding.revision
				}
			});
		}
	}

	await mkdir(join(input.artifactRoot, VIDEO_DID_BINDING_DIR), { recursive: true, mode: 0o700 });
	const temp = `${path}.${randomUUID()}.tmp`;
	await writeFile(temp, `${JSON.stringify(record, null, 2)}\n`, {
		encoding: 'utf8',
		mode: 0o600
	});
	await rename(temp, path);
	return { path, effect: existing ? 'updated' : 'created' };
}
