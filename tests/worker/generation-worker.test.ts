// SPDX-License-Identifier: MIT
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import type { GenerationState } from '../../src/lib/server/generation/state';
import type {
	GenerationSpec,
	ProviderSubmissionOutcome
} from '../../src/lib/server/generation/types';
import type { MediaGenerationProvider } from '../../src/lib/server/generation/types';
import { verifyAssetCapability } from '../../workers/assets/capability';
import {
	GENERATION_QUEUE_SCHEMA,
	GENERATION_WORKFLOW_SCHEMA,
	GenerationWorkerError,
	type CustodyMarker,
	type GenerationWorkflowParams,
	type SafeProviderObservation
} from '../../workers/generation/contracts';
import type {
	GenerationBudgetSettlementFinding,
	GenerationJobRecord,
	GenerationLedgerPort
} from '../../workers/generation/ledger';
import type { MediaQualityDecision } from '../../workers/generation/media-quality';
import {
	assertProviderAdmission,
	extractProviderOriginEvidence,
	LiveGenerationProvider,
	type GenerationProviderPort
} from '../../workers/generation/provider';
import {
	dispatchGenerationMessage,
	type WorkflowDispatchPort
} from '../../workers/generation/queue';
import {
	runGenerationWorkflow,
	settleTerminalBudget,
	type GenerationRuntimeEnv,
	type WorkflowStepPort
} from '../../workers/generation/workflow';

const PARAMS: GenerationWorkflowParams = {
	schema: GENERATION_QUEUE_SCHEMA,
	workflowSchema: GENERATION_WORKFLOW_SCHEMA,
	queueMessageId: 'queue-message-1',
	jobId: 'bumper-001',
	idempotencyKey: 'bumper-001-key',
	revisionSnapshotSha256: 'a'.repeat(64),
	approvedMaxUsd: 1,
	spec: {
		kind: 'text-to-video',
		prompt: 'Eight second channel ident',
		output: {
			raster: 'hd-720',
			aspectRatio: '16:9',
			duration: 8,
			container: 'mp4',
			generateAudio: true,
			watermark: false,
			returnLastFrame: false
		}
	},
	submissionContext: { safetyIdentifier: 'actor-fixture' }
};

const CUSTODY: CustodyMarker = {
	schema: 'media-studio-output-custody/v1',
	jobId: PARAMS.jobId,
	providerJobId: 'provider-1',
	objectKey: 'generation/bumper-001/provider-1/output.mp4',
	markerKey: 'generation/bumper-001/provider-1/output.custody.json',
	sha256: 'b'.repeat(64),
	byteLength: 10,
	contentType: 'video/mp4',
	r2Version: 'version-1',
	r2Etag: 'etag-1',
	storedAt: '2026-08-31T00:00:00.000Z'
};

const PASSED_QUALITY: MediaQualityDecision = {
	status: 'passed',
	source: CUSTODY,
	delivery: CUSTODY,
	inspection: {
		container: 'mp4',
		contentType: 'video/mp4',
		videoCodec: 'h264',
		pixelFormat: 'yuv420p',
		audioCodec: 'aac',
		width: 1280,
		height: 720,
		durationSeconds: 8,
		framesPerSecond: 24,
		decodedFrameCount: 120,
		audioStreamCount: 1,
		containerIntegrity: 'verified',
		decodeIntegrity: 'verified',
		corruptionDetected: false,
		truncationDetected: false
	},
	qualityReportSha256: 'c'.repeat(64),
	provenanceSha256: 'd'.repeat(64),
	inspectorId: 'test-quality-gate',
	inspectorVersion: '1.0.0',
	recordedAt: '2026-08-31T00:01:00.000Z',
	reasonCode: 'media_quality_passed',
	evidenceJson: '{"status":"passed"}'
};

function makeRecord(overrides: Partial<GenerationJobRecord> = {}): GenerationJobRecord {
	return {
		jobId: PARAMS.jobId,
		idempotencyKey: PARAMS.idempotencyKey,
		workflowInstanceId: `generation-${PARAMS.jobId}`,
		state: 'admitted',
		revision: 0,
		paidSubmitCount: 0,
		providerCallAttempts: 0,
		...overrides
	};
}

class FakeLedger implements GenerationLedgerPort {
	record = makeRecord();
	readonly deliveries: Array<{ disposition: string; failureClass?: string }> = [];
	paidClaims = 0;
	providerCallClaims = 0;
	reconciliations = 0;
	releases = 0;
	readonly releaseFindings: GenerationBudgetSettlementFinding[] = [];
	readonly releaseReasons: string[] = [];

	constructor(initial?: Partial<GenerationJobRecord>) {
		this.record = makeRecord(initial);
	}

	async ensureJob(): Promise<GenerationJobRecord> {
		return { ...this.record };
	}

	async recordQueueDelivery(input: { disposition: string; failureClass?: string }): Promise<void> {
		this.deliveries.push({
			disposition: input.disposition,
			...(input.failureClass ? { failureClass: input.failureClass } : {})
		});
	}

	async claimPaidSubmission(): Promise<boolean> {
		if (this.record.state !== 'admitted' || this.record.paidSubmitCount !== 0) return false;
		this.paidClaims += 1;
		this.record = {
			...this.record,
			state: 'submission_started',
			revision: this.record.revision + 1,
			paidSubmitCount: 1
		};
		return true;
	}

	async beginProviderCall(): Promise<boolean> {
		if (this.record.providerCallAttempts !== 0) return false;
		this.providerCallClaims += 1;
		this.record = { ...this.record, providerCallAttempts: 1 };
		return true;
	}

	async recordSubmissionOutcome(
		_jobId: string,
		outcome: ProviderSubmissionOutcome
	): Promise<GenerationJobRecord> {
		if (outcome.outcome === 'accepted') {
			this.record = {
				...this.record,
				state: 'submitted',
				revision: this.record.revision + 1,
				providerJobId: outcome.providerJobId
			};
		} else {
			this.record = {
				...this.record,
				state: outcome.outcome === 'submission_unknown' ? 'submission_unknown' : 'failed',
				revision: this.record.revision + 1
			};
		}
		return { ...this.record };
	}

	async getJob(): Promise<GenerationJobRecord> {
		return { ...this.record };
	}

	async recordProviderObservation(
		_jobId: string,
		observation: SafeProviderObservation
	): Promise<GenerationJobRecord> {
		const state: GenerationState =
			observation.status === 'queued'
				? 'queued'
				: observation.status === 'running'
					? 'running'
					: observation.status === 'succeeded'
						? 'succeeded_pending_ingest'
						: observation.status === 'cancelled'
							? 'cancelled'
							: 'failed';
		this.record = { ...this.record, state, revision: this.record.revision + 1 };
		return { ...this.record };
	}

	async reconcileBudget(): Promise<void> {
		this.reconciliations += 1;
	}

	async releaseBudget(
		_jobId: string,
		reason: string,
		finding?: GenerationBudgetSettlementFinding
	): Promise<void> {
		this.releases += 1;
		this.releaseReasons.push(reason);
		if (finding) this.releaseFindings.push(finding);
	}

	async markIngesting(): Promise<GenerationJobRecord> {
		this.record = { ...this.record, state: 'ingesting', revision: this.record.revision + 1 };
		return { ...this.record };
	}

	async markCancellationUnknown(): Promise<GenerationJobRecord> {
		this.record = {
			...this.record,
			state: 'cancellation_unknown',
			revision: this.record.revision + 1
		};
		return { ...this.record };
	}

	async recordRawCustody(_jobId: string, marker: CustodyMarker): Promise<GenerationJobRecord> {
		this.record = {
			...this.record,
			rawCustody: marker
		};
		return { ...this.record };
	}

	async recordQualityDecision(
		_jobId: string,
		decision: MediaQualityDecision
	): Promise<GenerationJobRecord> {
		this.record = {
			...this.record,
			state: decision.status === 'passed' ? 'ready_for_review' : 'quarantined',
			revision: this.record.revision + 1,
			...(decision.failureClass ? { failureClass: decision.failureClass } : {})
		};
		return { ...this.record };
	}

	async markFailed(_jobId: string, failureClass: string): Promise<GenerationJobRecord> {
		this.record = {
			...this.record,
			state: 'failed',
			failureClass,
			revision: this.record.revision + 1
		};
		return { ...this.record };
	}
}

class ImmediateStep implements WorkflowStepPort {
	readonly names: string[] = [];
	readonly sleeps: number[] = [];

	async do<T extends Rpc.Serializable<T>>(name: string, callback: () => Promise<T>): Promise<T> {
		this.names.push(name);
		return callback();
	}

	async sleep(name: string, durationMs: number): Promise<void> {
		this.names.push(name);
		this.sleeps.push(durationMs);
	}
}

function runtimeEnv(mode: 'fixture' | 'live' = 'fixture'): GenerationRuntimeEnv {
	return {
		PROVIDER_MODE: mode,
		MAX_DAILY_SPEND_USD: mode === 'fixture' ? '0' : '5',
		SEEDANCE_API_BASE_URL: 'https://provider.example',
		SEEDANCE_USD_PER_MILLION_COMPLETION_TOKENS: mode === 'fixture' ? '0' : '1',
		STUDIO_DB: undefined as never,
		STUDIO_MEDIA: undefined as never
	};
}

function observation(status: SafeProviderObservation['status']): SafeProviderObservation {
	return {
		providerJobId: 'provider-1',
		model: 'fixture-video-v1',
		status,
		createdAt: 1,
		updatedAt: 2
	};
}

describe('generation worker contracts', () => {
	it('runs fixture mode without credentials and preserves 30 second durable poll sleeps', async () => {
		const ledger = new FakeLedger();
		const step = new ImmediateStep();
		let submits = 0;
		const polls: SafeProviderObservation['status'][] = ['queued', 'running', 'succeeded'];
		const provider: GenerationProviderPort = {
			mode: 'fixture',
			async requestCancellation() {
				throw new Error('cancellation is unused');
			},
			async submit() {
				submits += 1;
				return { outcome: 'accepted', providerJobId: 'provider-1' };
			},
			async inspectAndCustody({ pollNumber }) {
				const status = polls[pollNumber] ?? 'succeeded';
				return {
					observation: observation(status),
					...(status === 'succeeded' ? { custody: CUSTODY } : {})
				};
			}
		};

		const workflowResult = await runGenerationWorkflow(PARAMS, {
			env: runtimeEnv(),
			ledger,
			step,
			providerFactory: () => provider,
			qualityGateFactory: () => ({
				async inspectOrFinish() {
					return PASSED_QUALITY;
				}
			})
		});

		expect(workflowResult.state).toBe('ready_for_review');
		expect(submits).toBe(1);
		expect(ledger.paidClaims).toBe(1);
		expect(ledger.providerCallClaims).toBe(1);
		expect(step.sleeps).toEqual([30_000, 30_000]);
		expect(step.names).toContain('record-raw-r2-custody');
		expect(step.names).toContain('inspect-or-finish-media');
		expect(step.names).toContain('record-media-quality-decision');
	});

	it('quarantines immutable raw custody when an explicit media quality service is unavailable', async () => {
		const ledger = new FakeLedger();
		const provider: GenerationProviderPort = {
			mode: 'fixture',
			async requestCancellation() {
				throw new Error('cancellation is unused');
			},
			async submit() {
				return { outcome: 'accepted', providerJobId: 'provider-1' };
			},
			async inspectAndCustody() {
				return { observation: observation('succeeded'), custody: CUSTODY };
			}
		};

		const workflowResult = await runGenerationWorkflow(PARAMS, {
			env: runtimeEnv(),
			ledger,
			step: new ImmediateStep(),
			providerFactory: () => provider
		});

		expect(workflowResult.state).toBe('quarantined');
		expect(ledger.record.rawCustody).toEqual(CUSTODY);
		expect(ledger.record.failureClass).toBe('media_quality_service_unavailable');
	});

	it('stops as submission_unknown without issuing a second paid call', async () => {
		const ledger = new FakeLedger({
			state: 'submission_started',
			paidSubmitCount: 1,
			providerCallAttempts: 1
		});
		let submits = 0;
		const provider: GenerationProviderPort = {
			mode: 'fixture',
			async requestCancellation() {
				throw new Error('cancellation is unused');
			},
			async submit() {
				submits += 1;
				return { outcome: 'accepted', providerJobId: 'should-not-exist' };
			},
			async inspectAndCustody() {
				throw new Error('must not poll');
			}
		};

		const workflowResult = await runGenerationWorkflow(PARAMS, {
			env: runtimeEnv(),
			ledger,
			step: new ImmediateStep(),
			providerFactory: () => provider
		});

		expect(workflowResult.state).toBe('submission_unknown');
		expect(submits).toBe(0);
		expect(ledger.providerCallClaims).toBe(0);
		// The paid call may have started, so the reservation must not stay live:
		// capacity is released and the unknown spend is receipted.
		expect(ledger.releases).toBe(1);
		expect(ledger.releaseReasons).toEqual(['provider_submission_unknown']);
		expect(ledger.releaseFindings).toEqual([
			expect.objectContaining({ class: 'generation_cost_unrecorded' })
		]);
	});

	it('refuses live mode when either spend or secret authority is absent', () => {
		expect(() =>
			assertProviderAdmission({ ...runtimeEnv('live'), MAX_DAILY_SPEND_USD: '0' }, 1)
		).toThrowError(expect.objectContaining({ errorClass: 'live_spend_ceiling_zero' }));
		expect(() => assertProviderAdmission(runtimeEnv('live'), 1)).toThrowError(
			expect.objectContaining({ errorClass: 'live_provider_secret_missing' })
		);
	});

	it('projects missing live credentials as a durable failure without a provider call', async () => {
		const ledger = new FakeLedger();
		let providerFactories = 0;
		const workflowResult = await runGenerationWorkflow(PARAMS, {
			env: runtimeEnv('live'),
			ledger,
			step: new ImmediateStep(),
			providerFactory: () => {
				providerFactories += 1;
				throw new Error('must not construct without admission');
			}
		});

		expect(workflowResult.state).toBe('failed');
		expect(ledger.record.failureClass).toBe('live_provider_secret_missing');
		expect(providerFactories).toBe(0);
		expect(ledger.providerCallClaims).toBe(0);
	});

	it('releases the reservation when a provider terminal failure ends the job', async () => {
		const ledger = new FakeLedger();
		const provider: GenerationProviderPort = {
			mode: 'fixture',
			async requestCancellation() {
				throw new Error('cancellation is unused');
			},
			async submit() {
				return { outcome: 'accepted', providerJobId: 'provider-1' };
			},
			async inspectAndCustody() {
				throw new GenerationWorkerError('provider_poll_failed', 'poll exploded', true);
			}
		};

		const workflowResult = await runGenerationWorkflow(PARAMS, {
			env: runtimeEnv(),
			ledger,
			step: new ImmediateStep(),
			providerFactory: () => provider
		});

		expect(workflowResult.state).toBe('failed');
		expect(ledger.record.failureClass).toBe('provider_poll_failed');
		expect(ledger.releases).toBe(1);
		expect(ledger.reconciliations).toBe(0);
	});

	it('settles the reservation with a classified finding when cancellation outcome is unknown', async () => {
		const ledger = new FakeLedger({
			state: 'cancel_requested',
			paidSubmitCount: 1,
			providerCallAttempts: 1,
			providerJobId: 'provider-1'
		});
		const provider: GenerationProviderPort = {
			mode: 'fixture',
			async submit() {
				throw new Error('must not submit');
			},
			async requestCancellation(providerJobId) {
				return {
					outcome: 'cancellation_unknown',
					message: 'Provider cancellation state could not be confirmed',
					previousSnapshot: {
						providerJobId,
						model: 'fixture-video-v1',
						status: 'running',
						createdAt: 1,
						updatedAt: 2
					}
				};
			},
			async inspectAndCustody() {
				throw new Error('must not poll');
			}
		};

		const workflowResult = await runGenerationWorkflow(PARAMS, {
			env: runtimeEnv(),
			ledger,
			step: new ImmediateStep(),
			providerFactory: () => provider
		});

		// The terminal state must not survive with a live reservation: the last
		// known snapshot carries no priceable usage, so capacity is released and
		// the unknown spend is receipted as a classified finding.
		expect(workflowResult.state).toBe('cancellation_unknown');
		expect(ledger.releases).toBe(1);
		expect(ledger.reconciliations).toBe(0);
		expect(ledger.releaseReasons).toEqual(['provider_cancellation_unknown']);
		expect(ledger.releaseFindings).toEqual([
			expect.objectContaining({ class: 'generation_cost_unrecorded' })
		]);
	});

	it('repairs an unsettled cancellation_unknown reservation on replay', async () => {
		const ledger = new FakeLedger({
			state: 'cancellation_unknown',
			paidSubmitCount: 1,
			providerCallAttempts: 1,
			providerJobId: 'provider-1'
		});
		const step = new ImmediateStep();

		const workflowResult = await runGenerationWorkflow(PARAMS, {
			env: runtimeEnv(),
			ledger,
			step,
			providerFactory: () => {
				throw new Error('must not construct a provider on a terminal replay');
			}
		});

		expect(workflowResult.state).toBe('cancellation_unknown');
		expect(step.names).toContain('settle-cancellation_unknown-replay');
		expect(ledger.releases).toBe(1);
		expect(ledger.releaseFindings).toEqual([
			expect.objectContaining({ class: 'generation_cost_unrecorded' })
		]);
	});

	it('settles a succeeded terminal with no usage as unpriced instead of stranding the job ingesting', async () => {
		const ledger = new FakeLedger();
		const step = new ImmediateStep();
		const provider: GenerationProviderPort = {
			mode: 'live',
			async requestCancellation() {
				throw new Error('cancellation is unused');
			},
			async submit() {
				return { outcome: 'accepted', providerJobId: 'provider-1' };
			},
			async inspectAndCustody() {
				return { observation: observation('succeeded'), custody: CUSTODY };
			}
		};

		const workflowResult = await runGenerationWorkflow(PARAMS, {
			env: { ...runtimeEnv('live'), SEEDANCE_API_KEY: 'test-key' },
			ledger,
			step,
			providerFactory: () => provider,
			qualityGateFactory: () => ({
				async inspectOrFinish() {
					return PASSED_QUALITY;
				}
			})
		});

		expect(workflowResult.state).toBe('ready_for_review');
		expect(step.names).toContain('reconcile-success-budget');
		expect(ledger.record.rawCustody).toEqual(CUSTODY);
		expect(ledger.releases).toBe(1);
		expect(ledger.reconciliations).toBe(0);
		expect(ledger.releaseFindings).toEqual([
			expect.objectContaining({ class: 'generation_cost_unpriced' })
		]);
	});

	it('records known usage as a generation_cost_unpriced finding when terminal pricing is unavailable', async () => {
		const ledger = new FakeLedger();

		await settleTerminalBudget({
			env: { ...runtimeEnv('live'), SEEDANCE_USD_PER_MILLION_COMPLETION_TOKENS: '0' },
			ledger,
			step: new ImmediateStep(),
			jobId: PARAMS.jobId,
			observation: {
				...observation('failed'),
				usage: { completionTokens: 7, totalTokens: 11 }
			},
			reason: 'provider_failed',
			missingUsageClass: 'generation_cost_unrecorded',
			stepName: 'settle-terminal-pricing-unavailable'
		});

		// Known usage is retained on the finding and capacity is released; it is
		// never discarded because pricing is misconfigured.
		expect(ledger.reconciliations).toBe(0);
		expect(ledger.releases).toBe(1);
		expect(ledger.releaseFindings).toEqual([
			expect.objectContaining({
				class: 'generation_cost_unpriced',
				completionTokens: 7,
				totalTokens: 11
			})
		]);
	});

	it('reconciles priceable terminal usage instead of releasing', async () => {
		const ledger = new FakeLedger();

		await settleTerminalBudget({
			env: runtimeEnv('live'),
			ledger,
			step: new ImmediateStep(),
			jobId: PARAMS.jobId,
			observation: {
				...observation('failed'),
				usage: { completionTokens: 7, totalTokens: 11 }
			},
			reason: 'provider_failed',
			missingUsageClass: 'generation_cost_unrecorded',
			stepName: 'settle-terminal-priceable'
		});

		expect(ledger.reconciliations).toBe(1);
		expect(ledger.releases).toBe(0);
		expect(ledger.releaseFindings).toEqual([]);
	});

	it('settles a provider submission_unknown terminal with a classified finding', async () => {
		const ledger = new FakeLedger();
		const provider: GenerationProviderPort = {
			mode: 'fixture',
			async requestCancellation() {
				throw new Error('cancellation is unused');
			},
			async submit() {
				return {
					outcome: 'submission_unknown',
					evidence: {
						reason: 'network_failure',
						message: 'Provider did not answer the paid submission'
					}
				};
			},
			async inspectAndCustody() {
				throw new Error('must not poll');
			}
		};

		const workflowResult = await runGenerationWorkflow(PARAMS, {
			env: runtimeEnv(),
			ledger,
			step: new ImmediateStep(),
			providerFactory: () => provider
		});

		expect(workflowResult.state).toBe('submission_unknown');
		expect(ledger.releases).toBe(1);
		expect(ledger.releaseReasons).toEqual(['provider_submission_unknown']);
		expect(ledger.releaseFindings).toEqual([
			expect.objectContaining({ class: 'generation_cost_unrecorded' })
		]);
	});

	it('mints a fresh v2 reference capability only when delayed execution reaches provider submit', async () => {
		const executionTime = new Date('2026-09-01T18:00:00.000Z');
		const signingMaterial = 'fixture-worker-reference-capability-material';
		const stableParams: GenerationWorkflowParams = {
			...PARAMS,
			spec: {
				kind: 'reference-to-video',
				intent: 'create',
				prompt: 'Create a precise channel ident using the approved character reference.',
				references: [
					{
						kind: 'image',
						assetId: 'ref-delayed-1',
						projectId: 'channel-bumper-live',
						sha256: 'e'.repeat(64)
					}
				],
				output: PARAMS.spec.output
			}
		};
		expect(JSON.stringify(stableParams)).not.toContain('/asset/');
		expect(JSON.stringify(stableParams)).not.toContain('deliveryUrl');
		const referenceRow = {
			asset_id: 'ref-delayed-1',
			tenant_ref: 'musicvideoshow',
			project_id: 'channel-bumper-live',
			sha256: 'e'.repeat(64),
			byte_length: 4096,
			media_type: 'image/png' as const,
			width: 640,
			height: 480,
			object_key: 'reference/musicvideoshow/channel-bumper-live/ref-delayed-1/source.png'
		};
		const liveEnv = {
			...runtimeEnv('live'),
			SEEDANCE_API_KEY: 'test-key',
			ASSET_BROKER_BASE_URL: 'https://studio-assets-dev.musicvideoshow.ai',
			ASSET_BROKER_SECRET: signingMaterial,
			MEDIA_ASSET_CAPABILITY_TTL_SECONDS: '900',
			STUDIO_DB: {
				prepare() {
					return {
						bind() {
							return {
								async first() {
									return referenceRow;
								}
							};
						}
					};
				}
			} as unknown as D1Database
		};
		let providerSpec: GenerationSpec | undefined;
		const provider: GenerationProviderPort = {
			mode: 'live',
			async requestCancellation() {
				throw new Error('cancellation is unused');
			},
			async submit(spec) {
				providerSpec = spec;
				return { outcome: 'accepted', providerJobId: 'provider-1' };
			},
			async inspectAndCustody() {
				return {
					observation: {
						...observation('succeeded'),
						usage: { completionTokens: 1, totalTokens: 1 }
					},
					custody: CUSTODY
				};
			}
		};
		const workflowResult = await runGenerationWorkflow(stableParams, {
			env: liveEnv,
			ledger: new FakeLedger(),
			step: new ImmediateStep(),
			providerFactory: () => provider,
			now: () => executionTime,
			qualityGateFactory: () => ({
				async inspectOrFinish() {
					return PASSED_QUALITY;
				}
			})
		});
		expect(workflowResult.state).toBe('ready_for_review');
		if (!providerSpec || providerSpec.kind !== 'reference-to-video') {
			throw new Error('expected materialized reference provider spec');
		}
		const deliveryUrl = new URL(providerSpec.references[0].deliveryUrl);
		const token = decodeURIComponent(deliveryUrl.pathname.slice('/asset/'.length));
		const executionSeconds = Math.floor(executionTime.getTime() / 1000);
		const claims = await verifyAssetCapability(token, signingMaterial, executionSeconds);
		expect(claims).toMatchObject({
			v: 2,
			tenantRef: 'musicvideoshow',
			projectId: 'channel-bumper-live',
			assetId: 'ref-delayed-1',
			sha256: 'e'.repeat(64),
			expiresAt: executionSeconds + 900
		});
		expect(claims.expiresAt).toBeGreaterThan(executionSeconds);
	});

	it('honors a durable cancellation request without another paid submission', async () => {
		const ledger = new FakeLedger({
			state: 'cancel_requested',
			paidSubmitCount: 1,
			providerCallAttempts: 1,
			providerJobId: 'provider-1'
		});
		let cancellationCalls = 0;
		const provider: GenerationProviderPort = {
			mode: 'fixture',
			async submit() {
				throw new Error('must not submit');
			},
			async requestCancellation(providerJobId) {
				cancellationCalls += 1;
				return {
					outcome: 'confirmed',
					snapshot: {
						providerJobId,
						model: 'fixture-video-v1',
						status: 'cancelled',
						createdAt: 1,
						updatedAt: 2
					}
				};
			},
			async inspectAndCustody() {
				throw new Error('must not poll');
			}
		};

		const workflowResult = await runGenerationWorkflow(PARAMS, {
			env: runtimeEnv(),
			ledger,
			step: new ImmediateStep(),
			providerFactory: () => provider
		});

		expect(workflowResult.state).toBe('cancelled');
		expect(cancellationCalls).toBe(1);
		expect(ledger.providerCallClaims).toBe(0);
	});

	it('acknowledges duplicate queue delivery only after the existing workflow is observed', async () => {
		const ledger = new FakeLedger();
		const workflow: WorkflowDispatchPort = {
			async create() {
				throw new Error('instance already exists');
			},
			async status() {
				return 'running';
			}
		};
		const disposition = await dispatchGenerationMessage({
			body: PARAMS,
			messageId: 'duplicate-message',
			attempts: 2,
			ledger,
			workflow
		});

		expect(disposition).toBe('duplicate');
		expect(ledger.deliveries.map((delivery) => delivery.disposition)).toEqual([
			'dispatching',
			'duplicate'
		]);
	});

	it('classifies an unobservable workflow dispatch for retry and eventual DLQ handling', async () => {
		const ledger = new FakeLedger();
		const workflow: WorkflowDispatchPort = {
			async create() {
				throw new Error('workflow control plane unavailable');
			},
			async status() {
				return 'unknown';
			}
		};

		await expect(
			dispatchGenerationMessage({
				body: PARAMS,
				messageId: 'retry-message',
				attempts: 1,
				ledger,
				workflow
			})
		).rejects.toMatchObject({ errorClass: 'workflow_dispatch_failed', retryable: true });
		expect(ledger.deliveries.at(-1)).toEqual({
			disposition: 'retry',
			failureClass: 'workflow_dispatch_failed'
		});
	});

	it('classifies malformed queue payloads as terminal', async () => {
		const ledger = new FakeLedger();
		const workflow: WorkflowDispatchPort = {
			async create() {
				throw new Error('must not dispatch');
			},
			async status() {
				return 'unknown';
			}
		};
		const disposition = await dispatchGenerationMessage({
			body: { schema: 'unknown' },
			messageId: 'invalid-message',
			attempts: 1,
			ledger,
			workflow
		});

		expect(disposition).toBe('invalid');
		expect(ledger.deliveries).toEqual([
			{ disposition: 'invalid', failureClass: 'queue_message_invalid' }
		]);
	});

	it('exports a classified error contract', () => {
		const error = new GenerationWorkerError('d1_unavailable', 'offline', true);
		expect(error).toMatchObject({ name: 'GenerationWorkerError', retryable: true });
	});

	it('rejects a provider output host that resolves to a private address before media fetch', async () => {
		let outputFetches = 0;
		const provider: MediaGenerationProvider = {
			async submit() {
				return { outcome: 'accepted', providerJobId: 'provider-1' };
			},
			async inspect() {
				return {
					providerJobId: 'provider-1',
					model: 'live-model',
					status: 'succeeded',
					createdAt: 1,
					updatedAt: 2,
					output: { videoUrl: 'https://output.provider.example/video.mp4' }
				};
			},
			async requestCancellation() {
				return {
					outcome: 'rejected',
					error: { message: 'unused', retryable: false }
				};
			}
		};
		const fetcher: typeof fetch = async () => {
			outputFetches += 1;
			return new Response('must not fetch');
		};
		const live = new LiveGenerationProvider(
			provider,
			fetcher,
			{ allowedHostSuffixes: ['provider.example'] },
			async () => ['127.0.0.1']
		);

		await expect(
			live.inspectAndCustody({
				providerJobId: 'provider-1',
				jobId: 'bumper-private-address',
				pollNumber: 0,
				bucket: undefined as never
			})
		).rejects.toMatchObject({ errorClass: 'provider_output_disallowed', retryable: false });
		expect(outputFetches).toBe(0);
	});

	it('persists only supplied safe provider-origin headers as unsigned custody evidence', async () => {
		const provider: MediaGenerationProvider = {
			async submit() {
				return { outcome: 'accepted', providerJobId: 'provider-origin-1' };
			},
			async inspect() {
				return {
					providerJobId: 'provider-origin-1',
					model: 'live-model',
					status: 'succeeded',
					createdAt: 1,
					updatedAt: 2,
					output: { videoUrl: 'https://output.provider.example/video.mp4' }
				};
			},
			async requestCancellation() {
				return { outcome: 'rejected', error: { message: 'unused', retryable: false } };
			}
		};
		const bytes = new TextEncoder().encode('provider-output');
		const live = new LiveGenerationProvider(
			provider,
			async () =>
				new Response(bytes, {
					headers: {
						'content-type': 'video/mp4',
						'content-length': String(bytes.byteLength),
						etag: '"provider-etag"',
						'content-digest': `sha-256=:${'A'.repeat(44)}:`,
						'last-modified': 'Sun, 31 Aug 2026 00:00:00 GMT',
						authorization: 'must-not-be-preserved'
					}
				}),
			{ allowedHostSuffixes: ['provider.example'], maxBytes: 1_024 },
			async () => ['93.184.216.34']
		);

		const result = await live.inspectAndCustody({
			providerJobId: 'provider-origin-1',
			jobId: 'bumper-provider-origin',
			pollNumber: 0,
			bucket: env.STUDIO_MEDIA
		});
		const marker = result.custody!;
		expect(marker.originEvidence).toMatchObject({
			schema: 'media-studio-provider-origin-evidence/v1',
			evidenceKind: 'unsigned-http-origin-signals',
			signedC2paClaim: false,
			providerModel: 'live-model',
			outputHost: 'output.provider.example',
			responseHeaders: {
				etag: '"provider-etag"',
				contentDigest: `sha-256=:${'A'.repeat(44)}:`,
				lastModified: 'Sun, 31 Aug 2026 00:00:00 GMT'
			}
		});
		expect(JSON.stringify(marker.originEvidence)).not.toContain('authorization');
		const persisted = await env.STUDIO_MEDIA.get(marker.markerKey);
		expect(await persisted?.json()).toMatchObject({ originEvidence: marker.originEvidence });
	});

	it('does not synthesize origin evidence when the provider supplies no recognized signal', () => {
		expect(
			extractProviderOriginEvidence({
				headers: new Headers({ authorization: 'not-evidence' }),
				providerModel: 'live-model',
				outputHost: 'output.provider.example',
				observedAt: '2026-08-31T00:00:00.000Z'
			})
		).toBeUndefined();
	});
});
