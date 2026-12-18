// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from 'vitest';
import { externalDriveCredits } from '$lib/server/show-compiler/external-drive';
import { POST } from '../../src/routes/api/mcp/+server';

const touchAgent = vi.hoisted(() => vi.fn());
vi.mock('../../src/routes/api/local/_control-plane', () => ({
	requireLocalControlPlane: () => ({})
}));
vi.mock('$lib/server/agent-os/action-registry', () => ({}));
vi.mock('$lib/server/agent-os/session-hub', () => ({ getAgentOsHub: () => ({ touchAgent }) }));
vi.mock('$lib/server/agent-os/oauth-store', () => ({
	verifyAnyAgentOsToken: () => ({ ok: true, agentId: 'desktop-test' })
}));

describe('desktop MCP and external media', () => {
	it('responds to ping with EmptyResult and records activity', async () => {
		const url = new URL('http://127.0.0.1:5180/api/mcp');
		const request = new Request(url, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'ping' })
		});
		const response = await POST({ request, url } as Parameters<typeof POST>[0]);
		expect(await response.json()).toEqual({ jsonrpc: '2.0', id: 0, result: {} });
		expect(touchAgent).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'desktop-test' }));
	});

	it('reads embedded credits independently of an opaque storage filename', () => {
		expect(
			externalDriveCredits('did_abc__video.mp4', 'Intake', {
				ARTIST: 'Band A',
				title: ' Moon\nLight '
			})
		).toEqual({ artist: 'Band A', title: 'Moon Light', allowCreatorLookup: false });
	});

	it('retains the filename fallback for empty, oversized and malformed tags', () => {
		for (const tags of [
			undefined,
			{ title: ' ', artist: null },
			{ title: 'a'.repeat(241), artist: 7 }
		]) {
			expect(externalDriveCredits('Group - Sky.mp4', 'Intake', tags)).toEqual({
				title: 'Sky',
				artist: 'Group',
				allowCreatorLookup: true
			});
		}
	});

	it('keeps the original creator lookup when the filename agrees', () => {
		expect(externalDriveCredits('Group - Sky.mp4', 'Intake', { artist: 'GROUP' })).toEqual({
			title: 'Sky',
			artist: 'GROUP',
			allowCreatorLookup: true
		});
	});
});
