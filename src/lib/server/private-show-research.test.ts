// SPDX-License-Identifier: MIT
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { researchExample } from '../../../tests/contracts/private-show-research.fixture';
import { prepareSignalResearch, type SignalResearchInput } from './private-show-research';

type Example = ReturnType<typeof researchExample>;

/** Pin the expected projection without installing a development wire package. */
function exactFixture(value: unknown): value is Example['expected'] {
	return isDeepStrictEqual(value, researchExample().expected);
}

describe('local private research selection', () => {
	it('matches the corrected final A of A, bumper, B, A at position 2 and excludes local values', () => {
		const { input, authority, expected } = researchExample();
		const selected = prepareSignalResearch(input, authority, exactFixture);
		expect(selected).toEqual(expected);
		expect(JSON.stringify(selected)).not.toContain('LOCAL-CANARY');
		authority.current.channelId = 'other';
		expect(selected?.binding.channelId).toBe('channel-1');
	});

	it('holds missing, extra, duplicate, reordered or stale cues before reaching the wire guard', () => {
		const invalid: ((input: SignalResearchInput) => void)[] = [
			(i) => i.review.cues.pop(),
			(i) => i.review.cues.push(i.review.cues[0]!),
			(i) => (i.review.cues[2] = i.review.cues[0]!),
			(i) => i.review.cues.reverse(),
			(i) => (i.review.cues[1]!.segmentIndex = 1),
			(i) => (i.review.cues[1]!.programmeOrder = 1),
			(i) => (i.review.cues[1]!.order = 1),
			(i) => i.review.cues[1]!.durationSeconds--,
			(i) => (i.review.cues[2]!.sourceStartFrame = 0),
			(i) => (i.compiler.plan.segments[2]!.id = 'a'),
			(i) => i.compiler.catalog.items.pop(),
			(i) => i.compiler.catalog.items.push(i.compiler.catalog.items[0]!),
			(i) => (i.compiler.corrections.entries.b!.sha256 = '9'.repeat(64)),
			(i) => i.compiler.corrections.revision++,
			(i) => (i.compiler.plan.digest = '0'.repeat(64)),
			(i) => (i.compiler.masterSha256 = '0'.repeat(64))
		];
		for (const mutate of invalid) expectLocalHold(mutate);
	});

	it('requires one exact, independent resolution if the original media DID is absent', () => {
		const { input, authority, expected } = researchExample();
		Reflect.deleteProperty(input.compiler.corrections.entries.b!, 'mediaDid');
		const match = authority.current.frozenLineup[1]!;
		expect(prepareSignalResearch(input, authority, exactFixture)).toBeNull();
		expect(prepareSignalResearch(input, authority, exactFixture, [match, match])).toBeNull();
		expect(
			prepareSignalResearch(input, authority, exactFixture, [{ ...match, mediaDid: 'other' }])
		).toBeNull();
		expect(prepareSignalResearch(input, authority, exactFixture, [match])).toEqual(expected);
	});

	it('holds unselected, reopened, mislinked and local-only material before validation', () => {
		const invalid: ((input: SignalResearchInput) => void)[] = [
			(i) => i.link.issueNumber++,
			(i) => (i.review.compId = 'other'),
			(i) => (i.review.grantId = 'other'),
			(i) => (i.review.selection = []),
			(i) => i.review.selection.push(i.review.selection[0]!),
			(i) => (i.review.selection[0]!.segmentIndex = 1),
			(i) => (i.tasks[0]!.sourceDocSlug = 'other'),
			(i) => i.tasks[0]!.article!.revision++,
			(i) => (i.tasks[0]!.article!.status = 'review'),
			(i) => (i.claims[0]!.classification = 'local_only'),
			(i) => (i.claims[0]!.sourceClassifications = new Map([['src_one', 'local_only']])),
			(i) => (i.claims[0]!.sourceClassifications = new Map()),
			(i) => (i.claims[0]!.record.confidence = 'observed'),
			(i) => (i.claims[0]!.record.verified = false),
			(i) => (i.claims[0]!.record.sources = []),
			(i) => i.claims.push(i.claims[0]!)
		];
		for (const mutate of invalid) expectLocalHold(mutate);
	});

	it('rejects matching missing, blank or non-string local identifiers', () => {
		for (const id of [undefined, '  ', 7]) {
			const set = (item: object, key: string) =>
				id === undefined ? Reflect.deleteProperty(item, key) : Reflect.set(item, key, id);
			expectLocalHold(({ review, link, compiler }) => {
				for (const item of [review, link, compiler]) set(item, 'compId');
			});
			expectLocalHold(({ review, compiler }) => {
				set(review.cues[1]!, 'cueId');
				set(compiler.plan.segments[2]!, 'id');
				set(compiler.catalog.items[1]!, 'id');
				compiler.corrections.entries[String(id)] = compiler.corrections.entries.b!;
			});
			expectLocalHold(({ review, tasks }) => {
				set(review.selection[0]!, 'taskId');
				set(tasks[0]!, 'id');
				set(tasks[0]!.article!, 'taskId');
			});
			expectLocalHold(({ review, tasks }) => {
				set(review.selection[0]!, 'articleId');
				set(tasks[0]!, 'currentArticleId');
				set(tasks[0]!.article!, 'id');
			});
			expectLocalHold(({ review, claims }) => {
				set(review.selection[0]!, 'claimId');
				set(claims[0]!.record, 'id');
			});
			expectLocalHold(({ review, claims }) => {
				set(review.selection[0]!.sources[0]!, 'sourceId');
				set(claims[0]!.record.sources[0]!, 'id');
				Reflect.set(claims[0]!, 'sourceClassifications', new Map([[id, 'operators_only']]));
			});
			expectLocalHold(({ tasks, claims }) => {
				set(tasks[0]!, 'sourceDocSlug');
				set(claims[0]!.record, 'docSlug');
			});
		}
	});

	it('rejects invalid and later article approvals', () => {
		for (const date of ['0', '2026-02-30T00:00:00.000Z', '2026-12-29T00:00:00.001Z', null]) {
			expectLocalHold((i) => (i.tasks[0]!.article!.approvedAt = date));
		}
	});

	it('rejects malformed matching source, programme or output frame windows', () => {
		for (const frame of [-1, 0.5, Number.MAX_SAFE_INTEGER, Infinity]) {
			for (const key of ['sourceStartFrame', 'startFrame', 'frameCount'] as const) {
				expectLocalHold(({ compiler, review }) => {
					compiler.plan.segments[3]![key] = frame;
					review.cues[2]![key] = frame;
				});
			}
		}
		expectLocalHold(({ compiler, review }) => {
			compiler.plan.segments[3]!.frameCount = review.cues[2]!.frameCount = 0;
		});
	});

	it('returns no projection for a refused or unavailable authority', () => {
		const { input, authority, expected } = researchExample();
		const inspected: unknown[] = [];
		expect(
			prepareSignalResearch(input, authority, (value): value is never => {
				inspected.push(value);
				return false;
			})
		).toBeNull();
		expect(
			prepareSignalResearch(input, authority, (value): value is never => {
				inspected.push(value);
				throw new Error('unavailable');
			})
		).toBeNull();
		expect(inspected).toEqual([expected, expected]);
	});
});

function expectLocalHold(mutate: (input: SignalResearchInput) => void) {
	const { input, authority } = researchExample();
	mutate(input);
	const inspected: unknown[] = [];
	expect(
		prepareSignalResearch(input, authority, (value): value is never => {
			inspected.push(value);
			return false;
		})
	).toBeNull();
	expect(inspected).toHaveLength(0);
}
