// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import {
	assertAbiOptionChoiceRequest,
	parseAbiOptionChoiceResponse
} from '../../src/lib/platform/abi-option-choice';

describe('local ABI option-choice adapter contract', () => {
	it('validates the local option-choice adapter without deep-importing ABI internals', () => {
		const request = {
			id: 'approval-1',
			kind: 'option' as const,
			question: 'Approve?',
			options: [
				{ id: 'approve', label: 'Approve' },
				{ id: 'reject', label: 'Reject' }
			]
		};
		expect(() => assertAbiOptionChoiceRequest(request)).not.toThrow();
		expect(
			parseAbiOptionChoiceResponse(request, {
				requestId: 'approval-1',
				kind: 'option',
				selection: ['approve']
			}).selection
		).toEqual(['approve']);
		expect(() =>
			parseAbiOptionChoiceResponse(request, {
				requestId: 'approval-1',
				kind: 'option',
				selection: ['unknown']
			})
		).toThrowError(/does not match/);
	});
});
