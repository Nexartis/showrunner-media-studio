// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { deploymentCsp } from '../../src/lib/server/studio-csp';

const manifest = JSON.parse(readFileSync('wrangler.jsonc', 'utf8'));
const dev = manifest.env.dev.vars.KRAKEN_URL;
const prod = manifest.env.prod.vars.KRAKEN_URL;
const prefix = "default-src 'self'; connect-src 'self' http://127.0.0.1:* http://localhost:* ";
const suffix = "; script-src 'self' 'nonce-random'; frame-ancestors 'none'";
const policy = prefix + dev + suffix;

describe('Kraken WebSocket policy', () => {
	it('uses only the production room origin on the production Worker', () => {
		expect(prod).toBe('wss://kraken.helixpods.ai');
		expect(dev).toBe('wss://kraken-dev.helixpods.ai');
		const adjusted = deploymentCsp(policy, 'prod');
		expect(adjusted).toBe(prefix + prod + suffix);
		expect(adjusted).not.toContain(dev);
		expect(deploymentCsp(adjusted, 'prod')).toBe(adjusted);
	});

	it.each(['dev', 'feature', 'local'] as const)('preserves the existing %s policy', (env) => {
		expect(deploymentCsp(policy, env)).toBe(policy);
	});

	it('leaves unrelated directives, similar names and stricter policies alone', () => {
		const strict = "connect-src 'none'; report-uri " + dev;
		expect(deploymentCsp(strict, 'prod')).toBe(strict);
		expect(deploymentCsp("default-src 'self'", 'prod')).toBe("default-src 'self'");
		expect(deploymentCsp('connect-src ' + dev + '.invalid', 'prod')).toBe('connect-src ' + dev + '.invalid');
		expect(deploymentCsp('CONNECT-SRC ' + dev, 'prod')).toBe('CONNECT-SRC ' + prod);
	});
});
