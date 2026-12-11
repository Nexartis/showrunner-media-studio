// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';
import { validLocalRequest } from './hooks.server';

function event(url: string, init?: RequestInit) {
	return {
		url: new URL(url),
		request: new Request(url, init)
	} as Parameters<typeof validLocalRequest>[0];
}

describe('local sidecar request boundary', () => {
	it('rejects non-loopback hosts', () => {
		expect(validLocalRequest(event('http://192.0.2.20:5176/'))).toBe(false);
	});

	it('rejects cross-site mutations', () => {
		expect(
			validLocalRequest(
				event('http://127.0.0.1:5176/api/approvals', {
					method: 'POST',
					headers: { origin: 'https://attacker.example', 'sec-fetch-site': 'cross-site' }
				})
			)
		).toBe(false);
	});

	it('allows same-origin loopback mutations', () => {
		expect(
			validLocalRequest(
				event('http://127.0.0.1:5176/api/approvals', {
					method: 'POST',
					headers: { origin: 'http://127.0.0.1:5176', 'sec-fetch-site': 'same-origin' }
				})
			)
		).toBe(true);
	});

	it('requires an origin or same-origin fetch metadata for mutating requests', () => {
		expect(
			validLocalRequest(event('http://127.0.0.1:5176/api/approvals', { method: 'POST' }))
		).toBe(false);
		expect(
			validLocalRequest(
				event('http://127.0.0.1:5176/api/approvals', {
					method: 'POST',
					headers: { 'sec-fetch-site': 'same-origin' }
				})
			)
		).toBe(true);
	});

	it('never prefix-matches a VS Code webview origin', () => {
		const uuidOrigin = 'vscode-webview://123e4567-e89b-12d3-a456-426614174000';
		expect(
			validLocalRequest(
				event('http://127.0.0.1:5176/api/approvals', {
					method: 'POST',
					headers: { origin: 'vscode-webview://attacker.example', 'sec-fetch-site': 'same-origin' }
				})
			)
		).toBe(false);
		expect(
			validLocalRequest(
				event('http://127.0.0.1:5176/api/approvals', {
					method: 'POST',
					headers: { origin: uuidOrigin, 'sec-fetch-site': 'same-origin' }
				})
			)
		).toBe(true);
		expect(
			validLocalRequest(
				event('http://127.0.0.1:5176/api/approvals', {
					method: 'POST',
					headers: { origin: uuidOrigin }
				})
			)
		).toBe(false);
	});

	it('refuses an origin with userinfo or a non-root path', () => {
		// `http://evil@127.0.0.1:5176` parses to the same `.origin` as the
		// loopback server, so it must be rejected on shape, not on origin alone.
		expect(
			validLocalRequest(
				event('http://127.0.0.1:5176/api/approvals', {
					method: 'POST',
					headers: { origin: 'http://evil@127.0.0.1:5176', 'sec-fetch-site': 'same-origin' }
				})
			)
		).toBe(false);
		expect(
			validLocalRequest(
				event('http://127.0.0.1:5176/api/approvals', {
					method: 'POST',
					headers: {
						origin: 'http://127.0.0.1:5176/evil',
						'sec-fetch-site': 'same-origin'
					}
				})
			)
		).toBe(false);
	});

	it('refuses a loopback origin on a different port', () => {
		expect(
			validLocalRequest(
				event('http://127.0.0.1:5176/api/approvals', {
					method: 'POST',
					headers: { origin: 'http://127.0.0.1:3000', 'sec-fetch-site': 'same-origin' }
				})
			)
		).toBe(false);
		expect(
			validLocalRequest(
				event('http://localhost:5176/api/approvals', {
					method: 'POST',
					headers: { origin: 'http://localhost:3000', 'sec-fetch-site': 'same-origin' }
				})
			)
		).toBe(false);
	});

	it('refuses a non-http loopback origin scheme', () => {
		expect(
			validLocalRequest(
				event('http://127.0.0.1:5176/api/approvals', {
					method: 'POST',
					headers: { origin: 'ftp://127.0.0.1:5176', 'sec-fetch-site': 'same-origin' }
				})
			)
		).toBe(false);
	});

	it('accepts only an explicitly configured webview origin', () => {
		const custom = 'vscode-webview://custom-host';
		expect(
			validLocalRequest(
				event('http://127.0.0.1:5176/api/approvals', {
					method: 'POST',
					headers: { origin: custom }
				}),
				{ MEDIA_STUDIO_WEBVIEW_ORIGINS: custom }
			)
		).toBe(true);
	});

	it('treats a configured webview allowlist as exclusive', () => {
		const allowed = 'vscode-webview://123e4567-e89b-12d3-a456-426614174000';
		const otherGuid = 'vscode-webview://123e4567-e89b-12d3-a456-426614174001';
		expect(
			validLocalRequest(
				event('http://127.0.0.1:5176/api/approvals', {
					method: 'POST',
					headers: { origin: otherGuid, 'sec-fetch-site': 'same-origin' }
				}),
				{ MEDIA_STUDIO_WEBVIEW_ORIGINS: allowed }
			)
		).toBe(false);
		expect(
			validLocalRequest(
				event('http://127.0.0.1:5176/api/approvals', {
					method: 'POST',
					headers: { origin: allowed, 'sec-fetch-site': 'same-origin' }
				}),
				{ MEDIA_STUDIO_WEBVIEW_ORIGINS: allowed }
			)
		).toBe(true);
	});

	it('leaves non-mutating reads open on loopback', () => {
		expect(validLocalRequest(event('http://127.0.0.1:5176/api/approvals'))).toBe(true);
	});
});
