// SPDX-License-Identifier: MIT
import 'fake-indexeddb/auto';

import { afterEach, describe, expect, it } from 'vitest';

import { StudioLocalStore } from '$lib/local';

const stores: StudioLocalStore[] = [];

function createStore(): StudioLocalStore {
	let sequence = 0;
	const store = new StudioLocalStore(`media-studio-recovery-${Date.now()}`, {
		now: () => new Date(1_788_177_600_000 + sequence++ * 1000),
		createId: () => `recovery-${sequence}`
	});
	stores.push(store);
	return store;
}

afterEach(async () => {
	await Promise.all(stores.splice(0).map((store) => store.delete()));
});

describe('StudioLocalStore recovery', () => {
	it('never automatically retries an interrupted generation submission', async () => {
		const store = createStore();
		const projectId = 'channel-bumper-001';
		const submission = await store.enqueue({
			idempotencyKey: 'submit:r4',
			projectId,
			kind: 'generation.submit',
			payload: { prompt: 'fixture' }
		});
		await store.enqueue({
			idempotencyKey: 'handoff:r4',
			projectId,
			kind: 'ric.handoff',
			payload: { candidateId: 'candidate-a' }
		});
		await store.claimNext(projectId);
		await store.claimNext(projectId);

		const summary = await store.recoverInterrupted(projectId);
		const entries = await store.listOutbox(projectId);
		const recoveredSubmission = entries.find((entry) => entry.id === submission.id);
		const recoveredHandoff = entries.find((entry) => entry.kind === 'ric.handoff');

		expect(summary).toEqual({ pending: 1, submissionUnknown: 1, acknowledged: 0, failed: 0 });
		expect(recoveredSubmission).toEqual(
			expect.objectContaining({
				state: 'submission_unknown',
				attempts: 1,
				failureReason: expect.stringContaining('reconcile before any new paid call')
			})
		);
		expect(recoveredHandoff).toEqual(expect.objectContaining({ state: 'pending', attempts: 1 }));
	});

	it('requires a provider observation to reconcile submission_unknown', async () => {
		const store = createStore();
		const submission = await store.enqueue({
			idempotencyKey: 'submit:r8',
			projectId: 'channel-bumper-001',
			kind: 'generation.submit',
			payload: { prompt: 'fixture' }
		});
		await store.claimNext('channel-bumper-001');
		await store.markSubmissionUnknown(submission.id, 'connection closed after POST');

		const observed = await store.reconcileSubmission(submission.id, {
			outcome: 'observed',
			providerJobId: 'provider-observed-9'
		});

		expect(observed).toEqual(
			expect.objectContaining({
				state: 'acknowledged',
				providerJobId: 'provider-observed-9'
			})
		);
	});
});
