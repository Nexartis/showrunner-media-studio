// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
	ConnectionStatus,
	KrakenRoom,
	UserPresence
} from '../../src/lib/collaboration/kraken-client';
import * as Y from 'yjs';

import {
	StudioCollaborationController,
	StudioProposalDocument,
	buildMediaStudioRoomId
} from '$lib/collaboration';

afterEach(() => vi.unstubAllGlobals());

function fakeRoom(options: { initiallySynced?: boolean } = {}) {
	const doc = new Y.Doc();
	const statusListeners = new Set<(status: ConnectionStatus) => void>();
	const syncListeners = new Set<(synced: boolean) => void>();
	const provider = {
		synced: options.initiallySynced ?? true,
		awareness: {},
		on(event: string, listener: (synced: boolean) => void) {
			if (event === 'sync') syncListeners.add(listener);
		},
		off(event: string, listener: (synced: boolean) => void) {
			if (event === 'sync') syncListeners.delete(listener);
		}
	};
	const room = {
		doc,
		provider,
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
		emitSync(synced: boolean) {
			provider.synced = synced;
			for (const listener of syncListeners) listener(synced);
		},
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
		second.set('durationSeconds', '30');
		second.set('advancedPromptEnabled', 'true');
		second.set('advancedPromptOverride', 'Exact shared Seedance request');

		const firstUpdate = first.encodeUpdate(second.encodeStateVector());
		const secondUpdate = second.encodeUpdate(first.encodeStateVector());
		first.applyRemoteUpdate(secondUpdate);
		second.applyRemoteUpdate(firstUpdate);
		first.setConnected(true);
		second.setConnected(true);

		expect(first.snapshot).toEqual(second.snapshot);
		expect(first.snapshot.storyboard).toBe('Second client timing board');
		expect(first.snapshot).toMatchObject({
			durationSeconds: '30',
			advancedPromptEnabled: 'true',
			advancedPromptOverride: 'Exact shared Seedance request'
		});
		expect(first.conflicts).toContain('prompt');
		expect(second.conflicts).toContain('prompt');
		first.destroy();
		second.destroy();
	});

	it('keeps the collaborative document limited to proposal fields', () => {
		const proposal = new StudioProposalDocument({ prompt: 'Prompt', storyboard: 'Board' });
		expect([...proposal.doc.share.keys()]).toEqual([
			'media-studio/proposal',
			'media-studio/references'
		]);
		expect(() => proposal.set('approval' as unknown as 'prompt', 'approved')).toThrowError(
			'collaboration_field_forbidden'
		);
		expect(proposal.snapshot).toMatchObject({
			prompt: 'Prompt',
			storyboard: 'Board',
			references: []
		});
		proposal.destroy();
	});

	it('converges distinct reference additions without allowing production decisions', () => {
		const first = new StudioProposalDocument({ prompt: 'Prompt', storyboard: 'Board' });
		const second = new StudioProposalDocument({ prompt: '', storyboard: '' });
		second.applyRemoteUpdate(first.encodeUpdate());
		const rights = {
			ownership: 'owned' as const,
			territory: 'worldwide' as const,
			trademarkCleared: true,
			likenessCleared: true,
			voiceCleared: true,
			providerDisclosureAllowed: true
		};
		first.setReference({
			id: 'ref-a',
			kind: 'image',
			use: 'character',
			name: 'A',
			sourceLabel: 'A',
			rights
		});
		second.setReference({
			id: 'ref-b',
			kind: 'image',
			use: 'logo',
			name: 'B',
			sourceLabel: 'B',
			rights
		});
		first.applyRemoteUpdate(second.encodeUpdate(first.encodeStateVector()));
		second.applyRemoteUpdate(first.encodeUpdate(second.encodeStateVector()));
		expect(first.snapshot.references.map((reference) => reference.id).sort()).toEqual([
			'ref-a',
			'ref-b'
		]);
		expect(second.snapshot.references.map((reference) => reference.id).sort()).toEqual([
			'ref-a',
			'ref-b'
		]);
		expect(() => first.set('approval' as never, 'approved')).toThrow(
			'collaboration_field_forbidden'
		);
		first.destroy();
		second.destroy();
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

	it('hydrates an established room before applying a joining client default', async () => {
		const fake = fakeRoom();
		fake.room.getMap<string>('media-studio/proposal').set('prompt', 'Owner room direction');
		fake.room.getMap<string>('media-studio/proposal').set('storyboard', '0–30s owner arc');
		const joining = new StudioCollaborationController({
			projectId: 'channel-bumper-001',
			initial: {
				prompt: 'Stale fixture direction',
				storyboard: '0–8s stale arc',
				durationSeconds: '30',
				advancedPromptEnabled: 'true',
				advancedPromptOverride: 'Exact shared request'
			},
			fetcher: vi.fn(async () =>
				Response.json({
					token: 'room-token',
					url: 'wss://kraken.test',
					roomId: buildMediaStudioRoomId('aimvc', 'channel-bumper-001')
				})
			) as typeof fetch,
			roomFactory: () => fake.room
		});

		await joining.open();
		expect(joining.proposal.snapshot.prompt).toBe('Owner room direction');
		expect(fake.room.getMap<string>('media-studio/proposal').get('prompt')).toBe(
			'Owner room direction'
		);
		expect(joining.proposal.snapshot).toMatchObject({
			durationSeconds: '30',
			advancedPromptEnabled: 'true',
			advancedPromptOverride: 'Exact shared request'
		});
		expect(fake.room.getMap<string>('media-studio/proposal').get('durationSeconds')).toBe('30');
		joining.destroy();
	});

	it('waits for delayed initial room hydration before deciding whether to seed defaults', async () => {
		const fake = fakeRoom({ initiallySynced: false });
		const joining = new StudioCollaborationController({
			projectId: 'channel-bumper-001',
			initial: { prompt: 'Stale fixture direction', storyboard: '0–8s stale arc' },
			fetcher: vi.fn(async () =>
				Response.json({
					token: 'room-token',
					url: 'wss://kraken.test',
					roomId: buildMediaStudioRoomId('aimvc', 'channel-bumper-001')
				})
			) as typeof fetch,
			roomFactory: () => fake.room
		});

		const opening = joining.open();
		await Promise.resolve();
		expect(fake.room.getMap<string>('media-studio/proposal').has('prompt')).toBe(false);

		fake.room.getMap<string>('media-studio/proposal').set('prompt', 'Delayed owner direction');
		fake.room.getMap<string>('media-studio/proposal').set('storyboard', '0–30s delayed owner arc');
		fake.emitSync(true);
		await opening;

		expect(joining.proposal.snapshot.prompt).toBe('Delayed owner direction');
		expect(fake.room.getMap<string>('media-studio/proposal').get('prompt')).toBe(
			'Delayed owner direction'
		);
		expect(joining.state.status).toBe('connected');
		joining.destroy();
	});
});
