// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Co-Driving Session Hub.
// Maintains live operator telemetry (pointer/dwell/station/player/gestures),
// connected external + internal agent presence, virtual agent spotlight cursor,
// shared-wheel authority state (`observe | codrive | autopilot` + instant human
// "Take the Wheel" yield), interactive approval/picker prompts, SSE broadcast,
// reactive long-poll signal waits, and durable SQLite receipt/chat history.

import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
	chmodSync,
	closeSync,
	constants,
	existsSync,
	fstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	renameSync,
	writeFileSync
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { applySqlitePragmas } from '../sqlite-pragmas';
import { resolveDesktopIntakeRoot } from '../local-showrunner-session';
import { ClassifiedError } from '../resilience';
import type {
	AgentBackendUpdatedEventData,
	AgentChatEntry,
	AgentCursorState,
	AgentOsHubSnapshot,
	AgentOsStreamEvent,
	AgentPresenceStatus,
	AgentPromptCard,
	AgentPromptOption,
	AgentSessionPresence,
	AgentTurnPhase,
	AgentTurnState,
	AgentTurnStep,
	AgentUiCommand,
	DrivingMode,
	OaeiReceiptEnvelope,
	OperatorGestureEvent,
	OperatorPlayerState,
	OperatorPointerState,
	OperatorTelemetrySnapshot
} from './types';

const CREATE_SCHEMA = `
CREATE TABLE IF NOT EXISTS agent_os_chat (
  id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL,
  sender TEXT NOT NULL,
  agent_id TEXT NOT NULL DEFAULT '',
  agent_label TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL,
  receipt_json TEXT NOT NULL DEFAULT '',
  prompt_json TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS idx_agent_os_chat_seq ON agent_os_chat(seq DESC);

CREATE TABLE IF NOT EXISTS agent_os_receipts (
  receipt_id TEXT PRIMARY KEY,
  timestamp TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  agent_label TEXT NOT NULL,
  transport TEXT NOT NULL,
  tool TEXT NOT NULL,
  authority_tier TEXT NOT NULL,
  driving_mode TEXT NOT NULL,
  status TEXT NOT NULL,
  latency_ms INTEGER NOT NULL,
  envelope_json TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS idx_agent_os_receipts_ts ON agent_os_receipts(timestamp DESC);

CREATE TABLE IF NOT EXISTS agent_os_state (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS agent_os_prompts (
  prompt_id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  resolved_at TEXT NOT NULL DEFAULT '',
  consumed_at TEXT NOT NULL DEFAULT '',
  card_json TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS idx_agent_os_prompts_status ON agent_os_prompts(status, created_at DESC);
`;

const MAX_STORED_CHAT_ROWS = 500;
const MAX_STORED_RECEIPT_ROWS = 1000;
const MAX_STORED_PROMPT_ROWS = 200;
const PENDING_PROMPT_MAX_AGE_MS = 24 * 60 * 60_000;
const NON_YIELDING_TARGETS = new Set(['codrive-rail', 'dock-codrive-trigger']);

function safeJsonParse<T>(raw: string | null | undefined): T | null {
	if (!raw || !raw.trim()) return null;
	try {
		return JSON.parse(raw) as T;
	} catch {
		return null;
	}
}

export function canonicalJsonStringify(value: unknown): string {
	if (value === null || typeof value !== 'object') return JSON.stringify(value);
	if (Array.isArray(value)) {
		return `[${value.map((v) => (v === undefined ? 'null' : canonicalJsonStringify(v))).join(',')}]`;
	}
	const entries = Object.entries(value as Record<string, unknown>)
		.filter(([, v]) => v !== undefined)
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
	return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJsonStringify(v)}`).join(',')}}`;
}

function isAutoYieldExemptGesture(g: Omit<OperatorGestureEvent, 'seq' | 'at'>): boolean {
	if (g.kind !== 'click' && g.kind !== 'edit' && g.kind !== 'seek') return true;
	const target = g.target?.trim() ?? '';
	if (target && (NON_YIELDING_TARGETS.has(target) || target.startsWith('codrive-'))) return true;
	if (
		g.detail?.inCodriveRail === true ||
		g.detail?.ignoreAutoYield === true ||
		g.detail?.passive === true
	) {
		return true;
	}
	if (g.kind === 'click' && !target && !g.itemId && g.detail?.interactive === false) {
		return true;
	}
	return false;
}

function isActiveTurnPhase(phase: AgentTurnPhase): boolean {
	return phase === 'thinking' || phase === 'calling_tool' || phase === 'synthesizing';
}

export function agentOsDataDir(): string {
	const explicit = process.env.MEDIA_STUDIO_AGENT_OS_DIR?.trim();
	if (explicit) return resolve(explicit);
	const brandingDb = process.env.MEDIA_STUDIO_BRANDING_DB_PATH?.trim();
	if (brandingDb) return dirname(resolve(brandingDb));
	const intakeRoot = resolveDesktopIntakeRoot();
	return dirname(intakeRoot);
}

function agentOsDbPath(): string {
	const explicit = process.env.MEDIA_STUDIO_AGENT_OS_DB_PATH?.trim();
	if (explicit) return resolve(explicit);
	return join(agentOsDataDir(), 'agent-os.db');
}

function agentOsTokenPath(): string {
	return join(agentOsDataDir(), 'agent-os-token');
}

let cachedToken: string | null = null;

/**
 * Per-machine loopback bearer token (mode 0600) enabling local external MCP
 * clients (Claude Code, Antigravity, Cursor, Kilo, stdio bridge) to invoke
 * `POST /api/mcp` securely without weakening browser CSRF origin checks.
 */
export function getOrCreateAgentOsToken(): string {
	const envToken = process.env.MEDIA_STUDIO_AGENT_OS_TOKEN?.trim();
	if (envToken) return envToken;
	if (cachedToken) return cachedToken;
	const tokenFile = agentOsTokenPath();
	try {
		if (existsSync(tokenFile)) {
			let fd: number | undefined;
			try {
				const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
				fd = openSync(tokenFile, flags);
				const st = fstatSync(fd);
				const uidOk =
					process.platform === 'win32' ||
					typeof process.getuid !== 'function' ||
					st.uid === process.getuid();
				const modeOk = process.platform === 'win32' || (st.mode & 0o077) === 0;
				if (st.isFile() && st.size >= 24 && st.size <= 4096 && uidOk && modeOk) {
					const existing = readFileSync(fd, 'utf8').trim();
					if (existing.length >= 24) {
						cachedToken = existing;
						return existing;
					}
				}
			} catch {
				// Fall through to mint fresh owner-only token
			} finally {
				if (fd !== undefined) {
					try {
						closeSync(fd);
					} catch {
						// ignore
					}
				}
			}
		}
		mkdirSync(dirname(tokenFile), { recursive: true, mode: 0o700 });
		const fresh = `sms_${randomBytes(24).toString('hex')}`;
		const tmp = `${tokenFile}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
		writeFileSync(tmp, `${fresh}\n`, { mode: 0o600 });
		chmodSync(tmp, 0o600);
		renameSync(tmp, tokenFile);
		cachedToken = fresh;
		return fresh;
	} catch {
		const ephemeral = `sms_${randomBytes(24).toString('hex')}`;
		cachedToken = ephemeral;
		return ephemeral;
	}
}

export function verifyAgentOsBearerToken(candidate: string | null | undefined): boolean {
	if (!candidate) return false;
	const trimmed = candidate.trim();
	if (!trimmed) return false;
	const expected = getOrCreateAgentOsToken();
	const a = Buffer.from(trimmed, 'utf8');
	const b = Buffer.from(expected, 'utf8');
	if (a.length !== b.length) return false;
	return timingSafeEqual(a, b);
}

type StreamListener = (event: AgentOsStreamEvent) => void;

interface SignalWaiter {
	afterSeq: number;
	kinds: Set<string> | null;
	resolve: (events: OperatorGestureEvent[]) => void;
	timer: ReturnType<typeof setTimeout>;
}

interface PromptWaiter {
	resolve: (card: AgentPromptCard) => void;
	timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_TELEMETRY = (): OperatorTelemetrySnapshot => ({
	station: 'branding',
	subTab: null,
	selectedItemId: null,
	selectedTitle: null,
	selectedArtist: null,
	selectedHandle: null,
	filter: null,
	search: null,
	dirty: false,
	openDrawers: [],
	focusedTarget: null,
	scrollYPct: 0,
	pointer: null,
	player: null,
	activeCompId: null,
	activeIssueNumber: null,
	activeTopicId: null,
	activeSpreadId: null,
	flipperSpreadIndex: null,
	signalsEnabled: true,
	updatedAt: new Date().toISOString()
});

export interface EditorialPolicy {
	excludePremieres: boolean;
	noHolidayBumpers: boolean;
	bumperTheme: 'standard' | 'holiday' | 'premiere' | 'none';
	noDuplicateCreators: boolean;
	zeroPlaysOnly: boolean;
	recencyPriorityDays: number;
	notes: string;
	updatedAt: string;
}

export const DEFAULT_EDITORIAL_POLICY = (): EditorialPolicy => ({
	excludePremieres: true,
	noHolidayBumpers: true,
	bumperTheme: 'standard',
	noDuplicateCreators: true,
	zeroPlaysOnly: true,
	recencyPriorityDays: 7,
	notes: '',
	updatedAt: new Date().toISOString()
});

export class AgentOsSessionHub {
	private db: Database.Database | null = null;
	private seq = 1;
	private drivingMode: DrivingMode = 'codrive';
	private wheelHeldByOperator = false;
	private wheelHeldReason: string | null = null;
	private wheelHeldUntilMs: number | null = null;
	private wheelHoldTimer: ReturnType<typeof setTimeout> | null = null;
	private signalsEnabled = true;
	private editorialPolicy: EditorialPolicy = DEFAULT_EDITORIAL_POLICY();
	private telemetry: OperatorTelemetrySnapshot = DEFAULT_TELEMETRY();
	private recentGestures: OperatorGestureEvent[] = [];
	private agents = new Map<string, AgentSessionPresence>();
	private activeTurns = new Map<string, AgentTurnState>();
	private turnClearTimers = new Map<string, ReturnType<typeof setTimeout>>();
	private turnControllers = new Map<
		string,
		{
			turnId: string;
			agentId: string;
			transport: AgentSessionPresence['transport'];
			controller: AbortController;
		}
	>();
	private cursor: AgentCursorState | null = null;
	private cursorClearTimer: ReturnType<typeof setTimeout> | null = null;
	private pendingPrompts = new Map<string, AgentPromptCard>();
	private promptWaiters = new Map<string, PromptWaiter[]>();
	private recentChat: AgentChatEntry[] = [];
	private recentReceipts: OaeiReceiptEnvelope[] = [];
	private listeners = new Set<StreamListener>();
	private signalWaiters = new Set<SignalWaiter>();
	private hydrated = false;
	private writesSincePrune = 0;

	constructor(private readonly explicitDbPath?: string) {}

	private ensureDb(): Database.Database | null {
		if (this.db) return this.db;
		try {
			const dbFile = this.explicitDbPath ?? agentOsDbPath();
			mkdirSync(dirname(dbFile), { recursive: true, mode: 0o700 });
			const db = new Database(dbFile);
			try {
				chmodSync(dbFile, 0o600);
			} catch {
				// Best-effort permission tightening
			}
			applySqlitePragmas(db);
			db.exec(CREATE_SCHEMA);
			this.db = db;
			if (!this.hydrated) {
				try {
					this.hydrateFromDb(db);
				} catch {
					// Never disable DB connection if hydration encounters malformed rows
				} finally {
					this.hydrated = true;
				}
			}
			return db;
		} catch {
			return null;
		}
	}

	private persistStateKey(key: string, value: unknown): void {
		const db = this.ensureDb();
		if (!db) return;
		try {
			db.prepare(
				`INSERT OR REPLACE INTO agent_os_state (key, value_json, updated_at) VALUES (?, ?, ?)`
			).run(key, JSON.stringify(value), new Date().toISOString());
		} catch {
			// Best-effort persistence
		}
	}

	private persistPrompt(card: AgentPromptCard): void {
		const db = this.ensureDb();
		if (!db) return;
		try {
			db.prepare(
				`INSERT OR REPLACE INTO agent_os_prompts
				 (prompt_id, status, created_at, resolved_at, consumed_at, card_json)
				 VALUES (?, ?, ?, ?, ?, ?)`
			).run(
				card.promptId,
				card.status,
				card.createdAt,
				card.resolvedAt ?? '',
				card.consumedAt ?? '',
				JSON.stringify(card)
			);
			this.maybePruneRetention(db);
		} catch {
			// Best-effort persistence
		}
	}

	private maybePruneRetention(db: Database.Database): void {
		this.writesSincePrune += 1;
		if (this.writesSincePrune < 25) return;
		this.writesSincePrune = 0;
		this.pruneRetention(db);
	}

	private pruneRetention(db: Database.Database): void {
		try {
			db.prepare(
				`DELETE FROM agent_os_chat WHERE id NOT IN (SELECT id FROM agent_os_chat ORDER BY seq DESC LIMIT ?)`
			).run(MAX_STORED_CHAT_ROWS);
			db.prepare(
				`DELETE FROM agent_os_receipts WHERE receipt_id NOT IN (SELECT receipt_id FROM agent_os_receipts ORDER BY timestamp DESC LIMIT ?)`
			).run(MAX_STORED_RECEIPT_ROWS);
			db.prepare(
				`DELETE FROM agent_os_prompts WHERE status != 'pending' AND prompt_id NOT IN (SELECT prompt_id FROM agent_os_prompts WHERE status != 'pending' ORDER BY created_at DESC LIMIT ?)`
			).run(MAX_STORED_PROMPT_ROWS);
		} catch {
			// Best-effort retention pruning
		}
	}

	private hydrateFromDb(db: Database.Database): void {
		// 1. Durable mode / signals preferences
		try {
			const stateRows = db
				.prepare(`SELECT key, value_json FROM agent_os_state`)
				.all() as Array<{ key: string; value_json: string }>;
			for (const row of stateRows) {
				const parsed = safeJsonParse<unknown>(row.value_json);
				if (
					row.key === 'drivingMode' &&
					(parsed === 'observe' || parsed === 'codrive' || parsed === 'autopilot')
				) {
					this.drivingMode = parsed;
				} else if (row.key === 'signalsEnabled' && typeof parsed === 'boolean') {
					this.signalsEnabled = parsed;
					this.telemetry = {
						...this.telemetry,
						signalsEnabled: parsed,
						...(parsed ? {} : { pointer: null })
					};
				} else if (row.key === 'editorialPolicy' && parsed && typeof parsed === 'object') {
					const raw = parsed as Partial<EditorialPolicy>;
					const theme =
						raw.bumperTheme === 'standard' ||
						raw.bumperTheme === 'holiday' ||
						raw.bumperTheme === 'premiere' ||
						raw.bumperTheme === 'none'
							? raw.bumperTheme
							: this.editorialPolicy.bumperTheme;
					this.editorialPolicy = {
						excludePremieres:
							typeof raw.excludePremieres === 'boolean'
								? raw.excludePremieres
								: this.editorialPolicy.excludePremieres,
						noHolidayBumpers:
							typeof raw.noHolidayBumpers === 'boolean'
								? raw.noHolidayBumpers
								: this.editorialPolicy.noHolidayBumpers,
						bumperTheme: theme,
						noDuplicateCreators:
							typeof raw.noDuplicateCreators === 'boolean'
								? raw.noDuplicateCreators
								: this.editorialPolicy.noDuplicateCreators,
						zeroPlaysOnly:
							typeof raw.zeroPlaysOnly === 'boolean'
								? raw.zeroPlaysOnly
								: this.editorialPolicy.zeroPlaysOnly,
						recencyPriorityDays:
							typeof raw.recencyPriorityDays === 'number' &&
							Number.isFinite(raw.recencyPriorityDays) &&
							raw.recencyPriorityDays >= 1 &&
							raw.recencyPriorityDays <= 90
								? Math.round(raw.recencyPriorityDays)
								: this.editorialPolicy.recencyPriorityDays,
						notes: typeof raw.notes === 'string' ? raw.notes.slice(0, 1000) : this.editorialPolicy.notes,
						updatedAt:
							typeof raw.updatedAt === 'string' && raw.updatedAt
								? raw.updatedAt
								: this.editorialPolicy.updatedAt
					};
				}
			}
		} catch {
			// Ignore malformed state table rows
		}

		// 2. Durable chat entries (row-by-row JSON safe)
		try {
			const chatRows = db
				.prepare(
					`SELECT id, seq, sender, agent_id, agent_label, text, receipt_json, prompt_json, created_at
					 FROM agent_os_chat ORDER BY seq DESC LIMIT 40`
				)
				.all() as Array<{
				id: string;
				seq: number;
				sender: 'operator' | 'agent' | 'system';
				agent_id: string;
				agent_label: string;
				text: string;
				receipt_json: string;
				prompt_json: string;
				created_at: string;
			}>;
			this.recentChat = chatRows.reverse().map((row) => {
				const receipt = safeJsonParse<OaeiReceiptEnvelope>(row.receipt_json);
				const prompt = safeJsonParse<AgentPromptCard>(row.prompt_json);
				return {
					id: row.id,
					seq: Number.isFinite(Number(row.seq)) ? Number(row.seq) : 1,
					sender: row.sender,
					...(row.agent_id ? { agentId: row.agent_id } : {}),
					...(row.agent_label ? { agentLabel: row.agent_label } : {}),
					text: row.text,
					createdAt: row.created_at,
					...(receipt ? { receipt } : {}),
					...(prompt ? { prompt } : {})
				};
			});
			const maxSeq = chatRows.reduce(
				(max, r) => (Number.isFinite(Number(r.seq)) ? Math.max(max, Number(r.seq)) : max),
				1
			);
			this.seq = Math.max(this.seq, maxSeq + 1);
		} catch {
			// Continue hydrating other tables
		}

		// 3. Durable receipts
		try {
			const receiptRows = db
				.prepare(`SELECT envelope_json FROM agent_os_receipts ORDER BY timestamp DESC LIMIT 40`)
				.all() as Array<{ envelope_json: string }>;
			this.recentReceipts = receiptRows
				.map((r) => safeJsonParse<OaeiReceiptEnvelope>(r.envelope_json))
				.filter((x): x is OaeiReceiptEnvelope => Boolean(x));
		} catch {
			// Continue hydrating prompts
		}

		// 4. Durable prompts (rehydrates pending approvals AND 24h consumed replay guards)
		try {
			const cutoffIso = new Date(Date.now() - PENDING_PROMPT_MAX_AGE_MS).toISOString();
			const promptRows = db
				.prepare(
					`SELECT prompt_id, status, created_at, resolved_at, consumed_at, card_json
					 FROM agent_os_prompts
					 WHERE status = 'pending' OR created_at >= ?
					 ORDER BY created_at DESC LIMIT 100`
				)
				.all(cutoffIso) as Array<{
				prompt_id: string;
				status: string;
				created_at: string;
				resolved_at: string;
				consumed_at: string;
				card_json: string;
			}>;
			const nowMs = Date.now();
			for (const row of promptRows) {
				const parsed = safeJsonParse<AgentPromptCard>(row.card_json);
				if (!parsed || !parsed.promptId) continue;
				if (
					parsed.status === 'pending' &&
					Number.isFinite(Date.parse(parsed.createdAt)) &&
					nowMs - Date.parse(parsed.createdAt) > PENDING_PROMPT_MAX_AGE_MS
				) {
					const expired: AgentPromptCard = { ...parsed, status: 'expired' };
					this.pendingPrompts.set(expired.promptId, expired);
					try {
						db.prepare(
							`UPDATE agent_os_prompts SET status = 'expired', card_json = ? WHERE prompt_id = ?`
						).run(JSON.stringify(expired), expired.promptId);
					} catch {
						// Best-effort update
					}
					continue;
				}
				this.pendingPrompts.set(parsed.promptId, parsed);
			}
		} catch {
			// Ignore malformed prompt rows
		}

		this.pruneRetention(db);
	}

	private nextSeq(): number {
		this.seq += 1;
		return this.seq;
	}

	private broadcast(event: AgentOsStreamEvent): void {
		for (const listener of this.listeners) {
			try {
				listener(event);
			} catch {
				// Ignore disconnected SSE listener errors
			}
		}
	}

	private refreshWheelHold(): void {
		if (
			this.wheelHeldByOperator &&
			this.wheelHeldUntilMs !== null &&
			Date.now() >= this.wheelHeldUntilMs
		) {
			this.wheelHeldByOperator = false;
			this.wheelHeldReason = null;
			this.wheelHeldUntilMs = null;
		}
	}

	private pruneStaleAgents(): void {
		const cutoff = Date.now() - 10 * 60_000;
		let removed = false;
		for (const [id, agent] of this.agents.entries()) {
			if (Date.parse(agent.lastSeenAt) < cutoff) {
				this.agents.delete(id);
				removed = true;
			}
		}
		if (removed) {
			this.broadcast({ type: 'presence', data: { agents: [...this.agents.values()] } });
		}
	}

	subscribe(listener: StreamListener): () => void {
		this.ensureDb();
		this.listeners.add(listener);
		listener({ type: 'snapshot', data: this.getSnapshot() });
		return () => {
			this.listeners.delete(listener);
		};
	}

	getSeq(): number {
		return this.seq;
	}

	notifyBackendUpdated(view: AgentBackendUpdatedEventData): void {
		this.broadcast({ type: 'backend_updated', data: view });
	}

	isTurnActive(mutexKey = 'internal'): boolean {
		return this.turnControllers.has(mutexKey);
	}

	beginTurn(opts: {
		mutexKey: string;
		agentId: string;
		agentLabel: string;
		transport: AgentSessionPresence['transport'];
		maxSteps?: number | null;
		statusText?: string;
		abortable?: boolean;
	}):
		| { ok: false; error: 'agent_turn_busy'; activeTurnId: string }
		| {
				ok: true;
				turnId: string;
				signal: AbortSignal;
				release: (
					finalPhase: 'completed' | 'aborted' | 'error' | 'awaiting_approval',
					finalStatusText: string
				) => void;
		  } {
		const existing = this.turnControllers.get(opts.mutexKey);
		if (existing) {
			return { ok: false, error: 'agent_turn_busy', activeTurnId: existing.turnId };
		}
		const turnId = `trn_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
		const controller = new AbortController();
		this.turnControllers.set(opts.mutexKey, {
			turnId,
			agentId: opts.agentId,
			transport: opts.transport,
			controller
		});
		const now = new Date().toISOString();
		const state: AgentTurnState = {
			turnId,
			active: true,
			agentId: opts.agentId,
			agentLabel: opts.agentLabel,
			transport: opts.transport,
			phase: 'thinking',
			statusText: opts.statusText || `Thinking with ${opts.agentLabel}…`,
			stepIndex: 0,
			maxSteps: opts.maxSteps ?? null,
			activeTool: null,
			steps: [],
			startedAt: now,
			updatedAt: now,
			abortable: opts.abortable ?? true
		};
		this.activeTurns.set(turnId, state);
		this.broadcast({ type: 'turn_state', data: state });
		return {
			ok: true,
			turnId,
			signal: controller.signal,
			release: (finalPhase, finalStatusText) => {
				this.finishTurn(opts.mutexKey, turnId, finalPhase, finalStatusText);
			}
		};
	}

	updateTurn(turnId: string, mutator: (cur: AgentTurnState) => AgentTurnState): AgentTurnState | null {
		const cur = this.activeTurns.get(turnId);
		if (!cur) return null;
		const mutated = mutator(cur);
		const next: AgentTurnState = {
			...mutated,
			active: isActiveTurnPhase(mutated.phase),
			updatedAt: new Date().toISOString()
		};
		this.activeTurns.set(turnId, next);
		this.broadcast({ type: 'turn_state', data: next });
		return next;
	}

	recordTurnStepStart(
		turnId: string,
		input: { tool: string; label: string; stepIndex?: number }
	): string | null {
		const cur = this.activeTurns.get(turnId);
		if (!cur) return null;
		const stepId = `stp_${randomUUID().replace(/-/g, '').slice(0, 8)}`;
		const step: AgentTurnStep = {
			stepId,
			tool: input.tool,
			label: input.label,
			status: 'running',
			startedAt: new Date().toISOString(),
			finishedAt: null,
			durationMs: null,
			summary: null
		};
		this.updateTurn(turnId, (prev) => ({
			...prev,
			phase: 'calling_tool',
			activeTool: input.tool,
			statusText: input.label,
			stepIndex: input.stepIndex ?? prev.steps.length + 1,
			steps: [...prev.steps.slice(-11), step]
		}));
		return stepId;
	}

	recordTurnStepEnd(
		turnId: string,
		stepId: string | null,
		input: {
			status: 'succeeded' | 'failed' | 'awaiting_approval' | 'aborted';
			summary: string;
			receiptId?: string;
			durationMs?: number;
		}
	): void {
		if (!stepId) return;
		const now = new Date().toISOString();
		this.updateTurn(turnId, (prev) => ({
			...prev,
			phase:
				input.status === 'awaiting_approval'
					? 'awaiting_approval'
					: input.status === 'aborted'
						? 'aborted'
						: 'thinking',
			activeTool: null,
			statusText:
				input.status === 'succeeded'
					? `Done · ${input.summary.slice(0, 90)}`
					: input.summary.slice(0, 100),
			steps: prev.steps.map((s) =>
				s.stepId === stepId
					? {
							...s,
							status: input.status,
							finishedAt: now,
							durationMs: input.durationMs ?? s.durationMs,
							summary: input.summary.slice(0, 220),
							...(input.receiptId ? { receiptId: input.receiptId } : {})
						}
					: s
			)
		}));
	}

	finishTurn(
		mutexKey: string,
		turnId: string,
		phase: 'completed' | 'aborted' | 'error' | 'awaiting_approval',
		statusText: string
	): void {
		const holder = this.turnControllers.get(mutexKey);
		if (holder?.turnId === turnId) {
			this.turnControllers.delete(mutexKey);
		}
		const prevTimer = this.turnClearTimers.get(turnId);
		if (prevTimer) {
			clearTimeout(prevTimer);
			this.turnClearTimers.delete(turnId);
		}
		const cur = this.activeTurns.get(turnId);
		if (cur) {
			const finalState: AgentTurnState = {
				...cur,
				active: false,
				phase,
				activeTool: null,
				abortable: false,
				statusText: statusText.slice(0, 140),
				updatedAt: new Date().toISOString()
			};
			this.activeTurns.set(turnId, finalState);
			this.broadcast({ type: 'turn_state', data: finalState });
			const timer = setTimeout(() => {
				this.turnClearTimers.delete(turnId);
				this.activeTurns.delete(turnId);
			}, 4_000);
			timer.unref?.();
			this.turnClearTimers.set(turnId, timer);
		}
	}

	abortTurn(
		target?: { agentId?: string; mutexKey?: string; allInternal?: boolean },
		reason = 'Stopped by operator'
	): { abortedCount: number; abortedTurnIds: string[] } {
		const abortedTurnIds: string[] = [];
		for (const [key, entry] of [...this.turnControllers.entries()]) {
			const matches =
				(target?.mutexKey && key === target.mutexKey) ||
				(target?.agentId && entry.agentId === target.agentId) ||
				(target?.allInternal && (key === 'internal' || entry.transport === 'internal-director')) ||
				(!target?.mutexKey && !target?.agentId && !target?.allInternal);
			if (!matches) continue;
			this.turnControllers.delete(key);
			abortedTurnIds.push(entry.turnId);
			try {
				entry.controller.abort(
					new ClassifiedError({
						disposition: 'cancelled',
						code: 'turn_aborted',
						message: reason
					})
				);
			} catch {
				// Best-effort abort
			}
			const cur = this.activeTurns.get(entry.turnId);
			if (cur) {
				const now = new Date().toISOString();
				const abortedState: AgentTurnState = {
					...cur,
					active: false,
					phase: 'aborted',
					activeTool: null,
					abortable: false,
					statusText: reason.slice(0, 140),
					steps: cur.steps.map((s) =>
						s.status === 'running'
							? { ...s, status: 'aborted', finishedAt: now, summary: reason }
							: s
					),
					updatedAt: now
				};
				this.activeTurns.set(entry.turnId, abortedState);
				this.broadcast({ type: 'turn_state', data: abortedState });
				const timer = setTimeout(() => {
					this.turnClearTimers.delete(entry.turnId);
					this.activeTurns.delete(entry.turnId);
				}, 4_000);
				timer.unref?.();
				this.turnClearTimers.set(entry.turnId, timer);
			}
			const existingAgent = this.agents.get(entry.agentId);
			if (existingAgent) {
				this.touchAgent({
					agentId: existingAgent.agentId,
					label: existingAgent.label,
					transport: existingAgent.transport,
					status: 'idle',
					currentAction: null
				});
			}
		}
		if (abortedTurnIds.length > 0) {
			this.clearCursor();
		}
		return { abortedCount: abortedTurnIds.length, abortedTurnIds };
	}

	clearHistory(opts?: { keepPendingPrompts?: boolean; clearReceipts?: boolean }): {
		clearedChatCount: number;
		cancelledPromptCount: number;
	} {
		const db = this.ensureDb();
		const clearedChatCount = this.recentChat.length;
		this.recentChat = [];
		let cancelledPromptCount = 0;

		if (db) {
			try {
				db.prepare(`DELETE FROM agent_os_chat`).run();
			} catch {
				// Best-effort
			}
		}

		if (opts?.keepPendingPrompts !== true) {
			for (const [id, card] of this.pendingPrompts.entries()) {
				if (card.status !== 'pending') continue;
				const cancelled: AgentPromptCard = {
					...card,
					status: 'cancelled',
					resolvedAt: new Date().toISOString()
				};
				this.pendingPrompts.set(id, cancelled);
				this.persistPrompt(cancelled);
				cancelledPromptCount += 1;
				const waiters = this.promptWaiters.get(id) ?? [];
				this.promptWaiters.delete(id);
				for (const w of waiters) {
					clearTimeout(w.timer);
					w.resolve(cancelled);
				}
				const existingAgent = this.agents.get(card.agentId);
				if (existingAgent?.status === 'waiting_for_operator') {
					this.touchAgent({
						agentId: existingAgent.agentId,
						label: existingAgent.label,
						transport: existingAgent.transport,
						status: 'idle',
						currentAction: null
					});
				}
			}
		}

		if (opts?.clearReceipts === true) {
			this.recentReceipts = [];
			if (db) {
				try {
					db.prepare(`DELETE FROM agent_os_receipts`).run();
				} catch {
					// Best-effort
				}
			}
		}

		this.nextSeq();
		const at = new Date().toISOString();
		this.broadcast({ type: 'chat_cleared', data: { at } });
		this.broadcast({ type: 'snapshot', data: this.getSnapshot() });
		return { clearedChatCount, cancelledPromptCount };
	}

	getSnapshot(): AgentOsHubSnapshot {
		this.ensureDb();
		this.refreshWheelHold();
		this.pruneStaleAgents();
		return {
			seq: this.seq,
			drivingMode: this.drivingMode,
			wheelHeldByOperator: this.wheelHeldByOperator,
			wheelHeldReason: this.wheelHeldReason,
			wheelHeldUntil: this.wheelHeldUntilMs ? new Date(this.wheelHeldUntilMs).toISOString() : null,
			signalsEnabled: this.signalsEnabled,
			telemetry: this.telemetry,
			recentGestures: this.recentGestures.slice(-30),
			agents: [...this.agents.values()],
			activeTurns: [...this.activeTurns.values()],
			cursor: this.cursor,
			pendingPrompts: [...this.pendingPrompts.values()].filter((p) => p.status === 'pending'),
			recentChat: this.recentChat.slice(-40),
			recentReceipts: this.recentReceipts.slice(0, 30)
		};
	}

	getDrivingState(): {
		drivingMode: DrivingMode;
		wheelHeldByOperator: boolean;
		wheelHeldReason: string | null;
		wheelHeldUntil: string | null;
		signalsEnabled: boolean;
	} {
		this.refreshWheelHold();
		return {
			drivingMode: this.drivingMode,
			wheelHeldByOperator: this.wheelHeldByOperator,
			wheelHeldReason: this.wheelHeldReason,
			wheelHeldUntil: this.wheelHeldUntilMs ? new Date(this.wheelHeldUntilMs).toISOString() : null,
			signalsEnabled: this.signalsEnabled
		};
	}

	setDrivingMode(mode: DrivingMode, actor = 'operator'): void {
		this.ensureDb();
		this.drivingMode = mode;
		this.persistStateKey('drivingMode', mode);
		if (mode !== 'observe') {
			if (this.wheelHoldTimer) {
				clearTimeout(this.wheelHoldTimer);
				this.wheelHoldTimer = null;
			}
			this.wheelHeldByOperator = false;
			this.wheelHeldReason = null;
			this.wheelHeldUntilMs = null;
		}
		this.recordGesture({
			kind: 'mode_change',
			station: this.telemetry.station,
			label: `Mode -> ${mode}`,
			detail: { mode, actor }
		});
		this.broadcast({ type: 'mode', data: this.getDrivingState() });
	}

	setSignalsEnabled(enabled: boolean): void {
		this.ensureDb();
		this.signalsEnabled = enabled;
		this.persistStateKey('signalsEnabled', enabled);
		this.telemetry = {
			...this.telemetry,
			signalsEnabled: enabled,
			...(enabled ? {} : { pointer: null }),
			updatedAt: new Date().toISOString()
		};
		this.broadcast({ type: 'mode', data: this.getDrivingState() });
		this.broadcast({ type: 'telemetry', data: this.telemetry });
	}

	getEditorialPolicy(): EditorialPolicy {
		this.ensureDb();
		return { ...this.editorialPolicy };
	}

	updateEditorialPolicy(patch: Partial<Omit<EditorialPolicy, 'updatedAt'>>): EditorialPolicy {
		this.ensureDb();
		const next: EditorialPolicy = {
			...this.editorialPolicy,
			...(typeof patch.excludePremieres === 'boolean' ? { excludePremieres: patch.excludePremieres } : {}),
			...(typeof patch.noHolidayBumpers === 'boolean' ? { noHolidayBumpers: patch.noHolidayBumpers } : {}),
			...(patch.bumperTheme === 'standard' ||
			patch.bumperTheme === 'holiday' ||
			patch.bumperTheme === 'premiere' ||
			patch.bumperTheme === 'none'
				? { bumperTheme: patch.bumperTheme }
				: {}),
			...(typeof patch.noDuplicateCreators === 'boolean'
				? { noDuplicateCreators: patch.noDuplicateCreators }
				: {}),
			...(typeof patch.zeroPlaysOnly === 'boolean' ? { zeroPlaysOnly: patch.zeroPlaysOnly } : {}),
			...(typeof patch.recencyPriorityDays === 'number' &&
			Number.isFinite(patch.recencyPriorityDays)
				? { recencyPriorityDays: Math.min(90, Math.max(1, Math.round(patch.recencyPriorityDays))) }
				: {}),
			...(typeof patch.notes === 'string' ? { notes: patch.notes.slice(0, 1000) } : {}),
			updatedAt: new Date().toISOString()
		};
		if (next.noHolidayBumpers && next.bumperTheme === 'holiday') {
			next.bumperTheme = 'standard';
		}
		this.editorialPolicy = next;
		this.persistStateKey('editorialPolicy', next);
		return { ...next };
	}

	/**
	 * Operator immediately takes the wheel. When `durationMs` is null/undefined,
	 * holds indefinitely until the operator explicitly clicks Resume Agent and
	 * aborts any in-flight internal turns cleanly.
	 */
	takeWheel(reason = 'Operator took the wheel', durationMs?: number): { abortedTurnIds: string[] } {
		if (this.wheelHoldTimer) {
			clearTimeout(this.wheelHoldTimer);
			this.wheelHoldTimer = null;
		}
		this.wheelHeldByOperator = true;
		this.wheelHeldReason = reason;
		this.wheelHeldUntilMs = durationMs ? Date.now() + durationMs : null;
		if (durationMs && durationMs > 0) {
			this.wheelHoldTimer = setTimeout(() => {
				this.wheelHoldTimer = null;
				this.refreshWheelHold();
				this.broadcast({ type: 'mode', data: this.getDrivingState() });
			}, durationMs + 25);
			this.wheelHoldTimer.unref?.();
		}
		const aborted = durationMs === undefined ? this.abortTurn({ allInternal: true }, reason) : { abortedTurnIds: [] };
		this.clearCursor();
		this.recordGesture({
			kind: 'take_wheel',
			station: this.telemetry.station,
			label: reason,
			detail: { temporary: Boolean(durationMs), durationMs: durationMs ?? null }
		});
		this.broadcast({ type: 'mode', data: this.getDrivingState() });
		return { abortedTurnIds: aborted.abortedTurnIds };
	}

	resumeAgent(): void {
		if (this.wheelHoldTimer) {
			clearTimeout(this.wheelHoldTimer);
			this.wheelHoldTimer = null;
		}
		this.wheelHeldByOperator = false;
		this.wheelHeldReason = null;
		this.wheelHeldUntilMs = null;
		this.recordGesture({
			kind: 'resume_agent',
			station: this.telemetry.station,
			label: 'Operator handed wheel back to Co-Drive'
		});
		this.broadcast({ type: 'mode', data: this.getDrivingState() });
	}

	/**
	 * Touch or register an agent (external MCP or internal Director) so the
	 * desktop HUD shows live agent presence.
	 */
	touchAgent(input: {
		agentId: string;
		label?: string;
		transport: AgentSessionPresence['transport'];
		status?: AgentPresenceStatus;
		currentAction?: string | null;
	}): AgentSessionPresence {
		this.pruneStaleAgents();
		const id = input.agentId.slice(0, 64);
		const now = new Date().toISOString();
		const existing = this.agents.get(id);
		if (!existing && this.agents.size >= 32) {
			const oldestKey = this.agents.keys().next().value;
			if (oldestKey) this.agents.delete(oldestKey);
		}
		const record: AgentSessionPresence = {
			agentId: id,
			label: (input.label || existing?.label || id).slice(0, 80),
			transport: input.transport,
			status: input.status ?? existing?.status ?? 'idle',
			currentAction:
				input.currentAction !== undefined
					? input.currentAction
					: (existing?.currentAction ?? null),
			connectedAt: existing?.connectedAt ?? now,
			lastSeenAt: now
		};
		this.agents.set(id, record);
		this.broadcast({ type: 'presence', data: { agents: [...this.agents.values()] } });
		return record;
	}

	setAgentCursor(input: {
		agentId: string;
		agentLabel?: string;
		target?: string | null;
		itemId?: string | null;
		xPct?: number;
		yPct?: number;
		caption: string;
		ttlMs?: number;
	}): AgentCursorState {
		if (this.cursorClearTimer) {
			clearTimeout(this.cursorClearTimer);
			this.cursorClearTimer = null;
		}
		const state: AgentCursorState = {
			visible: true,
			agentId: input.agentId,
			agentLabel: input.agentLabel || input.agentId,
			target: input.target ?? null,
			itemId: input.itemId ?? null,
			xPct: Math.min(98, Math.max(2, Number.isFinite(input.xPct) ? Number(input.xPct) : 50)),
			yPct: Math.min(96, Math.max(4, Number.isFinite(input.yPct) ? Number(input.yPct) : 50)),
			caption: input.caption.slice(0, 140),
			updatedAt: new Date().toISOString()
		};
		this.cursor = state;
		this.broadcast({ type: 'cursor', data: state });
		const ttl = Math.min(30_000, Math.max(1_500, input.ttlMs ?? 8_000));
		this.cursorClearTimer = setTimeout(() => {
			this.clearCursor();
		}, ttl);
		this.cursorClearTimer.unref?.();
		return state;
	}

	clearCursor(): void {
		if (this.cursorClearTimer) {
			clearTimeout(this.cursorClearTimer);
			this.cursorClearTimer = null;
		}
		if (this.cursor) {
			this.cursor = null;
			this.broadcast({ type: 'cursor', data: null });
		}
	}

	dispatchUiCommand(input: {
		agentId: string;
		agentLabel?: string;
		type: AgentUiCommand['type'];
		payload: Record<string, unknown>;
	}): AgentUiCommand {
		const cmd: AgentUiCommand = {
			commandId: `uicmd_${randomUUID().replace(/-/g, '').slice(0, 10)}`,
			at: new Date().toISOString(),
			agentId: input.agentId,
			agentLabel: input.agentLabel || input.agentId,
			type: input.type,
			payload: input.payload
		};
		this.broadcast({ type: 'ui_command', data: cmd });
		return cmd;
	}

	ingestTelemetry(patch: {
		station?: string;
		subTab?: string | null;
		selectedItemId?: string | null;
		selectedTitle?: string | null;
		selectedArtist?: string | null;
		selectedHandle?: string | null;
		filter?: string | null;
		search?: string | null;
		dirty?: boolean;
		openDrawers?: string[];
		focusedTarget?: string | null;
		scrollYPct?: number;
		pointer?: Partial<OperatorPointerState> | null;
		player?: Partial<OperatorPlayerState> | null;
		activeCompId?: string | null;
		activeIssueNumber?: number | null;
		activeTopicId?: string | null;
		activeSpreadId?: string | null;
		flipperSpreadIndex?: number | null;
		gestures?: Array<Omit<OperatorGestureEvent, 'seq' | 'at'>>;
	}): OperatorTelemetrySnapshot {
		const now = new Date().toISOString();
		const nextPointer: OperatorPointerState | null = !this.signalsEnabled
			? null
			: patch.pointer === null
				? null
				: patch.pointer
					? {
							xPct: Number(patch.pointer.xPct ?? this.telemetry.pointer?.xPct ?? 0),
							yPct: Number(patch.pointer.yPct ?? this.telemetry.pointer?.yPct ?? 0),
							viewportWidth: Number(
								patch.pointer.viewportWidth ?? this.telemetry.pointer?.viewportWidth ?? 1440
							),
							viewportHeight: Number(
								patch.pointer.viewportHeight ?? this.telemetry.pointer?.viewportHeight ?? 900
							),
							hoveredTarget:
								patch.pointer.hoveredTarget !== undefined
									? patch.pointer.hoveredTarget
									: (this.telemetry.pointer?.hoveredTarget ?? null),
							hoveredItemId:
								patch.pointer.hoveredItemId !== undefined
									? patch.pointer.hoveredItemId
									: (this.telemetry.pointer?.hoveredItemId ?? null),
							hoveredLabel:
								patch.pointer.hoveredLabel !== undefined
									? patch.pointer.hoveredLabel
									: (this.telemetry.pointer?.hoveredLabel ?? null),
							dwellMs: Number(patch.pointer.dwellMs ?? this.telemetry.pointer?.dwellMs ?? 0),
							movedAt: now
						}
					: this.telemetry.pointer;

		const nextPlayer: OperatorPlayerState | null =
			patch.player === null
				? null
				: patch.player
					? {
							variant: patch.player.variant ?? this.telemetry.player?.variant ?? 'branded',
							currentTime: Number(
								patch.player.currentTime ?? this.telemetry.player?.currentTime ?? 0
							),
							duration: Number(patch.player.duration ?? this.telemetry.player?.duration ?? 0),
							isPlaying: Boolean(
								patch.player.isPlaying ?? this.telemetry.player?.isPlaying ?? false
							),
							muted: Boolean(patch.player.muted ?? this.telemetry.player?.muted ?? false)
						}
					: this.telemetry.player;

		this.telemetry = {
			station: patch.station ?? this.telemetry.station,
			subTab: patch.subTab !== undefined ? patch.subTab : this.telemetry.subTab,
			selectedItemId:
				patch.selectedItemId !== undefined ? patch.selectedItemId : this.telemetry.selectedItemId,
			selectedTitle:
				patch.selectedTitle !== undefined ? patch.selectedTitle : this.telemetry.selectedTitle,
			selectedArtist:
				patch.selectedArtist !== undefined ? patch.selectedArtist : this.telemetry.selectedArtist,
			selectedHandle:
				patch.selectedHandle !== undefined ? patch.selectedHandle : this.telemetry.selectedHandle,
			filter: patch.filter !== undefined ? patch.filter : this.telemetry.filter,
			search: patch.search !== undefined ? patch.search : this.telemetry.search,
			dirty: patch.dirty !== undefined ? patch.dirty : this.telemetry.dirty,
			openDrawers: patch.openDrawers ?? this.telemetry.openDrawers,
			focusedTarget:
				patch.focusedTarget !== undefined ? patch.focusedTarget : this.telemetry.focusedTarget,
			scrollYPct: patch.scrollYPct !== undefined ? patch.scrollYPct : this.telemetry.scrollYPct,
			pointer: nextPointer,
			player: nextPlayer,
			activeCompId:
				patch.activeCompId !== undefined ? patch.activeCompId : this.telemetry.activeCompId,
			activeIssueNumber:
				patch.activeIssueNumber !== undefined
					? patch.activeIssueNumber
					: this.telemetry.activeIssueNumber,
			activeTopicId:
				patch.activeTopicId !== undefined ? patch.activeTopicId : this.telemetry.activeTopicId,
			activeSpreadId:
				patch.activeSpreadId !== undefined ? patch.activeSpreadId : this.telemetry.activeSpreadId,
			flipperSpreadIndex:
				patch.flipperSpreadIndex !== undefined
					? patch.flipperSpreadIndex
					: this.telemetry.flipperSpreadIndex,
			signalsEnabled: this.signalsEnabled,
			updatedAt: now
		};

		if (Array.isArray(patch.gestures)) {
			for (const g of patch.gestures) {
				// If an agent is actively driving and the operator clicks/edits/seeks on
				// workspace surfaces (excluding Co-Drive HUD & passive clicks), yield for 5s.
				const anyDriving = [...this.agents.values()].some((a) => a.status === 'driving');
				if (anyDriving && !this.wheelHeldByOperator && !isAutoYieldExemptGesture(g)) {
					this.takeWheel('Yielded automatically to operator input', 5_000);
				}
				this.recordGesture({
					...g,
					station: g.station || this.telemetry.station
				});
			}
		}

		this.broadcast({ type: 'telemetry', data: this.telemetry });
		return this.telemetry;
	}

	recordGesture(input: Omit<OperatorGestureEvent, 'seq' | 'at'>): OperatorGestureEvent {
		const event: OperatorGestureEvent = {
			seq: this.nextSeq(),
			at: new Date().toISOString(),
			...input
		};
		this.recentGestures.push(event);
		if (this.recentGestures.length > 120) {
			this.recentGestures = this.recentGestures.slice(-120);
		}
		this.notifySignalWaiters();
		return event;
	}

	private notifySignalWaiters(): void {
		for (const waiter of [...this.signalWaiters]) {
			const matching = this.recentGestures.filter(
				(g) => g.seq > waiter.afterSeq && (!waiter.kinds || waiter.kinds.has(g.kind))
			);
			if (matching.length > 0) {
				clearTimeout(waiter.timer);
				this.signalWaiters.delete(waiter);
				waiter.resolve(matching);
			}
		}
	}

	/**
	 * Reactive long-poll wait so external MCP agents (or internal background
	 * agents) wake up immediately when the operator sends a chat message,
	 * responds to a prompt, hovers/clicks, or switches videos.
	 */
	waitForSignal(opts: {
		afterSeq?: number;
		timeoutMs?: number;
		kinds?: string[];
	}): Promise<{ timedOut: boolean; seq: number; events: OperatorGestureEvent[]; telemetry: OperatorTelemetrySnapshot }> {
		const afterSeq = opts.afterSeq ?? this.seq;
		const kinds = opts.kinds?.length ? new Set(opts.kinds) : null;
		const immediate = this.recentGestures.filter(
			(g) => g.seq > afterSeq && (!kinds || kinds.has(g.kind))
		);
		if (immediate.length > 0) {
			return Promise.resolve({
				timedOut: false,
				seq: this.seq,
				events: immediate,
				telemetry: this.telemetry
			});
		}
		const timeoutMs = Math.min(25_000, Math.max(250, opts.timeoutMs ?? 12_000));
		return new Promise((resolvePromise) => {
			const waiter: SignalWaiter = {
				afterSeq,
				kinds,
				resolve: (events) => {
					resolvePromise({
						timedOut: false,
						seq: this.seq,
						events,
						telemetry: this.telemetry
					});
				},
				timer: setTimeout(() => {
					this.signalWaiters.delete(waiter);
					resolvePromise({
						timedOut: true,
						seq: this.seq,
						events: [],
						telemetry: this.telemetry
					});
				}, timeoutMs)
			};
			waiter.timer.unref?.();
			this.signalWaiters.add(waiter);
		});
	}

	appendChat(input: {
		sender: 'operator' | 'agent' | 'system';
		agentId?: string;
		agentLabel?: string;
		text: string;
		receipt?: OaeiReceiptEnvelope;
		prompt?: AgentPromptCard;
	}): AgentChatEntry {
		const db = this.ensureDb();
		const entry: AgentChatEntry = {
			id: `chat_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
			seq: this.nextSeq(),
			sender: input.sender,
			...(input.agentId ? { agentId: input.agentId } : {}),
			...(input.agentLabel ? { agentLabel: input.agentLabel } : {}),
			text: input.text,
			createdAt: new Date().toISOString(),
			...(input.receipt ? { receipt: input.receipt } : {}),
			...(input.prompt ? { prompt: input.prompt } : {})
		};
		this.recentChat.push(entry);
		if (this.recentChat.length > 80) {
			this.recentChat = this.recentChat.slice(-80);
		}
		if (db) {
			try {
				db.prepare(
					`INSERT INTO agent_os_chat (id, seq, sender, agent_id, agent_label, text, receipt_json, prompt_json, created_at)
					 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
				).run(
					entry.id,
					entry.seq,
					entry.sender,
					entry.agentId ?? '',
					entry.agentLabel ?? '',
					entry.text,
					entry.receipt ? JSON.stringify(entry.receipt) : '',
					entry.prompt ? JSON.stringify(entry.prompt) : '',
					entry.createdAt
				);
				this.maybePruneRetention(db);
			} catch {
				// Best-effort persistence
			}
		}
		if (entry.sender === 'operator') {
			this.recordGesture({
				kind: 'chat',
				station: this.telemetry.station,
				label: entry.text.slice(0, 120),
				detail: { chatId: entry.id, text: entry.text }
			});
		}
		this.broadcast({ type: 'chat', data: entry });
		return entry;
	}

	recordReceipt(receipt: OaeiReceiptEnvelope): void {
		const db = this.ensureDb();
		this.recentReceipts.unshift(receipt);
		if (this.recentReceipts.length > 60) {
			this.recentReceipts.length = 60;
		}
		if (db) {
			try {
				db.prepare(
					`INSERT OR REPLACE INTO agent_os_receipts
					 (receipt_id, timestamp, agent_id, agent_label, transport, tool, authority_tier, driving_mode, status, latency_ms, envelope_json)
					 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
				).run(
					receipt.receiptId,
					receipt.timestamp,
					receipt.agentId,
					receipt.agentLabel,
					receipt.transport,
					receipt.tool,
					receipt.authorityTier,
					receipt.drivingMode,
					receipt.status,
					receipt.executionLatencyMs,
					JSON.stringify(receipt)
				);
				this.maybePruneRetention(db);
			} catch {
				// Best-effort persistence
			}
		}
		this.broadcast({ type: 'receipt', data: receipt });
	}

	createPrompt(input: {
		kind: 'choice' | 'approval';
		agentId: string;
		agentLabel?: string;
		transport?: AgentSessionPresence['transport'];
		title: string;
		question: string;
		actionName?: string;
		actionArgs?: Record<string, unknown>;
		options: AgentPromptOption[];
	}): AgentPromptCard {
		if (this.pendingPrompts.size >= 100) {
			for (const [key, existing] of this.pendingPrompts.entries()) {
				if (existing.status !== 'pending') {
					this.pendingPrompts.delete(key);
					if (this.pendingPrompts.size < 100) break;
				}
			}
			if (this.pendingPrompts.size >= 100) {
				const oldestKey = this.pendingPrompts.keys().next().value;
				if (oldestKey) this.pendingPrompts.delete(oldestKey);
			}
		}
		const card: AgentPromptCard = {
			promptId: `prm_${randomUUID().replace(/-/g, '').slice(0, 10)}`,
			kind: input.kind,
			agentId: input.agentId,
			agentLabel: input.agentLabel || input.agentId,
			...(input.transport ? { transport: input.transport } : {}),
			title: input.title,
			question: input.question,
			...(input.actionName ? { actionName: input.actionName } : {}),
			...(input.actionArgs ? { actionArgs: input.actionArgs } : {}),
			options: input.options,
			status: 'pending',
			selectedOptionId: null,
			operatorNote: null,
			createdAt: new Date().toISOString(),
			resolvedAt: null,
			consumedAt: null
		};
		this.ensureDb();
		this.pendingPrompts.set(card.promptId, card);
		this.persistPrompt(card);
		this.appendChat({
			sender: 'agent',
			agentId: card.agentId,
			agentLabel: card.agentLabel,
			text: card.question,
			prompt: card
		});
		this.broadcast({ type: 'prompt', data: card });
		return card;
	}

	resolvePromptTransition(
		promptId: string,
		optionId: string,
		operatorNote?: string
	): {
		card: AgentPromptCard | null;
		transitioned: boolean;
		errorCode?: 'prompt_not_found' | 'prompt_already_resolved' | 'invalid_prompt_option';
	} {
		this.ensureDb();
		const card = this.pendingPrompts.get(promptId);
		if (!card) return { card: null, transitioned: false, errorCode: 'prompt_not_found' };
		if (card.status !== 'pending') {
			return { card, transitioned: false, errorCode: 'prompt_already_resolved' };
		}
		if (!card.options.some((opt) => opt.id === optionId)) {
			return { card, transitioned: false, errorCode: 'invalid_prompt_option' };
		}
		const resolved: AgentPromptCard = {
			...card,
			status: 'resolved',
			selectedOptionId: optionId,
			operatorNote: operatorNote ?? null,
			resolvedAt: new Date().toISOString()
		};
		this.pendingPrompts.set(promptId, resolved);
		this.persistPrompt(resolved);
		// Update embedded prompt reference in recentChat and SQLite so resolved state survives restarts
		this.recentChat = this.recentChat.map((entry) => {
			if (entry.prompt?.promptId !== promptId) return entry;
			const db = this.ensureDb();
			if (db) {
				try {
					db.prepare(`UPDATE agent_os_chat SET prompt_json = ? WHERE id = ?`).run(
						JSON.stringify(resolved),
						entry.id
					);
				} catch {
					// Best-effort persistence
				}
			}
			return { ...entry, prompt: resolved };
		});
		// Clear waiting_for_operator presence when no other pending prompts remain for this agent
		const stillWaiting = [...this.pendingPrompts.values()].some(
			(p) => p.agentId === card.agentId && p.status === 'pending'
		);
		const existingAgent = this.agents.get(card.agentId);
		if (!stillWaiting && existingAgent?.status === 'waiting_for_operator') {
			this.touchAgent({
				agentId: existingAgent.agentId,
				label: existingAgent.label,
				transport: existingAgent.transport,
				status: 'idle',
				currentAction: null
			});
		}
		this.recordGesture({
			kind: 'prompt_response',
			station: this.telemetry.station,
			label: `${card.title}: ${optionId}`,
			detail: { promptId, optionId, operatorNote: operatorNote ?? null }
		});
		this.broadcast({ type: 'prompt', data: resolved });
		const waiters = this.promptWaiters.get(promptId) ?? [];
		this.promptWaiters.delete(promptId);
		for (const w of waiters) {
			clearTimeout(w.timer);
			w.resolve(resolved);
		}
		return { card: resolved, transitioned: true };
	}

	resolvePrompt(promptId: string, optionId: string, operatorNote?: string): AgentPromptCard | null {
		return this.resolvePromptTransition(promptId, optionId, operatorNote).card;
	}

	/**
	 * Atomically validate and consume a single-use approval prompt, binding it to
	 * the approving action name, canonical argument JSON, agentId, and 15-minute TTL.
	 */
	consumeApprovedPrompt(
		promptId: string,
		actionName: string,
		argsObj: Record<string, unknown>,
		agentId: string
	): boolean {
		this.ensureDb();
		const card = this.pendingPrompts.get(promptId);
		if (!card) return false;
		if (card.kind !== 'approval' || card.status !== 'resolved') return false;
		if (card.selectedOptionId !== 'approve') return false;
		if (card.consumedAt) return false;
		if (card.actionName !== actionName) return false;
		if (card.agentId !== agentId) return false;
		if (card.resolvedAt && Date.now() - Date.parse(card.resolvedAt) > 15 * 60_000) return false;
		const expectedArgs = canonicalJsonStringify(card.actionArgs ?? {});
		const actualArgs = canonicalJsonStringify(argsObj ?? {});
		if (expectedArgs !== actualArgs) return false;
		const consumed: AgentPromptCard = { ...card, consumedAt: new Date().toISOString() };
		this.pendingPrompts.set(promptId, consumed);
		this.persistPrompt(consumed);
		return true;
	}

	getPrompt(promptId: string): AgentPromptCard | null {
		this.ensureDb();
		return this.pendingPrompts.get(promptId) ?? null;
	}

	waitForPrompt(promptId: string, timeoutMs = 20_000): Promise<AgentPromptCard | null> {
		const existing = this.pendingPrompts.get(promptId);
		if (!existing) return Promise.resolve(null);
		if (existing.status !== 'pending') return Promise.resolve(existing);
		const clamped = Math.min(25_000, Math.max(500, timeoutMs));
		return new Promise((resolvePromise) => {
			const timer = setTimeout(() => {
				const list = (this.promptWaiters.get(promptId) ?? []).filter((w) => w.timer !== timer);
				if (list.length === 0) this.promptWaiters.delete(promptId);
				else this.promptWaiters.set(promptId, list);
				resolvePromise(this.pendingPrompts.get(promptId) ?? null);
			}, clamped);
			timer.unref?.();
			const list = this.promptWaiters.get(promptId) ?? [];
			list.push({ resolve: resolvePromise, timer });
			this.promptWaiters.set(promptId, list);
		});
	}

	close(): void {
		this.abortTurn(undefined, 'Session hub closed');
		if (this.cursorClearTimer) clearTimeout(this.cursorClearTimer);
		if (this.wheelHoldTimer) clearTimeout(this.wheelHoldTimer);
		for (const timer of this.turnClearTimers.values()) clearTimeout(timer);
		this.turnClearTimers.clear();
		for (const w of this.signalWaiters) clearTimeout(w.timer);
		this.signalWaiters.clear();
		for (const list of this.promptWaiters.values()) {
			for (const w of list) clearTimeout(w.timer);
		}
		this.promptWaiters.clear();
		this.db?.close();
		this.db = null;
	}
}

let singleton: AgentOsSessionHub | null = null;

export function getAgentOsHub(): AgentOsSessionHub {
	if (!singleton) singleton = new AgentOsSessionHub();
	return singleton;
}
