// SPDX-License-Identifier: MIT
export const MAX_REFERENCE_IMAGE_BYTES = 20_000_000;
export const MAX_REFERENCE_IMAGES_PER_PROJECT = 30;

export interface ReferenceImageInspection {
	mediaType: 'image/png' | 'image/jpeg';
	width: number;
	height: number;
}

export class ReferenceImageError extends Error {
	constructor(
		readonly errorClass: string,
		message: string
	) {
		super(message);
		this.name = 'ReferenceImageError';
	}
}

export function inspectReferenceImage(
	bytes: Uint8Array,
	declaredMediaType: string
): ReferenceImageInspection {
	if (bytes.byteLength === 0 || bytes.byteLength > MAX_REFERENCE_IMAGE_BYTES) {
		throw new ReferenceImageError(
			'reference_image_size_invalid',
			'Reference image must be smaller than 20 MB'
		);
	}
	let inspection: ReferenceImageInspection;
	if (isPng(bytes)) inspection = inspectPng(bytes);
	else if (isJpeg(bytes)) inspection = inspectJpeg(bytes);
	else {
		throw new ReferenceImageError(
			'reference_image_type_invalid',
			'Only decoded PNG and JPEG reference images are supported'
		);
	}
	if (inspection.mediaType !== declaredMediaType) {
		throw new ReferenceImageError(
			'reference_image_type_mismatch',
			'The selected file type does not match its image bytes'
		);
	}
	const ratio = inspection.width / inspection.height;
	if (
		inspection.width < 300 ||
		inspection.width > 6000 ||
		inspection.height < 300 ||
		inspection.height > 6000 ||
		ratio < 0.4 ||
		ratio > 2.5
	) {
		throw new ReferenceImageError(
			'reference_image_dimensions_invalid',
			'Reference image must be 300–6000px per side with an aspect ratio from 0.4 to 2.5'
		);
	}
	return inspection;
}

function isPng(bytes: Uint8Array): boolean {
	const signature = [137, 80, 78, 71, 13, 10, 26, 10];
	return signature.every((byte, index) => bytes[index] === byte);
}

function inspectPng(bytes: Uint8Array): ReferenceImageInspection {
	if (bytes.byteLength < 45) throw invalidImage();
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (view.getUint32(8) !== 13 || ascii(bytes, 12, 4) !== 'IHDR') throw invalidImage();
	const width = view.getUint32(16);
	const height = view.getUint32(20);
	let offset = 8;
	let ended = false;
	while (offset + 12 <= bytes.byteLength) {
		const length = view.getUint32(offset);
		const next = offset + 12 + length;
		if (next > bytes.byteLength) throw invalidImage();
		const type = ascii(bytes, offset + 4, 4);
		offset = next;
		if (type === 'IEND') {
			ended = length === 0 && offset === bytes.byteLength;
			break;
		}
	}
	if (!ended) throw invalidImage();
	return { mediaType: 'image/png', width, height };
}

function isJpeg(bytes: Uint8Array): boolean {
	return bytes[0] === 0xff && bytes[1] === 0xd8;
}

function inspectJpeg(bytes: Uint8Array): ReferenceImageInspection {
	if (bytes.byteLength < 12 || bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) throw invalidImage();
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let offset = 2;
	let width = 0;
	let height = 0;
	while (offset + 4 < bytes.byteLength - 2) {
		if (bytes[offset] !== 0xff) {
			offset += 1;
			continue;
		}
		while (bytes[offset] === 0xff) offset += 1;
		const marker = bytes[offset++];
		if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) continue;
		if (offset + 2 > bytes.byteLength) throw invalidImage();
		const length = view.getUint16(offset);
		if (length < 2 || offset + length > bytes.byteLength) throw invalidImage();
		if (isStartOfFrame(marker)) {
			if (length < 7) throw invalidImage();
			height = view.getUint16(offset + 3);
			width = view.getUint16(offset + 5);
			break;
		}
		offset += length;
	}
	if (!width || !height) throw invalidImage();
	return { mediaType: 'image/jpeg', width, height };
}

function isStartOfFrame(marker: number): boolean {
	return [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(
		marker
	);
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
	return String.fromCharCode(...bytes.subarray(offset, offset + length));
}

function invalidImage(): ReferenceImageError {
	return new ReferenceImageError(
		'reference_image_invalid',
		'The selected image is truncated or cannot be decoded safely'
	);
}
