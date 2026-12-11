// SPDX-License-Identifier: MIT
import type {
	LocalOutboxEntry,
	OutboxEnqueueInput,
	RecoverySummary,
	StudioDraft
} from './contracts';
import { StudioLocalStore } from './studio-store';
import { isBumperDurationSeconds } from '$lib/media/contracts';

export type StudioPersistenceMode = 'opening' | 'browser-indexeddb' | 'host-sqlite' | 'unavailable';

type DraftSaveInput = Omit<StudioDraft, 'revision' | 'createdAt' | 'updatedAt'> &
	Partial<Pick<StudioDraft, 'revision' | 'createdAt' | 'updatedAt'>>;

export interface StudioStorePort {
	open(): Promise<unknown>;
	close(): void;
	saveDraft(draft: DraftSaveInput, expectedRevision?: number): Promise<StudioDraft>;
	loadDraft(id: string): Promise<StudioDraft | undefined>;
	enqueue(input: OutboxEnqueueInput): Promise<LocalOutboxEntry>;
	claimNext(projectId: string): Promise<LocalOutboxEntry | undefined>;
	acknowledge(id: string, providerJobId?: string): Promise<LocalOutboxEntry>;
	markSubmissionUnknown(id: string, reason: string): Promise<LocalOutboxEntry>;
	markFailed(id: string, reason: string): Promise<LocalOutboxEntry>;
	recoverInterrupted(projectId?: string): Promise<RecoverySummary>;
	listOutbox(projectId: string): Promise<LocalOutboxEntry[]>;
}

interface HostProjectRecord {
	id: string;
	name: string;
	createdAt: string;
	updatedAt: string;
}

interface HostSpecRecord {
	revision: number;
	spec: unknown;
	createdAt: string;
}

interface HostOutboxRecord {
	id: string;
	kind: string;
	aggregateId: string;
	idempotencyKey: string;
	payload: unknown;
	status: LocalOutboxEntry['state'];
	attempts: number;
	createdAt: string;
	updatedAt: string;
	effectStartedAt?: string;
	acknowledgedAt?: string;
	providerJobId?: string;
	failureReason?: string;
}

type Fetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export class LocalPersistenceUnavailableError extends Error {
	constructor(
		message: string,
		readonly browserCause?: unknown,
		readonly hostCause?: unknown
	) {
		super(message);
		this.name = 'LocalPersistenceUnavailableError';
	}
}

export class StudioDraftRevisionConflictError extends Error {
	readonly errorClass = 'studio_draft_revision_conflict';

	constructor(
		readonly expectedRevision: number,
		readonly actualRevision: number
	) {
		super(
			`studio_draft_revision_conflict: expected revision ${expectedRevision}, found ${actualRevision}`
		);
		this.name = 'StudioDraftRevisionConflictError';
	}
}

export class HostSqliteStudioStore implements StudioStorePort {
	readonly #fetch: Fetcher;

	constructor(fetcher: Fetcher = globalThis.fetch.bind(globalThis)) {
		this.#fetch = fetcher;
	}

	async open(): Promise<void> {
		await this.#request<{ entries: HostOutboxRecord[] }>('/api/local/outbox?limit=1');
	}

	close(): void {
		// The host owns the SQLite connection lifecycle.
	}

	async loadDraft(id: string): Promise<StudioDraft | undefined> {
		const body = await this.#request<{
			project: HostProjectRecord | null;
			spec: HostSpecRecord | null;
		}>(`/api/local/drafts?projectId=${encodeURIComponent(id)}`);
		if (!body.project || !body.spec || !isStudioDraft(body.spec.spec)) return undefined;
		return {
			...body.spec.spec,
			revision: body.spec.revision,
			createdAt: body.project.createdAt,
			updatedAt: body.spec.createdAt
		};
	}

	async saveDraft(draft: DraftSaveInput, expectedRevision?: number): Promise<StudioDraft> {
		if (expectedRevision !== undefined) {
			const current = await this.#request<{
				project: HostProjectRecord | null;
				spec: HostSpecRecord | null;
			}>(`/api/local/drafts?projectId=${encodeURIComponent(draft.id)}`);
			const actualRevision = current.spec?.revision ?? 0;
			if (actualRevision !== expectedRevision) {
				throw new StudioDraftRevisionConflictError(expectedRevision, actualRevision);
			}
		}
		const body = await this.#request<{
			project: HostProjectRecord;
			spec: HostSpecRecord;
		}>('/api/local/drafts', {
			method: 'PUT',
			body: JSON.stringify({
				projectId: draft.id,
				name: draft.projectName,
				schema: 'media-studio-studio-draft/v1',
				spec: draft,
				...(expectedRevision === undefined ? {} : { expectedRevision }),
				replayIfUnchanged: true
			})
		});
		const timestamp = body.spec.createdAt;
		return {
			...draft,
			revision: body.spec.revision,
			createdAt: draft.createdAt ?? body.project.createdAt,
			updatedAt: timestamp
		};
	}

	async enqueue(input: OutboxEnqueueInput): Promise<LocalOutboxEntry> {
		const body = await this.#request<{ entry: HostOutboxRecord }>('/api/local/outbox', {
			method: 'POST',
			body: JSON.stringify({
				kind: hostEffectKind(input.kind),
				aggregateType: 'project',
				aggregateId: input.projectId,
				idempotencyKey: input.idempotencyKey,
				payload: input.payload
			})
		});
		const mapped = this.#mapEntry(body.entry, input.kind);
		return mapped;
	}

	async claimNext(projectId: string): Promise<LocalOutboxEntry | undefined> {
		const body = await this.#request<{ entry: HostOutboxRecord | null }>(
			'/api/local/outbox/claim',
			{
				method: 'POST',
				body: JSON.stringify({ aggregateId: projectId })
			}
		);
		return body.entry ? this.#mapEntry(body.entry) : undefined;
	}

	async acknowledge(id: string, providerJobId?: string): Promise<LocalOutboxEntry> {
		return this.#transitionEntry(id, {
			action: 'acknowledge',
			...(providerJobId ? { providerJobId } : {})
		});
	}

	async markSubmissionUnknown(id: string, reason: string): Promise<LocalOutboxEntry> {
		return this.#transitionEntry(id, { action: 'submission_unknown', reason });
	}

	async markFailed(id: string, reason: string): Promise<LocalOutboxEntry> {
		return this.#transitionEntry(id, { action: 'fail', reason });
	}

	async recoverInterrupted(projectId?: string): Promise<RecoverySummary> {
		const recovery = await this.#request<{
			recoveredJobIds: string[];
			recoveredOutboxEntryIds: string[];
			summary: RecoverySummary;
			policy: 'never_reissue_unconfirmed_paid_submission';
		}>('/api/local/recovery', {
			method: 'POST',
			body: JSON.stringify(projectId ? { aggregateId: projectId } : {})
		});
		return recovery.summary;
	}

	async listOutbox(projectId: string): Promise<LocalOutboxEntry[]> {
		const body = await this.#request<{ entries: HostOutboxRecord[] }>(
			`/api/local/outbox?aggregateId=${encodeURIComponent(projectId)}&limit=250`
		);
		return body.entries.map((entry) => this.#mapEntry(entry));
	}

	async #transitionEntry(
		id: string,
		transition:
			| { action: 'acknowledge'; providerJobId?: string }
			| { action: 'submission_unknown'; reason: string }
			| { action: 'fail'; reason: string }
	): Promise<LocalOutboxEntry> {
		const body = await this.#request<{ entry: HostOutboxRecord }>(
			`/api/local/outbox/${encodeURIComponent(id)}`,
			{
				method: 'PATCH',
				body: JSON.stringify(transition)
			}
		);
		return this.#mapEntry(body.entry);
	}

	#mapEntry(record: HostOutboxRecord, localKind?: LocalOutboxEntry['kind']): LocalOutboxEntry {
		return {
			id: record.id,
			idempotencyKey: record.idempotencyKey,
			projectId: record.aggregateId,
			kind: localKind ?? localEffectKind(record.kind),
			payload: record.payload,
			state: record.status,
			attempts: record.attempts,
			createdAt: record.createdAt,
			updatedAt: record.updatedAt,
			...(record.effectStartedAt ? { effectStartedAt: record.effectStartedAt } : {}),
			...(record.acknowledgedAt ? { acknowledgedAt: record.acknowledgedAt } : {}),
			...(record.providerJobId ? { providerJobId: record.providerJobId } : {}),
			...(record.failureReason ? { failureReason: record.failureReason } : {})
		};
	}

	async #request<T>(path: string, init: RequestInit = {}): Promise<T> {
		const response = await this.#fetch(path, {
			...init,
			credentials: 'same-origin',
			headers: {
				...(init.body ? { 'content-type': 'application/json' } : {}),
				...init.headers
			}
		});
		const body = (await response.json()) as T & {
			ok?: boolean;
			message?: string;
			error_class?: string;
		};
		if (!response.ok || body.ok === false) {
			throw new Error(body.message ?? body.error_class ?? `host_sqlite_http_${response.status}`);
		}
		return body;
	}
}

export interface ResilientStudioStoreOptions {
	browserFactory?: () => StudioStorePort;
	hostFactory?: () => StudioStorePort;
}

export class ResilientStudioStore implements StudioStorePort {
	mode: StudioPersistenceMode = 'opening';
	readonly #browserFactory: () => StudioStorePort;
	readonly #hostFactory: () => StudioStorePort;
	#delegate: StudioStorePort | null = null;

	constructor(options: ResilientStudioStoreOptions = {}) {
		this.#browserFactory = options.browserFactory ?? (() => new StudioLocalStore());
		this.#hostFactory = options.hostFactory ?? (() => new HostSqliteStudioStore());
	}

	get label(): string {
		if (this.mode === 'browser-indexeddb') return 'Browser vault';
		if (this.mode === 'host-sqlite') return 'Host SQLite';
		if (this.mode === 'unavailable') return 'Storage unavailable';
		return 'Opening storage';
	}

	async open(): Promise<void> {
		let browserCause: unknown;
		let browser: StudioStorePort | undefined;
		try {
			browser = this.#browserFactory();
			await browser.open();
			this.#delegate = browser;
			this.mode = 'browser-indexeddb';
			return;
		} catch (error) {
			browserCause = error;
			try {
				browser?.close();
			} catch {
				// Cleanup must never prevent the host fallback from opening.
			}
		}

		await this.openHostFallback(browserCause);
	}

	async openHostFallback(browserCause?: unknown): Promise<void> {
		try {
			this.#delegate?.close();
		} catch {
			// A failed browser adapter must not prevent the independent host journal from opening.
		}
		this.#delegate = null;
		let host: StudioStorePort | undefined;
		try {
			host = this.#hostFactory();
			await host.open();
			this.#delegate = host;
			this.mode = 'host-sqlite';
		} catch (hostCause) {
			try {
				host?.close();
			} catch {
				// Preserve the host failure as the classified cause.
			}
			this.mode = 'unavailable';
			throw new LocalPersistenceUnavailableError(
				'Browser storage and host SQLite are both unavailable.',
				browserCause,
				hostCause
			);
		}
	}

	close(): void {
		this.#delegate?.close();
		this.#delegate = null;
	}

	saveDraft(draft: DraftSaveInput, expectedRevision?: number): Promise<StudioDraft> {
		return this.#requireDelegate().saveDraft(draft, expectedRevision);
	}

	loadDraft(id: string): Promise<StudioDraft | undefined> {
		return this.#requireDelegate().loadDraft(id);
	}

	enqueue(input: OutboxEnqueueInput): Promise<LocalOutboxEntry> {
		return this.#requireDelegate().enqueue(input);
	}

	claimNext(projectId: string): Promise<LocalOutboxEntry | undefined> {
		return this.#requireDelegate().claimNext(projectId);
	}

	acknowledge(id: string, providerJobId?: string): Promise<LocalOutboxEntry> {
		return this.#requireDelegate().acknowledge(id, providerJobId);
	}

	markSubmissionUnknown(id: string, reason: string): Promise<LocalOutboxEntry> {
		return this.#requireDelegate().markSubmissionUnknown(id, reason);
	}

	markFailed(id: string, reason: string): Promise<LocalOutboxEntry> {
		return this.#requireDelegate().markFailed(id, reason);
	}

	recoverInterrupted(projectId?: string): Promise<RecoverySummary> {
		return this.#requireDelegate().recoverInterrupted(projectId);
	}

	listOutbox(projectId: string): Promise<LocalOutboxEntry[]> {
		return this.#requireDelegate().listOutbox(projectId);
	}

	#requireDelegate(): StudioStorePort {
		if (!this.#delegate) {
			throw new LocalPersistenceUnavailableError('Local persistence has not opened.');
		}
		return this.#delegate;
	}
}

export function hasDurableOutboxClaim(
	enqueued: LocalOutboxEntry,
	claimed: LocalOutboxEntry | undefined
): boolean {
	return (
		enqueued.state === 'pending' && claimed?.id === enqueued.id && claimed.state === 'in_flight'
	);
}

function isStudioDraft(value: unknown): value is StudioDraft {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
	const candidate = value as Record<string, unknown>;
	return (
		typeof candidate.id === 'string' &&
		typeof candidate.projectName === 'string' &&
		typeof candidate.prompt === 'string' &&
		candidate.resolution === '1080p' &&
		candidate.aspectRatio === '16:9' &&
		isBumperDurationSeconds(candidate.durationSeconds) &&
		Array.isArray(candidate.references)
	);
}

function hostEffectKind(kind: LocalOutboxEntry['kind']): string {
	const mapping: Record<LocalOutboxEntry['kind'], string> = {
		'generation.submit': 'fixture.generation.request',
		'candidate.approve': 'fixture.candidate.approve',
		'candidate.reject': 'fixture.candidate.reject',
		'ric.handoff': 'fixture.ric.handoff'
	};
	return mapping[kind];
}

function localEffectKind(kind: string): LocalOutboxEntry['kind'] {
	if (kind === 'fixture.candidate.approve') return 'candidate.approve';
	if (kind === 'fixture.candidate.reject') return 'candidate.reject';
	if (kind === 'fixture.ric.handoff') return 'ric.handoff';
	return 'generation.submit';
}
