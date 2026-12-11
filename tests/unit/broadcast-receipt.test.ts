// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import {
	ClaimLanguageError,
	buildBroadcastReceipt,
	forbiddenClaimWord
} from '../../src/lib/qc/broadcast-receipt';

const HASH = 'a'.repeat(64);

const probeEvidence = {
	artifactSha256: HASH,
	measuredAt: '2026-09-26T00:00:01Z'
};

const base = {
	artifactSha256: HASH,
	integratedLufs: -23,
	truePeakDbtp: -1.2,
	target: 'ebu-r128-tv' as const,
	signer: 'showrunner-desk',
	policy: 'ebu-r128-tv',
	scope: 'bumper-master',
	signedAt: '2026-09-26T00:00:00Z'
};

describe('buildBroadcastReceipt', () => {
	it('passes a caller-declared EBU R128 master and refuses registry language', () => {
		const receipt = buildBroadcastReceipt(base);
		expect(receipt.status).toBe('pass');
		expect(receipt.declared).toEqual({ integratedLufs: -23, truePeakDbtp: -1.2 });
		expect(receipt.measurementSource).toBe('caller-declared');
		expect(receipt).not.toHaveProperty('measured');
		expect(receipt.approval?.artifactSha256).toBe(HASH);
		expect(receipt.allowedClaims).toEqual(['declared-signer-name']);
		expect(receipt.refusedClaims).toEqual(['published', 'registered', 'paid', 'trusted']);
		expect(JSON.stringify(receipt.approval)).not.toMatch(/published|registered|paid|trusted/i);
	});

	it('fails when integrated loudness is outside tolerance and withholds approval', () => {
		const receipt = buildBroadcastReceipt({ ...base, integratedLufs: -18 });
		expect(receipt.status).toBe('fail');
		expect(receipt.declared.integratedLufs).toBe(-18);
		expect(receipt.measurementSource).toBe('caller-declared');
		expect(receipt.artifactSha256).toBe(HASH);
		expect(receipt.approval).toBeNull();
		expect(receipt.allowedClaims).toEqual([]);
	});

	it('refuses a non-ISO signedAt and does not share the limits table', () => {
		expect(() => buildBroadcastReceipt({ ...base, signedAt: 'not-a-date' })).toThrow(
			'signed_at_invalid'
		);
		const receipt = buildBroadcastReceipt(base);
		receipt.limits.integratedLufs = 0;
		expect(buildBroadcastReceipt(base).limits.integratedLufs).toBe(-23);
	});

	it('emits no approval for unsigned local QC', () => {
		const receipt = buildBroadcastReceipt({
			artifactSha256: HASH,
			integratedLufs: -23,
			truePeakDbtp: -1.2,
			target: 'ebu-r128-tv',
			signer: 'showrunner-desk',
			policy: 'ebu-r128-tv',
			scope: 'bumper-master'
		});
		expect(receipt.status).toBe('pass');
		expect(receipt.measurementSource).toBe('caller-declared');
		expect(receipt.approval).toBeNull();
		expect(receipt.allowedClaims).toEqual([]);
	});

	it('fails ATSC A/85 when true peak exceeds -2 dBTP', () => {
		const receipt = buildBroadcastReceipt({
			...base,
			target: 'atsc-a85',
			integratedLufs: -24,
			truePeakDbtp: -1
		});
		expect(receipt.status).toBe('fail');
	});

	it('refuses claim language that says published, registered, paid, or trusted', () => {
		expect(forbiddenClaimWord('this master is published')).toBe('published');
		expect(forbiddenClaimWord('unpublished master')).toBeNull();
		expect(forbiddenClaimWord('unregistered cut')).toBeNull();
		expect(forbiddenClaimWord('unpaid score')).toBeNull();
		expect(forbiddenClaimWord('distrusted signals')).toBeNull();
		expect(() => buildBroadcastReceipt({ ...base, policy: 'registered master' })).toThrow(
			ClaimLanguageError
		);
		expect(() => buildBroadcastReceipt({ ...base, policy: 'unpublished master' })).not.toThrow();
	});

	it('refuses a non-sha256 artifact hash', () => {
		expect(() => buildBroadcastReceipt({ ...base, artifactSha256: 'not-a-hash' })).toThrow(
			'artifact_sha256_invalid'
		);
	});

	it('refuses probed provenance without an in-process witness', () => {
		expect(() =>
			buildBroadcastReceipt({ ...base, measurementSource: 'probed' })
		).toThrow('probe_evidence_missing');
	});

	it('refuses probed evidence bound to a different artifact', () => {
		expect(() =>
			buildBroadcastReceipt({
				...base,
				measurementSource: 'probed',
				probeEvidence: { ...probeEvidence, artifactSha256: 'b'.repeat(64) }
			})
		).toThrow('probe_evidence_missing');
	});

	it('refuses probed evidence with a non-ISO measurement instant', () => {
		expect(() =>
			buildBroadcastReceipt({
				...base,
				measurementSource: 'probed',
				probeEvidence: { ...probeEvidence, measuredAt: 'not-a-date' }
			})
		).toThrow('probe_evidence_missing');
	});

	it('keeps approval semantics when the probe witness matches the artifact', () => {
		const receipt = buildBroadcastReceipt({
			...base,
			measurementSource: 'probed',
			probeEvidence
		});
		expect(receipt.status).toBe('pass');
		expect(receipt.measurementSource).toBe('probed');
		expect(receipt.probeEvidence).toEqual(probeEvidence);
		expect(receipt.probedValues).toEqual({ integratedLufs: -23, truePeakDbtp: -1.2 });
		expect(receipt.approval?.artifactSha256).toBe(HASH);
		expect(receipt.allowedClaims).toEqual(['declared-signer-name']);
	});

	it('keeps caller-declared as the evidence-free default', () => {
		const receipt = buildBroadcastReceipt(base);
		expect(receipt.measurementSource).toBe('caller-declared');
		expect(receipt).not.toHaveProperty('probeEvidence');
		expect(receipt).not.toHaveProperty('probedValues');
	});
});
