// SPDX-License-Identifier: MIT
export interface AbiOptionChoiceRequest {
	id: string;
	kind: 'option';
	question: string;
	options: readonly {
		id: string;
		label: string;
		description?: string;
		group?: string;
	}[];
	suggestedDefaultFirst?: boolean;
}

export interface AbiOptionChoiceResponse {
	requestId: string;
	kind: 'option';
	selection: readonly [string];
}

export class AbiOptionChoiceError extends Error {
	constructor(
		readonly code: 'picker_request_invalid' | 'picker_response_invalid',
		message: string
	) {
		super(message);
		this.name = 'AbiOptionChoiceError';
	}
}

export function assertAbiOptionChoiceRequest(value: AbiOptionChoiceRequest): void {
	if (!value.id || value.kind !== 'option' || !value.question || value.options.length < 2) {
		throw new AbiOptionChoiceError('picker_request_invalid', 'Option choice request is malformed');
	}
	const ids = value.options.map((option) => option.id);
	if (ids.some((id) => !id) || new Set(ids).size !== ids.length) {
		throw new AbiOptionChoiceError(
			'picker_request_invalid',
			'Option identifiers must be non-empty and unique'
		);
	}
}

export function parseAbiOptionChoiceResponse(
	request: AbiOptionChoiceRequest,
	value: unknown
): AbiOptionChoiceResponse {
	assertAbiOptionChoiceRequest(request);
	if (!value || typeof value !== 'object') {
		throw new AbiOptionChoiceError(
			'picker_response_invalid',
			'Option choice response is malformed'
		);
	}
	const candidate = value as Record<string, unknown>;
	const selection = Array.isArray(candidate.selection) ? candidate.selection : [];
	if (
		candidate.requestId !== request.id ||
		candidate.kind !== 'option' ||
		selection.length !== 1 ||
		typeof selection[0] !== 'string' ||
		!request.options.some((option) => option.id === selection[0])
	) {
		throw new AbiOptionChoiceError(
			'picker_response_invalid',
			'Option choice does not match the active request'
		);
	}
	return candidate as unknown as AbiOptionChoiceResponse;
}
