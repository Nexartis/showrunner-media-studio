// SPDX-License-Identifier: MIT
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	dispatchConfiguredAgentBackend,
	getAgentBackendPublicView,
	saveAgentBackendConfig,
	testAgentBackendConnection
} from '../../src/lib/server/agent-os/agent-backend';
import { AgentOsSessionHub } from '../../src/lib/server/agent-os/session-hub';

describe('Co-Drive Grok connection', () => {
	let dir: string;
	const key = 'fixture-private-grok-key';
	const denied = {
		code: 'permission_denied',
		error: `Your newly created team doesn't have any credits or licenses yet. Private team: 12345. https://example.test/${key}`
	};

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'studio-grok-'));
		vi.stubEnv('MEDIA_STUDIO_AGENT_OS_DIR', dir);
		saveAgentBackendConfig({ provider: 'xai', xaiApiKey: key, xaiModel: 'grok-4' }, dir);
	});
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
		rmSync(dir, { recursive: true, force: true });
	});

	it('distinguishes configuration from verified access and reports the same denial in chat and Test Live', async () => {
		const view = getAgentBackendPublicView({}, dir);
		expect(view.statusNote).toContain('Test Live');
		expect(view.statusNote).not.toContain('ready');
		const mock = vi
			.fn<typeof fetch>()
			.mockImplementation(async () => Response.json(denied, { status: 403 }));
		vi.stubGlobal('fetch', mock);
		const hub = new AgentOsSessionHub(join(dir, 'agent-os.db'));
		try {
			const test = await testAgentBackendConnection({}, dir, mock);
			expect(test.ok).toBe(false);
			expect(test.error).toMatch(/403.*credits.*license.*console\.x\.ai/i);
			const chat = await dispatchConfiguredAgentBackend('Suggest an intro', {}, hub);
			expect(chat.entry?.sender).toBe('system');
			expect(chat.entry?.text).toBe(test.error);
			expect(JSON.stringify([chat, test, hub.getSnapshot().recentChat])).not.toMatch(
				/fixture-private|12345|example\.test/
			);
			expect(mock).toHaveBeenCalledTimes(2);
			for (const [url] of mock.mock.calls) expect(url).toBe('https://api.x.ai/v1/chat/completions');
		} finally {
			hub.close();
		}
	});

	it.each([
		[403, { error: { message: 'Insufficient credits' } }, /credits/i],
		[403, { error: 'Team does not have access to this model' }, /permissions/i],
		[403, { error: { message: 42 } }, /permissions/i],
		[403, null, /permissions/i],
		[401, { error: key }, /API key/i]
	] as const)('handles HTTP %i safely for %j', async (status, body, hint) => {
		const result = await testAgentBackendConnection({}, dir, async () =>
			body ? Response.json(body, { status }) : new Response('Forbidden', { status })
		);
		expect(result.ok).toBe(false);
		expect(result.error).toContain(String(status));
		expect(result.error).toMatch(hint);
		expect(result.error).not.toContain(key);
		if (hint.source === 'permissions') expect(result.error).not.toMatch(/credits/i);
	});

	it.each([422, 429, 500, 'network'] as const)(
		'keeps upstream details private on %s errors',
		async (status) => {
			const mock = vi.fn<typeof fetch>(async () => {
				if (status === 'network') throw new Error(denied.error);
				return Response.json({ error: { message: denied.error } }, { status });
			});
			vi.stubGlobal('fetch', mock);
			const hub = new AgentOsSessionHub(join(dir, 'agent-os.db'));
			try {
				const test = await testAgentBackendConnection({}, dir, mock);
				const chat = await dispatchConfiguredAgentBackend('Suggest an intro', {}, hub);
				expect(test.ok).toBe(false);
				expect(test.error).toContain('Grok request failed');
				if (status !== 'network') expect(test.error).toContain(String(status));
				expect(chat.entry?.text).toBe(test.error);
				expect(JSON.stringify([chat, test, hub.getSnapshot().recentChat])).not.toMatch(
					/fixture-private|12345|example\.test/
				);
			} finally {
				hub.close();
			}
		}
	);

	it.each([{}, { choices: [{ message: { content: '  ' } }] }])(
		'rejects an empty successful response',
		async (body) => {
			const result = await testAgentBackendConnection({}, dir, async () => Response.json(body));
			expect(result.ok).toBe(false);
			expect(result.replyPreview).toBeUndefined();
		}
	);

	it('accepts a real reply', async () => {
		const result = await testAgentBackendConnection({}, dir, async () =>
			Response.json({ choices: [{ message: { content: 'OK' } }] })
		);
		expect(result).toMatchObject({ ok: true, provider: 'xai', replyPreview: 'OK' });
	});
});
