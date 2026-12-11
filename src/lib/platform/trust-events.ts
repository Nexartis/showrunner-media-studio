// SPDX-License-Identifier: MIT
import {
	cloudEventType,
	parseTrustEventV1,
	type TrustEventV1
} from './contracts/trust-contracts';

export function createGenerationAdmissionTrustEvent(input: {
	receiptId: string;
	jobId: string;
	tenantRef: string;
	actorId: string;
	specDigest: string;
	revisionSnapshotSha256: string;
	pricingPolicyId: string;
	pricingPolicyVersion: string;
	occurredAt: string;
}): TrustEventV1 {
	const retainUntil = new Date(
		Date.parse(input.occurredAt) + 365 * 24 * 60 * 60 * 1000
	).toISOString();
	return parseTrustEventV1({
		specversion: '1.0',
		id: input.receiptId,
		source: 'urn:nexartis:service:musicvideoshow-media-studio',
		type: cloudEventType('action.executed'),
		subject: `urn:nexartis:generation:${input.jobId}`,
		time: input.occurredAt,
		datacontenttype: 'application/json',
		dataschema: 'https://nexartis.com/schemas/trust-event/v1',
		data: {
			eventType: 'action.executed',
			issuer: {
				schemaVersion: 'party-reference/1',
				id: 'musicvideoshow-media-studio',
				kind: 'service',
				tenantId: input.tenantRef
			},
			relyingParty: {
				schemaVersion: 'party-reference/1',
				id: input.tenantRef,
				kind: 'organization',
				tenantId: input.tenantRef
			},
			actor: {
				schemaVersion: 'party-reference/1',
				id: input.actorId,
				kind: 'person',
				tenantId: input.tenantRef
			},
			policy: {
				id: input.pricingPolicyId,
				version: input.pricingPolicyVersion,
				digest: input.specDigest
			},
			outcome: { status: 'succeeded', code: 'generation_admitted' },
			evidence: [
				{
					kind: 'generation-spec',
					locator: `urn:sha256:${input.specDigest}`,
					digest: input.specDigest,
					mediaType: 'application/json'
				},
				{
					kind: 'revision-snapshot',
					locator: `urn:sha256:${input.revisionSnapshotSha256}`,
					digest: input.revisionSnapshotSha256,
					mediaType: 'application/vnd.yjs.update'
				}
			],
			lineage: { parentReceiptIds: [] },
			privacy: {
				classification: 'internal',
				disclosureProfile: 'minimum',
				jurisdictions: [],
				retentionPolicyId: 'media-studio-generation-evidence-v1',
				retainUntil
			},
			idempotencyKey: input.jobId
		}
	});
}
