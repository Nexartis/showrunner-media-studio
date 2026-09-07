// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="./worker-configuration.d.ts" />
import {
	GENERATION_WORKFLOW_SCHEMA,
	GenerationWorkerError,
	parseGenerationQueueMessage,
	workflowInstanceId,
	type GenerationQueueMessage,
	type GenerationWorkflowParams
} from './contracts';
import { D1GenerationLedger, type GenerationLedgerPort } from './ledger';

const QUEUE_RETRY_DELAY_SECONDS = 30;

export interface WorkflowDispatchPort {
	create(input: { id: string; params: GenerationWorkflowParams }): Promise<void>;
	status(id: string): Promise<string>;
}

export type QueueDisposition = 'created' | 'duplicate' | 'invalid' | 'retry';

export async function dispatchGenerationMessage(input: {
	body: unknown;
	messageId: string;
	attempts: number;
	ledger: GenerationLedgerPort;
	workflow: WorkflowDispatchPort;
}): Promise<QueueDisposition> {
	let parsed: GenerationQueueMessage;
	try {
		parsed = parseGenerationQueueMessage(input.body);
	} catch (error) {
		if (!(error instanceof GenerationWorkerError)) throw error;
		await input.ledger.recordQueueDelivery({
			messageId: input.messageId,
			attempts: input.attempts,
			disposition: 'invalid',
			failureClass: error.errorClass
		});
		return 'invalid';
	}

	const instanceId = workflowInstanceId(parsed.jobId);
	const params: GenerationWorkflowParams = {
		...parsed,
		workflowSchema: GENERATION_WORKFLOW_SCHEMA,
		queueMessageId: input.messageId
	};
	await input.ledger.recordQueueDelivery({
		messageId: input.messageId,
		jobId: parsed.jobId,
		workflowInstanceId: instanceId,
		attempts: input.attempts,
		disposition: 'dispatching'
	});

	try {
		await input.workflow.create({ id: instanceId, params });
		await input.ledger.recordQueueDelivery({
			messageId: input.messageId,
			jobId: parsed.jobId,
			workflowInstanceId: instanceId,
			attempts: input.attempts,
			disposition: 'created'
		});
		return 'created';
	} catch (createError) {
		try {
			const status = await input.workflow.status(instanceId);
			if (status !== 'unknown') {
				await input.ledger.recordQueueDelivery({
					messageId: input.messageId,
					jobId: parsed.jobId,
					workflowInstanceId: instanceId,
					attempts: input.attempts,
					disposition: 'duplicate'
				});
				return 'duplicate';
			}
		} catch {
			// The original create failure remains the truthful dispatch evidence.
		}
		await input.ledger.recordQueueDelivery({
			messageId: input.messageId,
			jobId: parsed.jobId,
			workflowInstanceId: instanceId,
			attempts: input.attempts,
			disposition: 'retry',
			failureClass: 'workflow_dispatch_failed'
		});
		throw new GenerationWorkerError(
			'workflow_dispatch_failed',
			createError instanceof Error ? createError.message : 'Workflow dispatch failed',
			true
		);
	}
}

export async function consumeGenerationQueue(
	batch: MessageBatch<unknown>,
	env: GenerationEnv
): Promise<void> {
	const ledger = new D1GenerationLedger(env.STUDIO_DB);
	const workflow: WorkflowDispatchPort = {
		create: async (input) => {
			await env.GENERATION_WORKFLOW.create(input);
		},
		status: async (id) => (await (await env.GENERATION_WORKFLOW.get(id)).status()).status
	};

	for (const message of batch.messages) {
		try {
			const disposition = await dispatchGenerationMessage({
				body: message.body,
				messageId: message.id,
				attempts: message.attempts,
				ledger,
				workflow
			});
			if (disposition === 'created' || disposition === 'duplicate' || disposition === 'invalid') {
				message.ack();
			}
		} catch (error) {
			console.error(
				JSON.stringify({
					event: 'generation_queue_delivery_failed',
					messageId: message.id,
					attempts: message.attempts,
					failureClass:
						error instanceof GenerationWorkerError ? error.errorClass : 'd1_unavailable',
					retryable: true
				})
			);
			message.retry({ delaySeconds: QUEUE_RETRY_DELAY_SECONDS });
		}
	}
}
