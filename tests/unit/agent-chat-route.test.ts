// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';
import { POST } from '../../src/routes/api/agent/chat/+server';

describe('agent chat route', () => {
	it('handles broadcast prime directive and returns action', async () => {
		const request = new Request('http://localhost/api/agent/chat', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ message: 'Apply broadcast prime' })
		});
		const response = await POST({ request } as any);
		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.ok).toBe(true);
		expect(data.action?.type).toBe('apply_smart_mix');
		expect(data.action?.payload?.mode).toBe('broadcast-prime');
		expect(data.receiptId).toMatch(/^rc-/);
		expect(data.toolCall?.name).toBe('apply_smart_mix');
	});

	it('handles shuffle directive', async () => {
		const request = new Request('http://localhost/api/agent/chat', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ message: 'Shuffle clips' })
		});
		const response = await POST({ request } as any);
		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.ok).toBe(true);
		expect(data.action?.type).toBe('shuffle_clips');
	});

	it('handles ducking directive with parsed attenuation dB', async () => {
		const request = new Request('http://localhost/api/agent/chat', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ message: 'Set voiceover ducking to -18dB' })
		});
		const response = await POST({ request } as any);
		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.ok).toBe(true);
		expect(data.action?.type).toBe('set_audio_ducking');
		expect(data.action?.payload?.duckingAmountDb).toBe(-18);
		expect(data.toolCall?.name).toBe('configure_audio_ducking');
	});

	it('handles loudness normalization directive', async () => {
		const request = new Request('http://localhost/api/agent/chat', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ message: 'Enable EBU R128 loudness normalization' })
		});
		const response = await POST({ request } as any);
		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.ok).toBe(true);
		expect(data.action?.type).toBe('set_loudness_normalize');
		expect(data.action?.payload?.enabled).toBe(true);
	});

	it('handles transition directive with specific type', async () => {
		const request = new Request('http://localhost/api/agent/chat', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ message: 'Set circlecrop transitions' })
		});
		const response = await POST({ request } as any);
		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.ok).toBe(true);
		expect(data.action?.type).toBe('set_transition');
		expect(data.action?.payload?.transitionType).toBe('circlecrop');
	});

	it('handles select clip directive', async () => {
		const request = new Request('http://localhost/api/agent/chat', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ message: 'Select clip 3' })
		});
		const response = await POST({ request } as any);
		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.ok).toBe(true);
		expect(data.action?.type).toBe('select_clip');
		expect(data.action?.payload?.clipIndex).toBe(2);
	});

	it('handles 9:16 vertical shorts overlay directive', async () => {
		const request = new Request('http://localhost/api/agent/chat', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ message: 'Toggle 9:16 vertical shorts guide' })
		});
		const response = await POST({ request } as any);
		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.ok).toBe(true);
		expect(data.action?.type).toBe('toggle_vertical_guide');
	});

	it('handles playback transport directives', async () => {
		const requestPlay = new Request('http://localhost/api/agent/chat', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ message: 'play' })
		});
		const resPlay = await POST({ request: requestPlay } as any);
		const dataPlay = await resPlay.json();
		expect(dataPlay.action?.type).toBe('playback_play');

		const requestPause = new Request('http://localhost/api/agent/chat', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ message: 'pause' })
		});
		const resPause = await POST({ request: requestPause } as any);
		const dataPause = await resPause.json();
		expect(dataPause.action?.type).toBe('playback_pause');

		const requestRewind = new Request('http://localhost/api/agent/chat', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ message: 'rewind to beginning' })
		});
		const resRewind = await POST({ request: requestRewind } as any);
		const dataRewind = await resRewind.json();
		expect(dataRewind.action?.type).toBe('playback_seek');
		expect(dataRewind.action?.payload?.time).toBe(0);
	});

	it('handles render master directive with ProRes encoder', async () => {
		const request = new Request('http://localhost/api/agent/chat', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ message: 'Render master now via ProRes' })
		});
		const response = await POST({ request } as any);
		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.ok).toBe(true);
		expect(data.action?.type).toBe('render_master');
		expect(data.action?.payload?.encoder).toBe('prores');
		expect(data.toolCall?.name).toBe('media_compilation_render');
	});

	it('returns interactive picker for ambiguous or greeting message', async () => {
		const request = new Request('http://localhost/api/agent/chat', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ message: 'Hello, what can you do?' })
		});
		const response = await POST({ request } as any);
		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.ok).toBe(true);
		expect(data.picker).toBeDefined();
		expect(data.picker.options.length).toBeGreaterThan(0);
	});

	it('handles showrunner 1-click package directive and returns KYM identity and Doors links', async () => {
		const request = new Request('http://localhost/api/agent/chat', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ message: 'Run 1-click package in broadcast prime mode' })
		});
		const response = await POST({ request } as any);
		expect(response.status).toBe(200);
		expect(response.headers.get('x-kym-agent-id')).toBe('kym:agent:aimvs-showrunner-director:v1');
		expect(response.headers.get('x-kym-agent-role')).toBe('showrunner_master_director');
		expect(response.headers.get('x-ozzydev-door-receipt')).toMatch(/^https:\/\/product\.nexartis\.com\/receipts\/rc-/);

		const data = await response.json();
		expect(data.ok).toBe(true);
		expect(data.action?.type).toBe('showrunner_one_click_package');
		expect(data.action?.payload?.smartMixMode).toBe('broadcast-prime');
		expect(data.toolCall?.name).toBe('showrunner_one_click_package');
		expect(data.kymIdentity?.agentId).toBe('kym:agent:aimvs-showrunner-director:v1');
		expect(data.doors?.showrunnerPortal).toBe('/studio/showrunner');
	});

	it('handles showrunner auto-assign and split sheet directives', async () => {
		// Team auto-distribute
		const reqTeam = new Request('http://localhost/api/agent/chat', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ message: 'Auto-distribute workload across team' })
		});
		const resTeam = await POST({ request: reqTeam } as any);
		const dataTeam = await resTeam.json();
		expect(dataTeam.ok).toBe(true);
		expect(dataTeam.action?.type).toBe('showrunner_team_distribute');

		// Split sheets
		const reqSplits = new Request('http://localhost/api/agent/chat', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ message: 'Rebalance split sheets' })
		});
		const resSplits = await POST({ request: reqSplits } as any);
		const dataSplits = await resSplits.json();
		expect(dataSplits.ok).toBe(true);
		expect(dataSplits.action?.type).toBe('showrunner_compute_splitsheet');
	});

	it('handles roadmap station navigation directive', async () => {
		const request = new Request('http://localhost/api/agent/chat', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ message: 'Open roadmap review board' })
		});
		const response = await POST({ request } as any);
		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.ok).toBe(true);
		expect(data.action?.type).toBe('navigate_station');
		expect(data.action?.payload?.station).toBe('roadmap');
		expect(data.layer1).toBeDefined();
		expect(data.layer2?.action).toBe('navigate_station');
		expect(data.layer3?.receiptId).toMatch(/^rc-/);
	});

	it('handles clip studio station navigation directive', async () => {
		const request = new Request('http://localhost/api/agent/chat', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ message: 'Open clip studio generator' })
		});
		const response = await POST({ request } as any);
		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.ok).toBe(true);
		expect(data.action?.type).toBe('navigate_station');
		expect(data.action?.payload?.station).toBe('studio');
	});

	it('handles command hub station navigation directive', async () => {
		const request = new Request('http://localhost/api/agent/chat', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ message: 'Open submissions portal' })
		});
		const response = await POST({ request } as any);
		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.ok).toBe(true);
		expect(data.action?.type).toBe('navigate_station');
		expect(data.action?.payload?.station).toBe('command');
	});

	it('handles vertical 9:16 aspect reframe directive', async () => {
		const request = new Request('http://localhost/api/agent/chat', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ message: 'Reframe aspect ratio to vertical 9:16' })
		});
		const response = await POST({ request } as any);
		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.ok).toBe(true);
		expect(data.action?.type).toBe('set_aspect_ratio');
		expect(data.action?.payload?.aspect).toBe('9:16');
	});

	it('handles premiere badge toggle directive', async () => {
		const request = new Request('http://localhost/api/agent/chat', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ message: 'Toggle premiere badge on this clip' })
		});
		const response = await POST({ request } as any);
		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.ok).toBe(true);
		expect(data.action?.type).toBe('toggle_premiere_badge');
	});
});
