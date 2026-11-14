#!/usr/bin/env node
/**
 * SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
 *
 * design-token-gate — the debt ratchet for palette drift.
 *
 * `src/lib/styles/tokens.css` is the ratified colour/shape vocabulary
 * (Nexartis Full Stack Application Standard, ADR-003 + ADR-2026-09-15).
 * Operator surfaces must consume it. A raw hex literal in a component is debt:
 * it silently re-fragments the palette so the same control renders differently
 * on different stations.
 *
 * SCAN SCOPE (repo-relative keys):
 *   - src/lib/components/**\/*.svelte   (every station + UI primitive)
 *   - src/routes/**\/*.svelte           (route-level operator surfaces)
 *
 * SANCTIONED EXCEPTIONS (checked, never pinned):
 *   - src/app.html — the pre-CSS boot splash. `tokens.css` is not loaded at
 *     first paint, so this one file may inline the six role values it needs.
 *     The gate asserts every hex literal in it equals a declared token value
 *     and that all six roles are present, so the splash cannot drift from
 *     `tokens.css`. This is the single sanctioned inline exception.
 *   - src/lib/studio/content-colors.ts and src/lib/finishing/presets.ts —
 *     content/canvas colours (burned into video, never UI chrome). They are
 *     not `.svelte` files and stay out of this gate by construction.
 *
 * This gate PINS the current raw-hex count per component and refuses any
 * increase. It never blocks a decrease — paying debt down is always allowed and
 * the pin is lowered by re-running with --update.
 *
 * A ratchet that only counts can be gamed; this one also refuses NEW raw hex in
 * a file that is already clean, so a token-clean surface can never regress.
 *
 * Usage:
 *   node scripts/design-token-gate.mjs            # check (exit 1 on increase)
 *   node scripts/design-token-gate.mjs --update   # re-pin to current counts
 *   node scripts/design-token-gate.mjs --json     # machine-readable report
 *
 * Wire: `validate:foundation`.
 */

import { readFileSync, renameSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname, relative, sep, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PIN_PATH = join(ROOT, 'scripts', 'design-token-pins.json');
const TOKENS_PATH = join(ROOT, 'src', 'lib', 'styles', 'tokens.css');
const APP_HTML_PATH = join(ROOT, 'src', 'app.html');

export const SCAN_ROOTS = [
	{ scope: 'src/lib/components', dir: join(ROOT, 'src', 'lib', 'components') },
	{ scope: 'src/routes', dir: join(ROOT, 'src', 'routes') }
];

/** The single sanctioned inline-colour exception (pre-CSS first paint). */
export const BOOT_SPLASH_TOKENS = [
	'--color-surface-bg',
	'--color-text-primary',
	'--color-text-muted',
	'--color-border-strong',
	'--color-accent-interactive',
	'--color-brand-accent'
];

/** Counts CSS/hex colour literals: #rgb, #rgba, #rrggbb, #rrggbbaa. */
const HEX_LITERAL_SOURCE = '#[0-9a-fA-F]{3,8}\\b';
const HEX_LITERAL = new RegExp(HEX_LITERAL_SOURCE, 'g');

/**
 * @param {string} source
 * @returns {number}
 */
export function countHex(source) {
	const matches = source.match(HEX_LITERAL);
	return matches ? matches.length : 0;
}

/**
 * @param {typeof SCAN_ROOTS} roots
 * @returns {Record<string, number>}
 */
export function collectSvelteHex(roots = SCAN_ROOTS) {
	/** @type {Record<string, number>} */
	const counts = {};
	/** @param {string} directory */
	const walk = (directory) => {
		const entries = readdirSync(directory, { withFileTypes: true }).sort((a, b) =>
			a.name.localeCompare(b.name)
		);
		for (const entry of entries) {
			const full = join(directory, entry.name);
			if (entry.isDirectory()) {
				walk(full);
				continue;
			}
			if (!entry.name.endsWith('.svelte')) continue;
			const key = relative(ROOT, full).split(sep).join('/');
			counts[key] = countHex(readFileSync(full, 'utf8'));
		}
	};
	for (const root of roots) {
		if (existsSync(root.dir)) walk(root.dir);
	}
	return counts;
}

/**
 * Pure ratchet evaluation, exported for the offline self-test.
 * A file absent from `pinned` gets a budget of zero.
 *
 * @param {Record<string, number>} current
 * @param {Record<string, number>} pinned
 * @returns {{ regressions: Array<{file: string, pin: number, count: number, delta: number, reason: string}>, reductions: Array<{file: string, pin: number, count: number, delta: number}> }}
 */
export function evaluateRatchet(current, pinned = {}) {
	/** @type {Array<{file: string, pin: number, count: number, delta: number, reason: string}>} */
	const regressions = [];
	for (const [file, count] of Object.entries(current)) {
		const pin = pinned[file];
		if (pin === undefined) {
			if (count > 0) {
				regressions.push({ file, pin: 0, count, delta: count, reason: 'unpinned_file' });
			}
			continue;
		}
		if (count > pin) {
			regressions.push({ file, pin, count, delta: count - pin, reason: 'pin_exceeded' });
		}
	}
	/** @type {Array<{file: string, pin: number, count: number, delta: number}>} */
	const reductions = Object.entries(current)
		.filter(([file, count]) => typeof pinned[file] === 'number' && count < pinned[file])
		.map(([file, count]) => ({ file, pin: pinned[file], count, delta: pinned[file] - count }));
	return { regressions, reductions };
}

/**
 * Extract declared hex values from tokens.css, keyed by custom-property name.
 *
 * @param {string} css
 * @returns {Record<string, string>}
 */
export function parseTokenHexValues(css) {
	/** @type {Record<string, string>} */
	const values = {};
	const declaration = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi;
	let match;
	while ((match = declaration.exec(css))) {
		const hex = match[2].match(new RegExp(HEX_LITERAL_SOURCE, 'i'));
		if (hex) values[match[1]] = hex[0].toLowerCase();
	}
	return values;
}

/**
 * Assert the boot splash is exactly the declared token values.
 * Returns problems instead of throwing so a test can exercise a mutated splash.
 *
 * @param {string} html
 * @param {Record<string, string>} tokenValues
 * @returns {{ ok: boolean, problems: Array<{kind: string, token?: string, value?: string}>, allowed: string[], used: string[] }}
 */
export function checkBootSplash(html, tokenValues) {
	/** @type {Array<{kind: string, token?: string, value?: string}>} */
	const problems = [];
	/** @type {Set<string>} */
	const allowed = new Set();
	for (const token of BOOT_SPLASH_TOKENS) {
		const value = tokenValues[token];
		if (!value) {
			problems.push({ kind: 'missing_token', token });
			continue;
		}
		allowed.add(value);
	}
	const present = [...new Set((html.match(HEX_LITERAL) ?? []).map((hex) => hex.toLowerCase()))];
	for (const value of present) {
		if (!allowed.has(value)) problems.push({ kind: 'foreign_hex', value });
	}
	for (const token of BOOT_SPLASH_TOKENS) {
		const value = tokenValues[token];
		if (value && !present.includes(value)) problems.push({ kind: 'token_value_absent', token });
	}
	return {
		ok: problems.length === 0,
		problems,
		allowed: [...allowed].sort(),
		used: present.sort()
	};
}

function loadPins() {
	if (!existsSync(PIN_PATH)) return null;
	try {
		return JSON.parse(readFileSync(PIN_PATH, 'utf8'));
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		console.error(
			`design_token_gate_invalid_pins — ${relative(ROOT, PIN_PATH)} is not valid JSON: ${detail}`
		);
		process.exit(2);
	}
}

function main() {
	const args = new Set(process.argv.slice(2));
	const shouldUpdate = args.has('--update');
	const asJson = args.has('--json');

	const current = collectSvelteHex();
	const total = Object.values(current).reduce((sum, n) => sum + n, 0);
	const fileCount = Object.keys(current).length;

	const splash = checkBootSplash(
		readFileSync(APP_HTML_PATH, 'utf8'),
		parseTokenHexValues(readFileSync(TOKENS_PATH, 'utf8'))
	);

	if (shouldUpdate) {
		const payload = {
			schema: 'nexartis-design-token-pins/v1',
			note: 'Raw hex-literal ceiling per .svelte operator surface (src/lib/components + src/routes). Lower by paying debt down; never raise without a recorded reason. src/app.html boot splash is checked against tokens.css, never pinned.',
			updatedAt: new Date().toISOString().slice(0, 10),
			total,
			files: Object.fromEntries(Object.entries(current).sort(([a], [b]) => a.localeCompare(b)))
		};
		const temp = `${PIN_PATH}.${process.pid}.tmp`;
		writeFileSync(temp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
		renameSync(temp, PIN_PATH);
		console.log(
			`design_token_pins_updated total=${total} files=${fileCount} boot_splash=${splash.ok ? 'clean' : 'drift'}`
		);
		if (!splash.ok) {
			for (const problem of splash.problems) {
				console.error(`  ✗ boot splash ${problem.kind}: ${problem.token ?? problem.value}`);
			}
			console.error(
				'design_token_boot_splash_drift — src/app.html must inline only the declared token values.'
			);
			process.exit(1);
		}
		process.exit(0);
	}

	const pins = loadPins();
	if (!pins) {
		console.error(
			`design_token_pins_missing — run \`node scripts/design-token-gate.mjs --update\` to establish the baseline.`
		);
		process.exit(2);
	}

	const { regressions, reductions } = evaluateRatchet(current, pins.files);
	const stalePins = Object.keys(pins.files ?? {}).filter((file) => !(file in current));

	if (asJson) {
		console.log(
			JSON.stringify(
				{
					total,
					pinnedTotal: pins.total,
					fileCount,
					pinnedFileCount: Object.keys(pins.files ?? {}).length,
					scanScope: SCAN_ROOTS.map((root) => `${root.scope}/**/*.svelte`),
					bootSplash: splash,
					regressions,
					reductions,
					stalePins
				},
				null,
				2
			)
		);
	} else {
		console.log(
			`design-token ratchet — raw hex literals: ${total} (pinned ${pins.total}) across ${fileCount} svelte files`
		);
		for (const row of regressions) {
			console.log(`  ✗ ${row.file}: ${row.count} > pin ${row.pin} (+${row.delta}) [${row.reason}]`);
		}
		for (const row of reductions) {
			console.log(
				`  ↓ ${row.file}: ${row.count} < pin ${row.pin} (−${row.delta}) — re-pin with --update`
			);
		}
		for (const file of stalePins) {
			console.log(`  ⚠ stale pin ${file}: file absent — re-pin with --update`);
		}
		if (splash.ok) {
			console.log(
				`  ✓ boot splash: ${BOOT_SPLASH_TOKENS.length} role tokens, ${splash.used.length} inline values, 0 drift (sanctioned exception)`
			);
		} else {
			for (const problem of splash.problems) {
				console.log(`  ✗ boot splash ${problem.kind}: ${problem.token ?? problem.value}`);
			}
		}
	}

	if (!splash.ok) {
		console.error(
			'design_token_boot_splash_drift — src/app.html must inline exactly the declared token values (the single sanctioned exception).'
		);
		process.exit(1);
	}

	if (regressions.length > 0) {
		console.error(
			`design_token_palette_regression — ${regressions.length} file(s) added raw hex. Consume a token from src/lib/styles/tokens.css, or a role token if one is missing.`
		);
		process.exit(1);
	}

	console.log('design_token_gate_clean');
}

const invokedDirectly =
	process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main();
