// SPDX-License-Identifier: MIT

/**
 * Synchronously pause and release an `HTMLMediaElement`'s underlying decoder.
 *
 * macOS WKWebView can keep playing audio from a detached `<video>` or `<audio>`
 * node after a Svelte `{#if}` or `{#key}` transition until garbage collection
 * or app quit. Pausing, muting, removing `src` (and `srcObject`), and calling
 * `load()` forces WebKit to tear down the active media pipeline immediately.
 */
export function pauseAndReleaseMedia(el: HTMLMediaElement | null | undefined): void {
	if (!el) return;
	try {
		el.pause();
	} catch {
		// Ignore environments without media playback (e.g. synthetic DOMs).
	}
	try {
		el.muted = true;
		el.removeAttribute('src');
		if ('srcObject' in el && el.srcObject !== null) {
			el.srcObject = null;
		}
		el.load();
	} catch {
		// Ignore detachment/load errors while tearing down a media node.
	}
}

/**
 * Pause and release every `<video>` and `<audio>` element inside `root`.
 * Call synchronously before station or tab transitions so WebKit stops
 * playback while each element is still connected to the document.
 */
export function pauseAllDocumentMedia(
	root: ParentNode | null = typeof document !== 'undefined' ? document : null
): void {
	if (!root) return;
	for (const el of root.querySelectorAll<HTMLMediaElement>('video, audio')) {
		pauseAndReleaseMedia(el);
	}
}

/**
 * Svelte action that releases a media element's decoder when destroyed
 * (including `{#if}` hides, `{#key}` swaps, and component unmounts).
 */
export function releaseMediaOnDestroy(node: HTMLMediaElement): { destroy: () => void } {
	return {
		destroy() {
			pauseAndReleaseMedia(node);
		}
	};
}
