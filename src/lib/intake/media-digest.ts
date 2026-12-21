// SPDX-License-Identifier: MIT
import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex } from '@noble/hashes/utils';

/** Bind the source to its pre-upload authorization without materializing a full file. */
export async function mediaSha256(file: Blob): Promise<string> {
	const digest = sha256.create();
	const reader = file.stream().getReader();
	let bytes = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			bytes += value.byteLength;
			digest.update(value);
		}
		if (bytes !== file.size) throw new Error('source_media_length_mismatch');
		return bytesToHex(digest.digest());
	} finally {
		reader.releaseLock();
	}
}
