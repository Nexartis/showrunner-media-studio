// SPDX-License-Identifier: MIT
import { canonicaliseJson, type ReceiptEnvelope } from './contracts/receipts';

export type MediaStudioReceiptOperation =
	| 'generation_submitted'
	| 'provider_result_observed'
	| 'quality_control_completed'
	| 'candidate_approved'
	| 'ric_bumper_registered'
	| 'hls_canary_verified';

export interface MediaStudioReceiptCommon {
	schema: 'media-studio-receipt/v1';
	product: 'musicvideoshow-media-studio';
	environment: 'local' | 'development' | 'production';
	request_id: string;
	job_id: string;
	operation: MediaStudioReceiptOperation;
	occurred_at: string;
	actor_ref: string;
	authority_decision_ref?: string;
	traceparent?: string;
	idempotency_key: string;
}

export type ReceiptSigner = (document: {
	common: Record<string, unknown>;
	payload: Record<string, unknown>;
}) => Promise<ReceiptEnvelope>;

const SENSITIVE_KEY =
	/(?:^|_)(?:access[_-]?token|refresh[_-]?token|authorization|provider[_-]?key|api[_-]?key|password|secret|signed[_-]?url|delivery[_-]?url|media[_-]?bytes|prompt)(?:$|_)/i;
const DIGEST_KEY = /(?:digest|sha256|hash)$/i;
const SECRET_QUERY = /[?&](?:x-amz-signature|x-amz-credential|token|secret|key)=/i;

function redactValue(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.map(redactValue);
	}
	if (value && typeof value === 'object') {
		const result: Record<string, unknown> = {};
		for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
			if (child === undefined) continue;
			if (!DIGEST_KEY.test(key) && SENSITIVE_KEY.test(key)) continue;
			result[key] = redactValue(child);
		}
		return result;
	}
	if (typeof value === 'string' && SECRET_QUERY.test(value)) {
		return '[REDACTED]';
	}
	return value;
}

export function redactReceiptPayload(payload: Record<string, unknown>): Record<string, unknown> {
	return redactValue(payload) as Record<string, unknown>;
}

export function buildMediaStudioReceiptDocument(
	common: MediaStudioReceiptCommon,
	payload: Record<string, unknown>
): { common: Record<string, unknown>; payload: Record<string, unknown> } {
	return {
		common: { ...common },
		payload: redactReceiptPayload(payload)
	};
}

export async function signMediaStudioReceipt(input: {
	common: MediaStudioReceiptCommon;
	payload: Record<string, unknown>;
	signer: ReceiptSigner;
}): Promise<{
	document: { common: Record<string, unknown>; payload: Record<string, unknown> };
	envelope: ReceiptEnvelope;
	canonical: string;
}> {
	const document = buildMediaStudioReceiptDocument(input.common, input.payload);
	const envelope = await input.signer(document);
	return { document, envelope, canonical: canonicaliseJson(document) };
}
