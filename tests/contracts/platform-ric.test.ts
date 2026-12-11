// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from 'vitest';

import {
	buildBumperPublishMetadata,
	buildBumperUploadMetadata,
	handoffBumperToRic,
	type BumperHandoffInput,
	type RicUploadPipelinePort
} from '../../src/lib/platform/ric-bumper-handoff';

function bumper(): BumperHandoffInput {
	return {
		file: new File(['delivery master'], 'channel-bumper.mp4', { type: 'video/mp4' }),
		title: 'The AI Music Video Channel bumper',
		description: 'Eight-second channel ident',
		durationSeconds: 8,
		width: 1920,
		height: 1080,
		derivedFrom: 'did:content:raw-candidate',
		creatorEmail: 'producer@example.test',
		creatorName: 'Channel Producer',
		showrunnerDid: 'did:showrunner:aimvc',
		sourceSiteDid: 'did:site:musicvideoshow'
	};
}

describe('RIC team_asset bumper handoff', () => {
	it('builds exact team_asset and bumper upload/publish metadata', () => {
		expect(buildBumperUploadMetadata(bumper())).toMatchObject({
			genre: 'bumper',
			keywords: ['showrunner-asset', 'ai-generated', 'bumper'],
			identityContext: {
				surfaceClass: 'team_asset',
				derivedFrom: 'did:content:raw-candidate'
			}
		});
		expect(buildBumperPublishMetadata(bumper())).toMatchObject({
			genre: 'bumper',
			surfaceClass: 'team_asset',
			derivedFrom: 'did:content:raw-candidate',
			splitSheet: {
				allocations: [{ percentage: 100, role: 'primary' }]
			}
		});
	});

	it('reports a 202 projection as pending without hiding it or retrying', async () => {
		const publish = vi.fn(async () => ({
			contentDid: 'did:content:bumper',
			mediaDid: 'did:media:bumper',
			degraded: false
		}));
		const pipeline: RicUploadPipelinePort = {
			start: vi.fn(() => ({
				complete: Promise.resolve({ contentDid: 'did:content:draft', isDuplicate: false })
			})),
			publish
		};
		const register = vi.fn(async () => ({ status: 202, receiptId: 'receipt-projection' }));
		const result = await handoffBumperToRic({
			pipeline,
			registration: { register },
			bumper: bumper()
		});

		expect(result).toMatchObject({
			contentDid: 'did:content:bumper',
			mediaDid: 'did:media:bumper',
			projection: 'pending',
			projectionReceiptId: 'receipt-projection'
		});
		expect(register).toHaveBeenCalledOnce();
		expect(register).toHaveBeenCalledWith(
			expect.objectContaining({ surfaceClass: 'team_asset', genre: 'bumper' })
		);
	});

	it('skips publish only after an injected canonical-identity attestation', async () => {
		const publish = vi.fn();
		const pipeline: RicUploadPipelinePort = {
			start: vi.fn(() => ({
				complete: Promise.resolve({ contentDid: 'did:content:canonical', isDuplicate: true })
			})),
			publish
		};
		const result = await handoffBumperToRic({
			pipeline,
			registration: { register: vi.fn(async () => ({ status: 200 })) },
			bumper: bumper(),
			isCanonicalIdentityReuse: (upload) => upload.isDuplicate === true
		});

		expect(result.contentDid).toBe('did:content:canonical');
		expect(publish).not.toHaveBeenCalled();
	});
});
