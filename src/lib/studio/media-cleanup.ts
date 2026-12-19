// SPDX-License-Identifier: MIT

function pauseMedia(el: HTMLMediaElement): void {
	try {
		el.pause();
	} catch {
		// A detached or synthetic element must not interrupt cleanup of other players.
	}
}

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
	pauseMedia(el);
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
 * Pause before navigation. A page restored from the back/forward cache reuses
 * its DOM, so keep its media sources and mute settings intact.
 */
export function pauseAllDocumentMedia(
	root: ParentNode | null = typeof document !== 'undefined' ? document : null,
	pageHide?: Pick<PageTransitionEvent, 'persisted'>
): void {
	if (!root) return;
	for (const el of root.querySelectorAll<HTMLMediaElement>('video, audio')) {
		if (pageHide?.persisted) pauseMedia(el);
		else pauseAndReleaseMedia(el);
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
