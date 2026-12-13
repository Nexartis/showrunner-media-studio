// SPDX-License-Identifier: MIT
// Canonical origin attribution contract, commercial-safe license firewall, and overlay credit formatter.

import { z } from 'zod';

export const ALLOWED_ORIGIN_LICENSE_CODES = [
	'US-GOV-PD',
	'PDM-1.0',
	'CC0-1.0',
	'CC-BY-4.0',
	'CC-BY-3.0',
	'CC-BY-2.0'
] as const;

export type OriginLicenseCode = (typeof ALLOWED_ORIGIN_LICENSE_CODES)[number];

export const ORIGIN_CUSTODIAN_ROLES = ['archivist_custodian', 'curated_remix_custodian'] as const;

export type OriginCustodianRole = (typeof ORIGIN_CUSTODIAN_ROLES)[number];

const ORIGIN_SOURCE_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function hasOriginControlChars(value: string): boolean {
	for (let i = 0; i < value.length; i += 1) {
		const code = value.charCodeAt(i);
		if (code < 32 || code === 127) return true;
	}
	return false;
}

export function stripOriginControlChars(value: string): string {
	let out = '';
	for (let i = 0; i < value.length; i += 1) {
		const code = value.charCodeAt(i);
		if (code === 10 || code === 13 || code === 9) {
			out += ' ';
		} else if (code >= 32 && code !== 127) {
			out += value[i];
		}
	}
	return out.replace(/\s+/g, ' ').trim();
}

function isPrivateOrRestrictedIpv4Octets(a: number, b: number, c: number, d: number): boolean {
	if (
		!Number.isInteger(a) ||
		!Number.isInteger(b) ||
		!Number.isInteger(c) ||
		!Number.isInteger(d) ||
		a < 0 ||
		a > 255 ||
		b < 0 ||
		b > 255 ||
		c < 0 ||
		c > 255 ||
		d < 0 ||
		d > 255
	) {
		return true;
	}
	if (a === 0 || a === 10 || a === 127) return true;
	if (a === 169 && b === 254) return true;
	if (a === 172 && b >= 16 && b <= 31) return true;
	if (a === 192 && b === 168) return true;
	if (a === 100 && b >= 64 && b <= 127) return true;
	if (a === 198 && (b === 18 || b === 19)) return true;
	if (a >= 224) return true;
	return false;
}

function parseIpv6Groups(host: string): number[] | null {
	const clean = host.split('%')[0];
	const parts = clean.split('::');
	if (parts.length > 2) return null;
	const left = parts[0] ? parts[0].split(':').filter(Boolean) : [];
	const right = parts[1] ? parts[1].split(':').filter(Boolean) : [];
	if (parts.length === 1 && left.length !== 8) return null;
	const missing = 8 - (left.length + right.length);
	if (missing < 0) return null;
	if (parts.length === 2 && missing === 0) return null;
	const hexGroups = [...left, ...Array<string>(missing).fill('0'), ...right];
	if (hexGroups.length !== 8) return null;
	const out: number[] = [];
	for (const g of hexGroups) {
		if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
		out.push(Number.parseInt(g, 16));
	}
	return out;
}

function isPrivateOrRestrictedOriginHostname(rawHostname: string): boolean {
	const host = rawHostname
		.trim()
		.toLowerCase()
		.replace(/^\[|\]$/g, '')
		.replace(/\.+$/, '');
	if (!host) return true;

	if (
		host === 'localhost' ||
		host.endsWith('.localhost') ||
		host.endsWith('.local') ||
		host.endsWith('.internal') ||
		host === 'metadata' ||
		host === 'metadata.google.internal'
	) {
		return true;
	}

	if (host.includes(':')) {
		const groups = parseIpv6Groups(host);
		if (!groups) return true;
		const firstFiveZero =
			groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 && groups[4] === 0;
		const firstFourZero = groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0;

		// ::/96 (covers ::, ::1, ::127.0.0.1 / ::7f00:1, etc.)
		if (firstFiveZero && groups[5] === 0) return true;
		// ::ffff:0:0/96 (IPv4-mapped IPv6)
		if (firstFiveZero && groups[5] === 0xffff) return true;
		// ::ffff:0:0:0/96 (SIIT IPv4-translated IPv6)
		if (firstFourZero && groups[4] === 0xffff && groups[5] === 0) return true;
		// NAT64 well-known 64:ff9b::/96 and local-use 64:ff9b:1::/48
		if (groups[0] === 0x0064 && groups[1] === 0xff9b) {
			if (groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0) return true;
			if (groups[2] === 0x0001) return true;
		}
		// 6to4 2002::/16 carrying private/loopback/link-local IPv4
		if (groups[0] === 0x2002) {
			const a = (groups[1] >> 8) & 0xff;
			const b = groups[1] & 0xff;
			const c = (groups[2] >> 8) & 0xff;
			const d = groups[2] & 0xff;
			if (isPrivateOrRestrictedIpv4Octets(a, b, c, d)) return true;
		}
		// Teredo 2001::/32
		if (groups[0] === 0x2001 && groups[1] === 0x0000) return true;
		// IPv6 ULA (fc00::/7), link-local (fe80::/10), and multicast (ff00::/8)
		if ((groups[0] & 0xfe00) === 0xfc00) return true;
		if ((groups[0] & 0xffc0) === 0xfe80) return true;
		if ((groups[0] & 0xff00) === 0xff00) return true;
		return false;
	}

	const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
	if (ipv4) {
		return isPrivateOrRestrictedIpv4Octets(
			Number(ipv4[1]),
			Number(ipv4[2]),
			Number(ipv4[3]),
			Number(ipv4[4])
		);
	}

	return false;
}

export function isSafeOriginHttpsUrl(rawUrl: string, maxLength: number): boolean {
	if (typeof rawUrl !== 'string') return false;
	const trimmed = rawUrl.trim();
	if (!trimmed || trimmed.length > maxLength || hasOriginControlChars(trimmed)) {
		return false;
	}
	if (/^https:\/\/[^/?#]*@/i.test(trimmed)) {
		return false;
	}
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		return false;
	}
	if (parsed.protocol !== 'https:') return false;
	if (parsed.username || parsed.password) return false;
	if (!parsed.hostname || isPrivateOrRestrictedOriginHostname(parsed.hostname)) return false;
	return true;
}

export const originAttributionSchema = z
	.object({
		originSource: z
			.string()
			.trim()
			.min(2)
			.max(64)
			.regex(ORIGIN_SOURCE_RE, 'originSource must match ^[a-z0-9][a-z0-9._-]{1,63}$'),
		originAgencyOrAuthor: z
			.string()
			.trim()
			.min(1)
			.max(200)
			.refine((v) => !hasOriginControlChars(v), {
				message: 'originAgencyOrAuthor must not contain ASCII control characters'
			}),
		originTitle: z
			.string()
			.trim()
			.min(1)
			.max(300)
			.refine((v) => !hasOriginControlChars(v), {
				message: 'originTitle must not contain ASCII control characters'
			}),
		originUrl: z
			.string()
			.trim()
			.min(1)
			.max(1024)
			.refine((v) => isSafeOriginHttpsUrl(v, 1024), {
				message: 'originUrl must be a valid public https:// URL (<= 1024 chars)'
			}),
		originYear: z.number().int().min(1800).max(2100).nullable().optional(),
		licenseCode: z.enum(ALLOWED_ORIGIN_LICENSE_CODES),
		licenseUrl: z
			.string()
			.trim()
			.min(1)
			.max(512)
			.refine((v) => isSafeOriginHttpsUrl(v, 512), {
				message: 'licenseUrl must be a valid public https:// URL (<= 512 chars)'
			}),
		archiveIdentifier: z
			.string()
			.trim()
			.min(1)
			.max(160)
			.refine((v) => !hasOriginControlChars(v), {
				message: 'archiveIdentifier must not contain ASCII control characters'
			}),
		custodianRole: z.enum(ORIGIN_CUSTODIAN_ROLES).default('archivist_custodian')
	})
	.strict();

export type CanonicalOriginAttribution = z.infer<typeof originAttributionSchema>;

export type OriginAttribution = Omit<CanonicalOriginAttribution, 'custodianRole'> & {
	custodianRole?: OriginCustodianRole;
};

export type OriginAttributionValidationResult =
	| { ok: true; originAttribution: CanonicalOriginAttribution }
	| { ok: false; error: string };

export function validateOriginAttribution(input: unknown): OriginAttributionValidationResult {
	if (typeof input !== 'object' || input === null || Array.isArray(input)) {
		return { ok: false, error: 'origin_attribution_must_be_object' };
	}
	const proto = Object.getPrototypeOf(input);
	if (proto !== Object.prototype && proto !== null) {
		return { ok: false, error: 'origin_attribution_invalid_prototype' };
	}

	const sanitized: Record<string, unknown> = {};
	const ownNames = Object.getOwnPropertyNames(input);
	for (const key of ownNames) {
		if (FORBIDDEN_OBJECT_KEYS.has(key)) {
			return { ok: false, error: `origin_attribution_forbidden_key:${key}` };
		}
		if (!Object.prototype.propertyIsEnumerable.call(input, key)) {
			continue;
		}
		const desc = Object.getOwnPropertyDescriptor(input, key);
		if (!desc || !('value' in desc)) {
			return { ok: false, error: `origin_attribution_invalid_descriptor:${key}` };
		}
		Object.defineProperty(sanitized, key, {
			value: desc.value,
			enumerable: true,
			configurable: true,
			writable: true
		});
	}

	const parsed = originAttributionSchema.safeParse(sanitized);
	if (!parsed.success) {
		const msg = parsed.error.issues
			.map((issue) => `${issue.path.join('.') || 'originAttribution'}: ${issue.message}`)
			.join('; ');
		return { ok: false, error: msg || 'origin_attribution_validation_failed' };
	}

	return { ok: true, originAttribution: parsed.data };
}

/**
 * Sanitizes a custodian display name so no raw email address (`@`) or control
 * characters ever reach on-screen overlays or broadcast captions.
 */
export function sanitizeOriginCustodianName(custodianName?: string | null): string {
	if (typeof custodianName !== 'string') return 'OCME Custodian';
	const cleaned = stripOriginControlChars(custodianName);
	if (!cleaned) return 'OCME Custodian';

	const angleMatch = /^([^<>@]+?)\s*<[^<>]*@[^<>]*>$/.exec(cleaned);
	if (angleMatch) {
		const display = angleMatch[1].replaceAll('@', '').trim();
		if (display) return display.slice(0, 80);
	}

	if (cleaned.includes('@')) {
		const emailMatch = /^([^\s@<>]+)@[^\s@<>]+$/.exec(cleaned);
		if (emailMatch) {
			const handle = emailMatch[1].replace(/[^A-Za-z0-9._ -]/g, '').trim();
			if (handle) return handle.slice(0, 80);
		}
		const stripped = cleaned
			.replace(/\S*@\S*/g, '')
			.replaceAll('@', '')
			.replace(/\s+/g, ' ')
			.trim();
		return stripped ? stripped.slice(0, 80) : 'OCME Custodian';
	}

	return cleaned.slice(0, 80);
}

export interface FormattedOriginAttributionCredit {
	headline: string;
	byline: string;
	licenseLine: string;
	custodian: string;
	text: string;
}

export function formatOriginAttributionCredit(
	origin: OriginAttribution,
	custodianName?: string | null
): FormattedOriginAttributionCredit {
	const headline = stripOriginControlChars(origin.originTitle);
	const agency = stripOriginControlChars(origin.originAgencyOrAuthor);
	const source = stripOriginControlChars(origin.originSource);
	const yearSuffix =
		typeof origin.originYear === 'number' && Number.isInteger(origin.originYear)
			? ` (${origin.originYear})`
			: '';
	const byline = `${agency} · ${source}${yearSuffix}`;
	const licenseCode = stripOriginControlChars(origin.licenseCode);
	const archiveIdentifier = stripOriginControlChars(origin.archiveIdentifier);
	const custodian = sanitizeOriginCustodianName(custodianName);
	const licenseLine = `${licenseCode} · ${archiveIdentifier} · CUSTODIAN ${custodian}`;
	return {
		headline,
		byline,
		licenseLine,
		custodian,
		text: `${headline}\n${byline}\n${licenseLine}`
	};
}

export interface OriginCreditOverlayInterval {
	kind: 'opening' | 'closing';
	startSeconds: number;
	endSeconds: number;
}

function floor3(value: number): number {
	return Math.floor(value * 1000) / 1000;
}

/**
 * Computes safe lower-third Origin Credit Card intervals for a segment:
 * 1.2s-8.2s opening card + 5.0s closing reprise when duration >= 14s,
 * and safely floor-clamped non-overlapping intervals within [0, durationSeconds]
 * when duration < 14s. Returns [] if duration is too short (<= 0.002s) for a
 * valid millisecond-quantized positive interval.
 */
export function computeOriginCreditOverlayIntervals(
	durationSeconds: number
): OriginCreditOverlayInterval[] {
	if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
		throw new Error('origin_overlay_duration_invalid');
	}
	const maxEnd = Math.min(durationSeconds, floor3(durationSeconds));
	if (durationSeconds <= 0.002 || maxEnd <= 0.001) {
		return [];
	}
	if (durationSeconds >= 14) {
		const closeEnd = maxEnd;
		const closeStart = Math.max(8.21, floor3(closeEnd - 5.0));
		return [
			{ kind: 'opening', startSeconds: 1.2, endSeconds: 8.2 },
			{
				kind: 'closing',
				startSeconds: closeStart,
				endSeconds: closeEnd
			}
		];
	}
	if (durationSeconds <= 3.0) {
		const start = durationSeconds <= 0.05 ? 0 : Math.min(0.3, floor3(maxEnd * 0.15));
		const safeStart = start < maxEnd ? start : 0;
		return [
			{
				kind: 'opening',
				startSeconds: safeStart,
				endSeconds: maxEnd
			}
		];
	}

	const openStart = Math.min(1.2, floor3(maxEnd * 0.1));
	const available = maxEnd - openStart;
	const gap = Math.min(0.4, Math.max(0.05, floor3(available * 0.05)));
	const usable = Math.max(0.2, available - gap);
	const openDuration = floor3(Math.min(7.0, usable * (7 / 12)));
	const closeDuration = floor3(Math.min(5.0, Math.max(0.1, usable - openDuration)));
	const openEnd = floor3(openStart + openDuration);
	const closeEnd = maxEnd;
	const closeStart = floor3(Math.max(floor3(openEnd + 0.01), floor3(closeEnd - closeDuration)));

	if (openEnd <= openStart || closeStart >= closeEnd || openEnd >= closeStart) {
		return [{ kind: 'opening', startSeconds: openStart, endSeconds: closeEnd }];
	}

	return [
		{ kind: 'opening', startSeconds: openStart, endSeconds: openEnd },
		{ kind: 'closing', startSeconds: closeStart, endSeconds: closeEnd }
	];
}
