// SPDX-License-Identifier: MIT
import Dexie, { type Table } from 'dexie';

import type {
	LocalOutboxEntry,
	OutboxEnqueueInput,
	RecoverySummary,
	StudioDraft
} from './contracts';

export class DraftConflictError extends Error {
	constructor(
		readonly expectedRevision: number,
		readonly actualRevision: number
	) {
		super(`Draft revision conflict: expected ${expectedRevision}, received ${actualRevision}`);
		this.name = 'DraftConflictError';
	}
}

export interface LocalStoreOptions {
	now?: () => Date;
	createId?: () => string;
}

export class StudioLocalStore extends Dexie {
	drafts!: Table<StudioDraft, string>;
	outbox!: Table<LocalOutboxEntry, string>;

	readonly #now: () => Date;
	readonly #createId: () => string;

	constructor(name = 'musicvideoshow-media-studio', options: LocalStoreOptions = {}) {
		super(name);
		this.#now = options.now ?? (() => new Date());
		this.#createId =
			options.createId ??
			(() => globalThis.crypto?.randomUUID?.() ?? `local-${this.#now().getTime()}`);

		this.version(1).stores({
			drafts: '&id, updatedAt',
			outbox: '&id, &idempotencyKey, projectId, state, createdAt, [projectId+state]'
		});
	}

	async saveDraft(
		draft: Omit<StudioDraft, 'revision' | 'createdAt' | 'updatedAt'> &
			Partial<Pick<StudioDraft, 'revision' | 'createdAt' | 'updatedAt'>>,
		expectedRevision?: number
	): Promise<StudioDraft> {
		return this.transaction('rw', this.drafts, async () => {
			const existing = await this.drafts.get(draft.id);
			const actualRevision = existing?.revision ?? 0;
			if (expectedRevision !== undefined && expectedRevision !== actualRevision) {
				throw new DraftConflictError(expectedRevision, actualRevision);
			}
			const timestamp = this.#now().toISOString();
			const stored: StudioDraft = {
				...draft,
				revision: actualRevision + 1,
				createdAt: existing?.createdAt ?? draft.createdAt ?? timestamp,
				updatedAt: timestamp
			};
			await this.drafts.put(stored);
			return stored;
		});
	}

	loadDraft(id: string): Promise<StudioDraft | undefined> {
		return this.drafts.get(id);
	}

	async enqueue(input: OutboxEnqueueInput): Promise<LocalOutboxEntry> {
		return this.transaction('rw', this.outbox, async () => {
			const existing = await this.outbox
				.where('idempotencyKey')
				.equals(input.idempotencyKey)
				.first();
			if (existing) return existing;

			const timestamp = this.#now().toISOString();
			const entry: LocalOutboxEntry = {
				id: this.#createId(),
				...input,
				state: 'pending',
				attempts: 0,
				createdAt: timestamp,
				updatedAt: timestamp
			};
			await this.outbox.add(entry);
			return entry;
		});
	}

	async claimNext(projectId: string): Promise<LocalOutboxEntry | undefined> {
		return this.transaction('rw', this.outbox, async () => {
			const next = await this.outbox
				.where('[projectId+state]')
				.equals([projectId, 'pending'])
				.sortBy('createdAt')
				.then((entries) => entries[0]);
			if (!next) return undefined;

			const timestamp = this.#now().toISOString();
			const claimed: LocalOutboxEntry = {
				...next,
				state: 'in_flight',
				attempts: next.attempts + 1,
				effectStartedAt: timestamp,
				updatedAt: timestamp
			};
			await this.outbox.put(claimed);
			return claimed;
		});
	}

	async acknowledge(id: string, providerJobId?: string): Promise<LocalOutboxEntry> {
		return this.#updateEntry(id, (entry, timestamp) => ({
			...entry,
			state: 'acknowledged',
			acknowledgedAt: timestamp,
			updatedAt: timestamp,
			...(providerJobId ? { providerJobId } : {})
		}));
	}

	async markSubmissionUnknown(id: string, reason: string): Promise<LocalOutboxEntry> {
		return this.#updateEntry(id, (entry, timestamp) => ({
			...entry,
			state: 'submission_unknown',
			failureReason: reason,
			updatedAt: timestamp
		}));
	}

	async markFailed(id: string, reason: string): Promise<LocalOutboxEntry> {
		return this.#updateEntry(id, (entry, timestamp) => ({
			...entry,
			state: 'failed',
			failureReason: reason,
			updatedAt: timestamp
		}));
	}

	async reconcileSubmission(
		id: string,
		observation:
			{ outcome: 'observed'; providerJobId: string } | { outcome: 'rejected'; reason: string }
	): Promise<LocalOutboxEntry> {
		if (observation.outcome === 'observed') {
			return this.acknowledge(id, observation.providerJobId);
		}
		return this.markFailed(id, observation.reason);
	}

	async recoverInterrupted(projectId?: string): Promise<RecoverySummary> {
		await this.transaction('rw', this.outbox, async () => {
			const interrupted = await this.outbox.where('state').equals('in_flight').toArray();
			const scoped = projectId
				? interrupted.filter((entry) => entry.projectId === projectId)
				: interrupted;
			const timestamp = this.#now().toISOString();
			await Promise.all(
				scoped.map((entry) =>
					this.outbox.put({
						...entry,
						state: entry.kind === 'generation.submit' ? 'submission_unknown' : 'pending',
						updatedAt: timestamp,
						...(entry.kind === 'generation.submit'
							? {
									failureReason:
										'Application restarted after submission began; reconcile before any new paid call.'
								}
							: {})
					})
				)
			);
		});

		const entries = projectId
			? await this.outbox.where('projectId').equals(projectId).toArray()
			: await this.outbox.toArray();
		return summarizeRecovery(entries);
	}

	listOutbox(projectId: string): Promise<LocalOutboxEntry[]> {
		return this.outbox.where('projectId').equals(projectId).sortBy('createdAt');
	}

	async #updateEntry(
		id: string,
		update: (entry: LocalOutboxEntry, timestamp: string) => LocalOutboxEntry
	): Promise<LocalOutboxEntry> {
		return this.transaction('rw', this.outbox, async () => {
			const entry = await this.outbox.get(id);
			if (!entry) throw new Error(`outbox_entry_not_found:${id}`);
			const updated = update(entry, this.#now().toISOString());
			await this.outbox.put(updated);
			return updated;
		});
	}
}

export function summarizeRecovery(entries: readonly LocalOutboxEntry[]): RecoverySummary {
	return {
		pending: entries.filter((entry) => entry.state === 'pending').length,
		submissionUnknown: entries.filter((entry) => entry.state === 'submission_unknown').length,
		acknowledged: entries.filter((entry) => entry.state === 'acknowledged').length,
		failed: entries.filter((entry) => entry.state === 'failed').length
	};
}
