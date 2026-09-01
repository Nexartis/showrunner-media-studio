import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionStatus, KrakenRoom, UserPresence } from '@nexartis/kraken-sdk/core';
import * as Y from 'yjs';

import {
	StudioCollaborationController,
	StudioProposalDocument,
	buildMediaStudioRoomId
} from '$lib/collaboration';

afterEach(() => vi.unstubAllGlobals());

function fakeRoom() {
	const doc = new Y.Doc();
	const statusListeners = new Set<(status: ConnectionStatus) => void>();
	const room = {
		doc,
		provider: { awareness: {} },
		roomId: buildMediaStudioRoomId('aimvc', 'channel-bumper-001'),
		getText: (name: string) => doc.getText(name),
		getMap: <T = unknown>(name: string) => doc.getMap<T>(name),
		getArray: <T = unknown>(name: string) => doc.getArray<T>(name),
		setPresence: () => undefined,
		getPresences: () => new Map<number, UserPresence>(),
		onPresenceChange: () => undefined,
		onStatusChange: (listener: (status: ConnectionStatus) => void) => {
			statusListeners.add(listener);
			return () => statusListeners.delete(listener);
		},
		destroy: () => doc.destroy()
	} as unknown as KrakenRoom;
	return {
		room,
		emitStatus(status: ConnectionStatus) {
			for (const listener of statusListeners) listener(status);
		}
	};
}

describe('Studio proposal collaboration', () => {
	it('converges two offline clients and flags an overlapping proposal edit', () => {
		const first = new StudioProposalDocument({ prompt: 'Base prompt', storyboard: 'Base board' });
		const second = new StudioProposalDocument({ prompt: '', storyboard: '' });
		second.applyRemoteUpdate(first.encodeUpdate());
		first.setConnected(false);
		second.setConnected(false);
		first.set('prompt', 'First offline direction');
		second.set('prompt', 'Second offline direction');
		second.set('storyboard', 'Second client timing board');

		const firstUpdate = first.encodeUpdate(second.encodeStateVector());
		const secondUpdate = second.encodeUpdate(first.encodeStateVector());
		first.applyRemoteUpdate(secondUpdate);
		second.applyRemoteUpdate(firstUpdate);
		first.setConnected(true);
		second.setConnected(true);

		expect(first.snapshot).toEqual(second.snapshot);
		expect(first.snapshot.storyboard).toBe('Second client timing board');
		expect(first.conflicts).toContain('prompt');
		expect(second.conflicts).toContain('prompt');
		first.destroy();
		second.destroy();
	});

	it('keeps the collaborative document limited to proposal fields', () => {
		const proposal = new StudioProposalDocument({ prompt: 'Prompt', storyboard: 'Board' });
		expect([...proposal.doc.share.keys()]).toEqual(['media-studio/proposal']);
		expect(() => proposal.set('approval' as unknown as 'prompt', 'approved')).toThrowError(
			'collaboration_field_forbidden'
		);
		expect(proposal.snapshot).toEqual({ prompt: 'Prompt', storyboard: 'Board' });
		proposal.destroy();
	});

	it('surfaces token revocation without creating a room or losing local edits', async () => {
		const roomFactory = vi.fn();
		const controller = new StudioCollaborationController({
			projectId: 'channel-bumper-001',
			initial: { prompt: 'Local prompt', storyboard: 'Local board' },
			fetcher: vi.fn(async () =>
				Response.json({ ok: false, error_class: 'sentinel_session_required' }, { status: 403 })
			) as typeof fetch,
			roomFactory
		});
		controller.proposal.set('prompt', 'Offline edit survives');
		await controller.open();

		expect(controller.state.status).toBe('revoked');
		expect(controller.proposal.snapshot.prompt).toBe('Offline edit survives');
		expect(roomFactory).not.toHaveBeenCalled();
		controller.destroy();
	});

	it('constructs safely without browser fetch and enters an explicit offline state', async () => {
		vi.stubGlobal('fetch', undefined);
		const controller = new StudioCollaborationController({
			projectId: 'channel-bumper-001',
			initial: { prompt: 'Local prompt', storyboard: 'Local board' }
		});

		await controller.open();
		expect(controller.state.status).toBe('offline');
		expect(controller.proposal.snapshot.prompt).toBe('Local prompt');
		controller.destroy();
	});

	it('treats missing Kraken credentials as an explicit blocker and connects when configured', async () => {
		const blocked = new StudioCollaborationController({
			projectId: 'channel-bumper-001',
			initial: { prompt: 'Prompt', storyboard: 'Board' },
			fetcher: vi.fn(async () =>
				Response.json(
					{ ok: false, error_class: 'kraken_unconfigured', message: 'KRAKEN_TOKEN is required' },
					{ status: 503 }
				)
			) as typeof fetch
		});
		await blocked.open();
		expect(blocked.state).toMatchObject({
			status: 'blocked',
			detail: 'KRAKEN_TOKEN is required'
		});
		blocked.destroy();

		const fake = fakeRoom();
		const connected = new StudioCollaborationController({
			projectId: 'channel-bumper-001',
			initial: { prompt: 'Prompt', storyboard: 'Board' },
			fetcher: vi.fn(async () =>
				Response.json({
					token: 'room-token',
					url: 'wss://kraken.test',
					roomId: buildMediaStudioRoomId('aimvc', 'channel-bumper-001')
				})
			) as typeof fetch,
			roomFactory: () => fake.room
		});
		await connected.open();
		fake.emitStatus('connected');
		expect(connected.state.status).toBe('connected');
		connected.destroy();
	});
});
