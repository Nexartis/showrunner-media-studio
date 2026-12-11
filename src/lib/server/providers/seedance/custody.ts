// SPDX-License-Identifier: MIT
import { SEEDANCE_MAX_OUTPUT_BYTES } from './contract';

export class CustodyValidationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'CustodyValidationError';
	}
}

export interface ProviderOutputUrlPolicy {
	allowedHosts?: readonly string[];
	allowedHostSuffixes?: readonly string[];
	maxBytes?: number;
}

export function redactSensitiveUrls(value: string): string {
	return value.replace(/https?:\/\/[^\s"'<>]+/giu, '[redacted-provider-url]');
}

function normalizeHostname(value: string): string {
	return value.trim().toLowerCase().replace(/\.$/u, '');
}

function isIpLiteral(hostname: string): boolean {
	const unwrapped = hostname.replace(/^\[|\]$/gu, '');
	return /^\d{1,3}(?:\.\d{1,3}){3}$/u.test(unwrapped) || unwrapped.includes(':');
}

export function isPrivateOrReservedAddress(address: string): boolean {
	const normalized = address
		.toLowerCase()
		.replace(/^\[|\]$/gu, '')
		.split('%')[0];

	if (normalized.includes(':')) {
		if (
			normalized === '::' ||
			normalized === '::1' ||
			normalized.startsWith('fc') ||
			normalized.startsWith('fd') ||
			/^fe[89ab]/u.test(normalized) ||
			normalized.startsWith('ff') ||
			normalized.startsWith('2001:db8')
		) {
			return true;
		}

		const mapped = normalized.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/u);
		return mapped ? isPrivateOrReservedAddress(mapped[1]) : false;
	}

	const octets = normalized.split('.').map(Number);
	if (
		octets.length !== 4 ||
		octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)
	) {
		return true;
	}

	const [first, second, third] = octets;
	return (
		first === 0 ||
		first === 10 ||
		first === 127 ||
		(first === 100 && second >= 64 && second <= 127) ||
		(first === 169 && second === 254) ||
		(first === 172 && second >= 16 && second <= 31) ||
		(first === 192 && second === 0 && third === 0) ||
		(first === 192 && second === 0 && third === 2) ||
		(first === 192 && second === 88 && third === 99) ||
		(first === 192 && second === 168) ||
		(first === 198 && (second === 18 || second === 19)) ||
		(first === 198 && second === 51 && third === 100) ||
		(first === 203 && second === 0 && third === 113) ||
		first >= 224
	);
}

function hostnameAllowed(hostname: string, policy: ProviderOutputUrlPolicy): boolean {
	const normalized = normalizeHostname(hostname);
	const exact = policy.allowedHosts?.some((host) => normalizeHostname(host) === normalized);
	const suffix = policy.allowedHostSuffixes?.some((allowedSuffix) => {
		const normalizedSuffix = normalizeHostname(allowedSuffix).replace(/^\./u, '');
		return normalized === normalizedSuffix || normalized.endsWith(`.${normalizedSuffix}`);
	});

	return exact === true || suffix === true;
}

export function validateProviderOutputUrl(value: string, policy: ProviderOutputUrlPolicy): URL {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new CustodyValidationError('Provider output URL is not an absolute URL');
	}

	if (url.protocol !== 'https:') {
		throw new CustodyValidationError('Provider output URL must use HTTPS');
	}
	if (url.username || url.password) {
		throw new CustodyValidationError('Provider output URL must not contain credentials');
	}
	if (url.port && url.port !== '443') {
		throw new CustodyValidationError('Provider output URL must use port 443');
	}

	const hostname = normalizeHostname(url.hostname);
	if (
		hostname === 'localhost' ||
		hostname.endsWith('.localhost') ||
		hostname.endsWith('.local') ||
		isIpLiteral(hostname)
	) {
		throw new CustodyValidationError('Provider output URL must use an allowlisted public hostname');
	}
	if (!hostnameAllowed(hostname, policy)) {
		throw new CustodyValidationError('Provider output hostname is not allowlisted');
	}

	return url;
}

export function validateResolvedProviderAddresses(addresses: readonly string[]): void {
	if (addresses.length === 0) {
		throw new CustodyValidationError('Provider output hostname did not resolve');
	}

	const forbidden = addresses.find(isPrivateOrReservedAddress);
	if (forbidden) {
		throw new CustodyValidationError(
			'Provider output hostname resolved to a private or reserved address'
		);
	}
}

export function validateCustodyResponseHeaders(
	headers: Pick<Headers, 'get'>,
	policy: ProviderOutputUrlPolicy
): { contentType: 'video/mp4' | 'video/quicktime'; declaredBytes?: number } {
	const contentType = headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
	if (contentType !== 'video/mp4' && contentType !== 'video/quicktime') {
		throw new CustodyValidationError('Provider output has an unsupported content type');
	}

	const rawLength = headers.get('content-length');
	const declaredBytes = rawLength === null ? undefined : Number(rawLength);
	const maxBytes = policy.maxBytes ?? SEEDANCE_MAX_OUTPUT_BYTES;

	if (declaredBytes !== undefined && (!Number.isSafeInteger(declaredBytes) || declaredBytes < 0)) {
		throw new CustodyValidationError('Provider output has an invalid content length');
	}
	if (declaredBytes !== undefined && declaredBytes > maxBytes) {
		throw new CustodyValidationError('Provider output exceeds the custody byte ceiling');
	}

	return {
		contentType,
		...(declaredBytes === undefined ? {} : { declaredBytes })
	};
}

export function assertCustodyByteCount(
	receivedBytes: number,
	policy: ProviderOutputUrlPolicy
): void {
	if (
		!Number.isSafeInteger(receivedBytes) ||
		receivedBytes < 0 ||
		receivedBytes > (policy.maxBytes ?? SEEDANCE_MAX_OUTPUT_BYTES)
	) {
		throw new CustodyValidationError('Provider output exceeded the custody byte ceiling');
	}
}
