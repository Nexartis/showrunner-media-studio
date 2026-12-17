// SPDX-License-Identifier: MIT
import { basename } from 'node:path';
import { parseDeclaration, saveDeclaration } from '$lib/server/intake/creator-declaration';
import type { RequestHandler } from './$types';

import { authorizeResolvedPlatformAction, platformGuardResponse } from '$lib/auth/platform-guards';
import * as env from '$app/env/private';
import { apiError, apiOk } from '$lib/server/api-response';
import { resolveIncomingRoot } from '$lib/server/branding-service';
import { resolveMediaRoots } from '$lib/server/media-boundary';
import {
	admitSourceMediaToIncoming,
	SourceMediaError,
	sourceStreamSubmissionDigest
} from '$lib/server/intake/source-media-node';
import {
	classifiedFilesystemRefusal,
	classifiedSourceMediaRefusal
} from '$lib/server/local-request-guard';
import { isResponse, requireLocalControlPlane } from '../../../_control-plane';

const SHA256_HEX = /^[a-f0-9]{64}$/u;

function requestId(): string {
	return crypto.randomUUID();
}

function readStream(stream: ReadableStream<Uint8Array>): AsyncIterable<Uint8Array> {
	return {
		async *[Symbol.asyncIterator]() {
			const reader = stream.getReader();
			try {
				for (;;) {
					const { done, value } = await reader.read();
					if (done) return;
					if (value && value.byteLength > 0) yield value;
				}
			} finally {
				reader.releaseLock();
			}
		}
	};
}

export const POST: RequestHandler = async (event) => {
	const id = requestId();
	try {
		const context = requireLocalControlPlane(event);
		if (isResponse(context)) return context;
		const sourceFileName = (event.request.headers.get('x-source-file-name') ?? '').trim();
		if (!sourceFileName) throw new Error('source_media_file_name_invalid');
		const declaredSha256 = (event.request.headers.get('x-source-sha256') ?? '').trim();
		if (!SHA256_HEX.test(declaredSha256)) throw new Error('source_media_digest_invalid');
		const declaration = parseDeclaration(event.request.headers.get('x-creator-declaration'));
		const body = event.request.body;
		if (!body) throw new Error('source_media_request_invalid');
		const contentLength = event.request.headers.get('content-length');
		let advertisedByteLength: number | undefined;
		if (contentLength !== null) {
			const parsedLength = Number(contentLength);
			if (!Number.isSafeInteger(parsedLength) || parsedLength <= 0) {
				throw new Error('source_media_size_invalid');
			}
			advertisedByteLength = parsedLength;
		}
		// Authority binds the declared name, advertised length and content digest
		// BEFORE the stream is consumed, so a denied upload writes zero bytes.
		const submissionDigest = await sourceStreamSubmissionDigest({
			fileName: sourceFileName,
			...(advertisedByteLength === undefined ? {} : { advertisedByteLength }),
			declaration,
			sha256: declaredSha256
		});
		await authorizeResolvedPlatformAction({
			actor: event.locals.user,
			resolver: event.locals.platformServices?.authority,
			action: 'media-studio.ingest-source',
			riskClasses: ['sensitive', 'egress'],
			resource: { kind: 'media-source-sha256', digest: submissionDigest }
		});
		const sourceMedia = await context.store.custodyRemoteSourceMedia({
			chunks: readStream(body),
			sourceFileName,
			...(advertisedByteLength === undefined ? {} : { advertisedByteLength }),
			expectedSha256: declaredSha256
		});
		// Custody already verified the declared digest; this is the explicit
		// post-custody binding of the produced bytes to the authorized ones.
		if (
			sourceMedia.sourceSha256 !== declaredSha256 ||
			(advertisedByteLength !== undefined &&
				sourceMedia.sourceByteLength !== advertisedByteLength)
		) {
			throw new SourceMediaError(
				'source_media_changed_after_authorization',
				409,
				'Custody produced bytes that do not match the digest authority evaluated'
			);
		}
		const incoming = admitSourceMediaToIncoming({
			sourceMedia,
			incomingRoot: resolveIncomingRoot(
				resolveMediaRoots({
					...env,
					MEDIA_STUDIO_ARTIFACT_ROOT: context.store.artifactRoot,
					MEDIA_STUDIO_SOURCE_ROOTS_JSON: JSON.stringify(context.store.sourceRoots),
					...(event.platform?.env ?? {})
				})
			)
		});
		const creditStatus = declaration && incoming.incomingPath
			? saveDeclaration(incoming.incomingPath, declaredSha256, declaration)
			: undefined;
		return apiOk(
			{
				...sourceMedia,
				...(creditStatus ? { creditStatus } : {}),
				...(creditStatus === 'declared' && declaration && incoming.incomingPath ? {
					uploadPlan: {
						kind: 'creator_video',
						localPath: basename(incoming.incomingPath),
						expectedSha256: declaredSha256,
						title: declaration.title,
						genre: declaration.genre,
						creatorName: declaration.creatorName,
						creatorEmail: declaration.creatorEmail,
						dryRun: true
					}
				} : {}),
				incomingPath: incoming.incomingPath,
				brandingReady: incoming.brandingReady,
				...(incoming.brandingErrorClass
					? {
							brandingErrorClass: incoming.brandingErrorClass,
							brandingErrorMessage: incoming.brandingErrorMessage
						}
					: {})
			},
			id,
			{ status: 201 }
		);
	} catch (error) {
		if (error instanceof Error && error.message === 'source_media_creator_declaration_invalid') {
			return apiError(error.message, 'Check the creator name, email, DID, title and genre before admission.', id, 400);
		}
		if (error instanceof SyntaxError) {
			return apiError(
				'source_media_request_invalid',
				'Source intake metadata is malformed.',
				id,
				400
			);
		}
		const classified = classifiedSourceMediaRefusal(error);
		if (classified) {
			return apiError(classified.errorClass, classified.message, id, classified.status);
		}
		if (error instanceof Error && error.message.startsWith('source_media_')) {
			return apiError(
				error.message,
				'Streamed source media was refused before custody completed.',
				id,
				400
			);
		}
		const fsError = classifiedFilesystemRefusal(error);
		if (fsError) {
			return apiError(
				fsError.errorClass,
				'Streamed source media could not be written to custody.',
				id,
				fsError.status
			);
		}
		return platformGuardResponse(error);
	}
};
