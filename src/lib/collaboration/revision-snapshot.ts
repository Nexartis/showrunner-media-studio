// SPDX-License-Identifier: MIT
import * as Y from 'yjs';

import { parseMediaStudioRoomId } from './kraken-room';

export const MEDIA_STUDIO_YJS_KEYS = {
	meta: 'media-studio/meta',
	brief: 'media-studio/brief',
	proposal: 'media-studio/proposal',
	shots: 'media-studio/shots',
	candidateNotes: 'media-studio/candidate-notes'
} as const;

export interface MediaStudioRevisionSnapshotV1 {
	schema: 'media-studio-revision-snapshot/v1';
	roomId: string;
	revisionId: string;
	projectId: string;
	yjsUpdateBase64: string;
	stateVectorBase64: string;
	updateSha256: string;
	stateVectorSha256: string;
	capturedAt: string;
	capturedBy: string;
	promptDigest: string;
	referenceDigests: readonly string[];
}

export class RevisionSnapshotError extends Error {
	constructor(
		readonly code:
			| 'revision_snapshot_invalid'
			| 'revision_snapshot_digest_mismatch'
			| 'revision_snapshot_project_mismatch',
		message: string
	) {
		super(message);
		this.name = 'RevisionSnapshotError';
	}
}

function bytesToBase64(bytes: Uint8Array): string {
	let binary = '';
	for (let offset = 0; offset < bytes.length; offset += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
	}
	return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
	try {
		return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
	} catch {
		throw new RevisionSnapshotError(
			'revision_snapshot_invalid',
			'Revision snapshot contains invalid base64'
		);
	}
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
	const exactBytes = new Uint8Array(bytes.byteLength);
	exactBytes.set(bytes);
	const digest = new Uint8Array(
		await globalThis.crypto.subtle.digest('SHA-256', exactBytes.buffer)
	);
	return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function initialiseMediaStudioCollaborationDocument(input: {
	doc: Y.Doc;
	roomId: string;
	projectId: string;
	tenantRef: string;
	createdAt: string;
}): void {
	const parsed = parseMediaStudioRoomId(input.roomId);
	if (parsed.projectId !== input.projectId || parsed.tenantRef !== input.tenantRef) {
		throw new RevisionSnapshotError(
			'revision_snapshot_project_mismatch',
			'Room identity does not match document metadata'
		);
	}
	input.doc.transact(() => {
		const meta = input.doc.getMap<string>(MEDIA_STUDIO_YJS_KEYS.meta);
		meta.set('schema', 'media-studio-collab-v1');
		meta.set('projectId', input.projectId);
		meta.set('tenantRef', input.tenantRef);
		meta.set('createdAt', input.createdAt);
		input.doc.getText(MEDIA_STUDIO_YJS_KEYS.brief);
		input.doc.getMap(MEDIA_STUDIO_YJS_KEYS.proposal);
		input.doc.getArray(MEDIA_STUDIO_YJS_KEYS.shots);
		input.doc.getMap(MEDIA_STUDIO_YJS_KEYS.candidateNotes);
	});
}

export async function captureAuthoritativeRevisionSnapshot(input: {
	doc: Y.Doc;
	roomId: string;
	revisionId: string;
	projectId: string;
	capturedAt: string;
	capturedBy: string;
	promptDigest: string;
	referenceDigests: readonly string[];
}): Promise<MediaStudioRevisionSnapshotV1> {
	const parsed = parseMediaStudioRoomId(input.roomId);
	if (parsed.projectId !== input.projectId) {
		throw new RevisionSnapshotError(
			'revision_snapshot_project_mismatch',
			'Room project does not match the requested revision project'
		);
	}
	if (
		!input.revisionId ||
		!input.capturedBy ||
		!input.promptDigest ||
		!Number.isFinite(Date.parse(input.capturedAt))
	) {
		throw new RevisionSnapshotError(
			'revision_snapshot_invalid',
			'Revision identity, actor, timestamp and prompt digest are required'
		);
	}

	const update = Y.encodeStateAsUpdate(input.doc);
	const stateVector = Y.encodeStateVector(input.doc);
	return {
		schema: 'media-studio-revision-snapshot/v1',
		roomId: input.roomId,
		revisionId: input.revisionId,
		projectId: input.projectId,
		yjsUpdateBase64: bytesToBase64(update),
		stateVectorBase64: bytesToBase64(stateVector),
		updateSha256: await sha256Hex(update),
		stateVectorSha256: await sha256Hex(stateVector),
		capturedAt: input.capturedAt,
		capturedBy: input.capturedBy,
		promptDigest: input.promptDigest,
		referenceDigests: [...input.referenceDigests]
	};
}

export async function restoreAuthoritativeRevisionSnapshot(
	snapshot: MediaStudioRevisionSnapshotV1
): Promise<Y.Doc> {
	if (snapshot.schema !== 'media-studio-revision-snapshot/v1') {
		throw new RevisionSnapshotError(
			'revision_snapshot_invalid',
			'Revision snapshot schema is unsupported'
		);
	}
	const parsed = parseMediaStudioRoomId(snapshot.roomId);
	if (parsed.projectId !== snapshot.projectId) {
		throw new RevisionSnapshotError(
			'revision_snapshot_project_mismatch',
			'Room project does not match revision snapshot project'
		);
	}
	const update = base64ToBytes(snapshot.yjsUpdateBase64);
	const stateVector = base64ToBytes(snapshot.stateVectorBase64);
	const [updateDigest, stateVectorDigest] = await Promise.all([
		sha256Hex(update),
		sha256Hex(stateVector)
	]);
	if (updateDigest !== snapshot.updateSha256 || stateVectorDigest !== snapshot.stateVectorSha256) {
		throw new RevisionSnapshotError(
			'revision_snapshot_digest_mismatch',
			'Revision snapshot digest verification failed'
		);
	}

	const doc = new Y.Doc();
	Y.applyUpdate(doc, update);
	const restoredStateVectorDigest = await sha256Hex(Y.encodeStateVector(doc));
	if (restoredStateVectorDigest !== snapshot.stateVectorSha256) {
		doc.destroy();
		throw new RevisionSnapshotError(
			'revision_snapshot_digest_mismatch',
			'Restored Yjs state vector does not match the captured revision'
		);
	}
	return doc;
}
