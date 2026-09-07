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
});
