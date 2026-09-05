import type { Handle } from '@sveltejs/kit';
import {
	createSentinelHandle,
	setSessionCookies,
	clearAuthCookies,
	COOKIE_NAMES,
	COOKIE_OPTIONS,
	type SentinelHandleOptions
} from '@nexartis/sentinel-sdk/sveltekit';

export { createSentinelHandle, setSessionCookies, clearAuthCookies, COOKIE_NAMES, COOKIE_OPTIONS };
export type { SentinelHandleOptions };

export function createAuthHandle(options?: SentinelHandleOptions): Handle {
	return createSentinelHandle(options);
}
