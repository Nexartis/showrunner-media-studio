// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';
import { POST } from '../../src/routes/api/agent/chat/+server';

function localEvent(request: Request) {
	return {
		request,
		url: new URL(request.url),
		platform: { env: { MEDIA_STUDIO_RUNTIME: 'local', ENVIRONMENT: 'local' } },
		locals: {
			user: { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['owner'] },
			tenantRef: 'local-musicvideoshow',
			platformServices: { localControlPlane: {} }
		}
	} as never;
}

async function directive(message: string) {
	const request = new Request('http://localhost/api/agent/chat', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ message })
	});
	return (await POST(localEvent(request))).json();
}
describe('operator-owned export and AgentOS draft controls', () => {
	it.each([
		'Do not render or export anything; show available editing capabilities only.',
		"Don't export",
		'Never publish this draft',
		'Show capabilities for broadcast editing',
		'How do I export?',
		'Save nothing without approval'
	])('does not mutate for read-only or negative directive: %s', async (message) => {
		const result = await directive(message);
		expect(result.action).toBeNull();
		expect(result.toolCall).toBeNull();
		expect(result.receiptId).toBeUndefined();
		expect(result.doors.receipt).toBeUndefined();
	});
	it.each([
		'Render master now',
		'Export ProRes',
		'Run 1-click package in broadcast prime mode',
		'Publish master'
	])('requests operator review rather than exporting: %s', async (message) => {
		expect((await directive(message)).action.type).toBe('request_export_review');
	});
	it('routes real draft list, load and revision-checked save requests', async () => {
		expect((await directive('List saved drafts')).action.type).toBe('list_compilation_drafts');
		expect((await directive('Load draft 3')).action).toEqual({
			type: 'load_compilation_draft',
			payload: { draftIndex: 2 }
		});
		expect((await directive('Save draft')).action.type).toBe('save_compilation_draft');
	});
	it('does not claim a proposed action executed or fabricate a receipt door', async () => {
		const data = await directive('Select clip 2');
		expect(data.toolCall.status).toBe('proposed');
		expect(data.layer3.receiptId).toBeUndefined();
		expect(data.reply).toContain('no server-side tool execution');
	});
});
