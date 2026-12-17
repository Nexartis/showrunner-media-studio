// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';
import {
	ALLOWED_ORIGIN_LICENSE_CODES,
	computeOriginCreditOverlayIntervals,
	formatOriginAttributionCredit,
	hasOriginControlChars,
	originAttributionSchema,
	sanitizeOriginCustodianName,
	stripOriginControlChars,
	validateOriginAttribution,
	type OriginAttribution
} from '../../src/lib/origin-attribution';
import {
	CHANNEL_BRAND_PRESETS,
	getChannelBrandPreset,
	resolveChannelBrandPreset
} from '../../src/lib/finishing/channel-brand-presets';
import { safeAreaGuide } from '../../src/lib/finishing/safe-areas';
import { escapeDrawtext } from '../../src/lib/server/quality/native-finishing';

function makeValidOrigin(overrides: Partial<OriginAttribution> = {}): OriginAttribution {
	return {
		originSource: 'nasa_av',
		originAgencyOrAuthor: 'NASA Marshall Space Flight Center',
		originTitle: 'Apollo 11 Launch Film Reel',
		originUrl: 'https://images.nasa.gov/details/apollo-11-launch',
		originYear: 1969,
		licenseCode: 'US-GOV-PD',
		licenseUrl: 'https://www.usa.gov/government-copyright',
		archiveIdentifier: 'NARA-255-APOLLO-11',
		...overrides
	};
}

describe('Origin Attribution Canonical Contract & License Firewall', () => {
	it('accepts all commercial-safe public domain / CC-BY license codes and defaults custodianRole', () => {
		for (const code of ALLOWED_ORIGIN_LICENSE_CODES) {
			const res = validateOriginAttribution(makeValidOrigin({ licenseCode: code }));
			expect(res.ok).toBe(true);
			if (res.ok) {
				expect(res.originAttribution.licenseCode).toBe(code);
				expect(res.originAttribution.custodianRole).toBe('archivist_custodian');
			}
		}

		const remixCustodian = originAttributionSchema.parse(
			makeValidOrigin({
				licenseCode: 'CC-BY-4.0',
				custodianRole: 'curated_remix_custodian',
				originYear: null
			})
		);
		expect(remixCustodian.custodianRole).toBe('curated_remix_custodian');
		expect(remixCustodian.originYear).toBeNull();
	});

	it('rejects non-commercial, no-derivatives, share-alike, and proprietary license codes', () => {
		for (const badCode of [
			'CC-BY-NC-4.0',
			'CC-BY-SA-3.0-IGO',
			'CC-BY-ND-4.0',
			'ARR',
			'CC-BY-NC-SA-4.0'
		]) {
			const res = validateOriginAttribution({
				...makeValidOrigin(),
				licenseCode: badCode
			});
			expect(res.ok).toBe(false);
		}
	});

	it('blocks non-HTTPS, embedded credentials, localhost, private/link-local IPv4, IPv6 ULA/link-local, and ::ffff: mapped IPv4', () => {
		const unsafeUrls = [
			'http://images.nasa.gov/item/1',
			'javascript:alert(1)',
			'data:text/html,hi',
			'https://user:pass@images.nasa.gov/item/1',
			'https://@images.nasa.gov/item',
			'https://localhost/item/1',
			'https://sub.localhost/item/1',
			'https://archive.local/item/1',
			'https://metadata.google.internal/computeMetadata/v1/',
			'https://10.0.0.5/item',
			'https://127.0.0.1/item',
			'https://169.254.169.254/latest/meta-data/',
			'https://172.16.0.1/item',
			'https://172.31.255.255/item',
			'https://192.168.1.10/item',
			'https://100.64.0.1/item',
			'https://0.0.0.0/item',
			'https://[::1]/item',
			'https://[::7f00:1]/item',
			'https://[::127.0.0.1]/item',
			'https://[fc00::1]/item',
			'https://[fd12:3456::1]/item',
			'https://[fe80::1]/item',
			'https://[::ffff:127.0.0.1]/item',
			'https://[::ffff:0:127.0.0.1]/item',
			'https://[::ffff:169.254.169.254]/item',
			'https://[64:ff9b::127.0.0.1]/item',
			'https://[64:ff9b:1::127.0.0.1]/item',
			'https://[2002:7f00:1::]/item',
			'https://[2002:a9fe:a9fe::]/item',
			'https://224.0.0.1/item',
			'https://239.255.255.250/item',
			'https://198.18.0.1/item',
			'https://198.19.255.254/item',
			'https://[2001::1]/item',
			'https://[ff02::1]/item'
		];

		for (const badUrl of unsafeUrls) {
			const resOrigin = validateOriginAttribution(makeValidOrigin({ originUrl: badUrl }));
			expect(resOrigin.ok).toBe(false);
			const resLicense = validateOriginAttribution(makeValidOrigin({ licenseUrl: badUrl }));
			expect(resLicense.ok).toBe(false);
		}
	});

	it('enforces control-character rejection, year bounds, strict keys, and prototype-pollution guards', () => {
		expect(validateOriginAttribution(makeValidOrigin({ originAgencyOrAuthor: 'NASA\x00' })).ok).toBe(
			false
		);
		expect(validateOriginAttribution(makeValidOrigin({ originTitle: 'Title\nLine2' })).ok).toBe(
			false
		);
		expect(validateOriginAttribution(makeValidOrigin({ archiveIdentifier: 'ID\x7f' })).ok).toBe(
			false
		);
		expect(validateOriginAttribution(makeValidOrigin({ originSource: 'NASA_BAD' })).ok).toBe(false);

		expect(validateOriginAttribution(makeValidOrigin({ originYear: 1800 })).ok).toBe(true);
		expect(validateOriginAttribution(makeValidOrigin({ originYear: 2100 })).ok).toBe(true);
		expect(validateOriginAttribution(makeValidOrigin({ originYear: 1799 })).ok).toBe(false);
		expect(validateOriginAttribution(makeValidOrigin({ originYear: 2101 })).ok).toBe(false);
		expect(validateOriginAttribution(makeValidOrigin({ originYear: 1999.5 })).ok).toBe(false);

		const protoPolluted = JSON.parse(
			`{"__proto__":{"polluted":true},${JSON.stringify(makeValidOrigin()).slice(1)}`
		);
		expect(validateOriginAttribution(protoPolluted).ok).toBe(false);
		expect(validateOriginAttribution({ ...makeValidOrigin(), unexpectedField: 'nope' }).ok).toBe(
			false
		);
	});
});

describe('formatOriginAttributionCredit, Email Masking & FFmpeg Control-Char Safety', () => {
	it('masks raw email addresses so @ never leaks into overlays or captions', () => {
		const fromEmail = formatOriginAttributionCredit(makeValidOrigin(), 'laura@musicvideoshow.ai');
		expect(fromEmail.custodian).toBe('laura');
		expect(fromEmail.licenseLine).toBe('US-GOV-PD · NARA-255-APOLLO-11 · CUSTODIAN laura');
		expect(fromEmail.text).not.toContain('@');

		const fromAngleEmail = formatOriginAttributionCredit(
			makeValidOrigin(),
			'Tony Rose <tony@nexartis.com>'
		);
		expect(fromAngleEmail.custodian).toBe('Tony Rose');
		expect(fromAngleEmail.text).not.toContain('@');

		expect(sanitizeOriginCustodianName('@domain.com')).toBe('OCME Custodian');
		expect(sanitizeOriginCustodianName('   ')).toBe('OCME Custodian');
		expect(sanitizeOriginCustodianName(null)).toBe('OCME Custodian');
		expect(sanitizeOriginCustodianName(undefined)).toBe('OCME Custodian');
		expect(sanitizeOriginCustodianName('Archivist Alpha')).toBe('Archivist Alpha');
	});

	it('strips control characters and formats clean 3-line structured credit fields', () => {
		const malicious = {
			...makeValidOrigin(),
			originTitle: 'Apollo\r\n11\x00Launch',
			originAgencyOrAuthor: 'NASA\tMSFC\x1b[31m',
			archiveIdentifier: 'NARA\x07-255'
		};
		const credit = formatOriginAttributionCredit(malicious, 'Archivist\n\x00One');
		expect(credit.headline).toBe('Apollo 11Launch');
		expect(credit.byline).toBe('NASA MSFC[31m · nasa_av (1969)');
		expect(credit.licenseLine).toBe('US-GOV-PD · NARA-255 · CUSTODIAN Archivist One');
		for (const field of [credit.headline, credit.byline, credit.licenseLine, credit.custodian]) {
			expect(hasOriginControlChars(field)).toBe(false);
		}
		expect(stripOriginControlChars('a\x00b\r\nc\x7fd')).toBe('a b cd'.replace('a b', 'ab'));

		const noYear = formatOriginAttributionCredit(makeValidOrigin({ originYear: null }));
		expect(noYear.byline).toBe('NASA Marshall Space Flight Center · nasa_av');
		expect(noYear.licenseLine).toBe('US-GOV-PD · NARA-255-APOLLO-11 · CUSTODIAN OCME Custodian');
	});

	it('strips unsafe control characters and escapes filtergraph metacharacters in escapeDrawtext', () => {
		const injected = "Title: %{pts}\x00\r\nLine2';[out]nullsrc";
		const escaped = escapeDrawtext(injected);
		expect(hasOriginControlChars(escaped.replaceAll('\n', ''))).toBe(false);
		expect(escaped).toContain('%%{pts}');
		expect(escaped).toContain("\\[out\\]");
		expect(escaped).toContain("\\;");
		expect(escaped).toContain("\\\\:");
	});
});

describe('Origin Credit Card Clamped Timing Intervals (1.2s-8.2s + 5.0s Reprise)', () => {
	it('emits 1.2s-8.2s opening and 5.0s closing reprise when clip duration >= 14s', () => {
		expect(computeOriginCreditOverlayIntervals(14)).toEqual([
			{ kind: 'opening', startSeconds: 1.2, endSeconds: 8.2 },
			{ kind: 'closing', startSeconds: 9, endSeconds: 14 }
		]);
		expect(computeOriginCreditOverlayIntervals(60)).toEqual([
			{ kind: 'opening', startSeconds: 1.2, endSeconds: 8.2 },
			{ kind: 'closing', startSeconds: 55, endSeconds: 60 }
		]);
	});

	it('clamps intervals cleanly without exceeding bounds or overlapping on fractional FFprobe durations', () => {
		for (const duration of [
			0.5,
			1.5,
			3,
			4,
			6,
			8.5,
			10,
			10.416667,
			12,
			13.5,
			13.99,
			13.9996,
			14.0006,
			60.1236
		]) {
			const intervals = computeOriginCreditOverlayIntervals(duration);
			expect(intervals.length).toBeGreaterThanOrEqual(1);
			for (let i = 0; i < intervals.length; i += 1) {
				const iv = intervals[i];
				expect(iv.startSeconds).toBeGreaterThanOrEqual(0);
				expect(iv.endSeconds).toBeLessThanOrEqual(duration);
				expect(iv.endSeconds).toBeGreaterThan(iv.startSeconds);
				if (i > 0) {
					expect(iv.startSeconds).toBeGreaterThan(intervals[i - 1].endSeconds);
				}
			}
		}

		expect(computeOriginCreditOverlayIntervals(0.0004)).toEqual([]);
		expect(computeOriginCreditOverlayIntervals(0.002)).toEqual([]);
	});

	it('rejects non-positive or non-finite durations', () => {
		expect(() => computeOriginCreditOverlayIntervals(0)).toThrow(/origin_overlay_duration_invalid/);
		expect(() => computeOriginCreditOverlayIntervals(-5)).toThrow(/origin_overlay_duration_invalid/);
		expect(() => computeOriginCreditOverlayIntervals(Number.NaN)).toThrow(
			/origin_overlay_duration_invalid/
		);
	});
});

describe('10-Channel Brand & Label Preset Kit (CH 01-CH 10)', () => {
	it('defines CH 01 through CH 10 with complete palettes, typography, bugLabel, lowerThirdVariant, stingSpec, and broadcast safe-area alignment', () => {
		expect(CHANNEL_BRAND_PRESETS).toHaveLength(10);
		const broadcast = safeAreaGuide('broadcast');
		const seenCodes = new Set<string>();
		const seenSlugs = new Set<string>();

		for (let i = 0; i < 10; i += 1) {
			const preset = CHANNEL_BRAND_PRESETS[i];
			const expectedCode = `CH ${String(i + 1).padStart(2, '0')}`;
			expect(preset.channelCode).toBe(expectedCode);
			expect(preset.channelNumber).toBe(i + 1);
			expect(seenCodes.has(preset.channelCode)).toBe(false);
			expect(seenSlugs.has(preset.slug)).toBe(false);
			seenCodes.add(preset.channelCode);
			seenSlugs.add(preset.slug);

			for (const hex of Object.values(preset.palette)) {
				expect(hex).toMatch(/^#[0-9a-fA-F]{6}$/);
			}
			expect(preset.typography.headlineSizePx).toBeGreaterThan(preset.typography.bodySizePx);
			expect(preset.bugLabel.text).toContain(expectedCode);
			expect(preset.bugLabel.insetNormalized.x).toBeGreaterThanOrEqual(broadcast.box.x);
			expect(preset.bugLabel.insetNormalized.y).toBeGreaterThanOrEqual(broadcast.box.y);
			expect(preset.lowerThirdVariant.length).toBeGreaterThan(0);
			expect(preset.stingSpec.durationSeconds).toBeGreaterThan(0);
			expect(preset.stingSpec.audioTag.length).toBeGreaterThan(0);

			expect(preset.safeArea.id).toBe('broadcast');
			expect(preset.safeArea.box).toEqual(broadcast.box);
			expect(preset.lowerThirdGeometry.x).toBeGreaterThanOrEqual(broadcast.box.x);
			expect(
				preset.lowerThirdGeometry.x + preset.lowerThirdGeometry.maxWidth
			).toBeLessThanOrEqual(broadcast.box.x + broadcast.box.width + 1e-6);
			expect(preset.lowerThirdGeometry.y).toBeGreaterThanOrEqual(broadcast.box.y);
			expect(
				preset.lowerThirdGeometry.y + preset.lowerThirdGeometry.maxHeight
			).toBeLessThanOrEqual(broadcast.box.y + broadcast.box.height + 1e-6);
		}

		expect(getChannelBrandPreset('CH 05')?.slug).toBe('the-deep-archive');
		expect(getChannelBrandPreset(10)?.channelCode).toBe('CH 10');
		expect(resolveChannelBrandPreset('unknown').channelCode).toBe('CH 01');
	});
});
