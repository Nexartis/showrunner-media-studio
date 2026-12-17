// SPDX-License-Identifier: MIT
const ROOM_SEGMENT = /^[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?$/;
const ROOM_PREFIX = 'media-studio:project:';

export class KrakenRoomContractError extends Error {
	constructor(
		readonly code: 'kraken_room_segment_invalid' | 'kraken_room_invalid',
		message: string
	) {
		super(message);
		this.name = 'KrakenRoomContractError';
	}
}

function assertRoomSegment(label: string, value: string): void {
	if (!ROOM_SEGMENT.test(value)) {
		throw new KrakenRoomContractError(
			'kraken_room_segment_invalid',
			`${label} must be a canonical lower-case identifier`
		);
	}
}

export function buildMediaStudioRoomId(tenantRef: string, projectId: string): string {
	assertRoomSegment('tenantRef', tenantRef);
	assertRoomSegment('projectId', projectId);
	return `${ROOM_PREFIX}${tenantRef}:${projectId}`;
}

export function parseMediaStudioRoomId(roomId: string): {
	tenantRef: string;
	projectId: string;
} {
	if (!roomId.startsWith(ROOM_PREFIX)) {
		throw new KrakenRoomContractError('kraken_room_invalid', 'Kraken room prefix is invalid');
	}
	const segments = roomId.slice(ROOM_PREFIX.length).split(':');
	if (segments.length !== 2) {
		throw new KrakenRoomContractError('kraken_room_invalid', 'Kraken room shape is invalid');
	}
	const [tenantRef = '', projectId = ''] = segments;
	assertRoomSegment('tenantRef', tenantRef);
	assertRoomSegment('projectId', projectId);
	return { tenantRef, projectId };
}
