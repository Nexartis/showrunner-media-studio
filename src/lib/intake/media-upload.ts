// SPDX-License-Identifier: MIT

/** Only these handlers consume raw file bytes incrementally. DJ imports also accept JSON paths. */
export function isStreamingMediaUpload(pathname: string, request: Request): boolean {
	if (request.method !== 'POST') return false;
	if (pathname === '/api/local/intake/source/stream') return true;
	const type = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
	return (
		type !== 'application/json' &&
		[
			'/api/local/dj-mix/import',
			'/api/local/dj-mix/assets',
			'/api/local/dj-mix/audio-assets'
		].includes(pathname)
	);
}
