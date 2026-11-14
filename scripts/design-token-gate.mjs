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

import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const COMPONENT_DIR = join(ROOT, 'src', 'lib', 'components', 'studio');
const PIN_PATH = join(ROOT, 'scripts', 'design-token-pins.json');

/** Counts CSS/hex colour literals: #rgb, #rgba, #rrggbb, #rrggbbaa. */
const HEX_LITERAL = /#[0-9a-fA-F]{3,8}\b/g;

const args = new Set(process.argv.slice(2));
const shouldUpdate = args.has('--update');
const asJson = args.has('--json');

function countHex(source) {
	const matches = source.match(HEX_LITERAL);
	return matches ? matches.length : 0;
}

function collect() {
	const counts = {};
	if (!existsSync(COMPONENT_DIR)) return counts;
	const walk = (directory) => {
		for (const entry of readdirSync(directory, { withFileTypes: true })) {
			const full = join(directory, entry.name);
			if (entry.isDirectory()) {
				walk(full);
				continue;
			}
			if (!entry.name.endsWith('.svelte')) continue;
			const key = relative(COMPONENT_DIR, full).split(sep).join('/');
			counts[key] = countHex(readFileSync(full, 'utf8'));
		}
	};
	walk(COMPONENT_DIR);
	return counts;
}

function loadPins() {
	if (!existsSync(PIN_PATH)) return null;
	try {
		return JSON.parse(readFileSync(PIN_PATH, 'utf8'));
	} catch (error) {
		console.error(
			`design_token_gate_invalid_pins — ${relative(ROOT, PIN_PATH)} is not valid JSON: ${error.message}`
		);
		process.exit(2);
	}
}

const current = collect();
const total = Object.values(current).reduce((sum, n) => sum + n, 0);

if (shouldUpdate) {
	const payload = {
		schema: 'nexartis-design-token-pins/v1',
		note: 'Raw hex-literal ceiling per studio component. Lower by paying debt down; never raise without a recorded reason.',
		updatedAt: new Date().toISOString().slice(0, 10),
		total,
		files: Object.fromEntries(Object.entries(current).sort(([a], [b]) => a.localeCompare(b)))
	};
	writeFileSync(PIN_PATH, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
	console.log(`design_token_pins_updated total=${total} files=${Object.keys(current).length}`);
	process.exit(0);
}

const pins = loadPins();
if (!pins) {
	console.error(
		`design_token_pins_missing — run \`node scripts/design-token-gate.mjs --update\` to establish the baseline.`
	);
	process.exit(2);
}

const regressions = [];
for (const [file, count] of Object.entries(current)) {
	const pin = pins.files?.[file];
	if (pin === undefined) {
		// A new component arrives with a budget of zero unless it is pinned.
		if (count > 0) regressions.push({ file, pin: 0, count, delta: count, reason: 'unpinned_file' });
		continue;
	}
	if (count > pin) regressions.push({ file, pin, count, delta: count - pin, reason: 'pin_exceeded' });
}

const reductions = Object.entries(current)
	.filter(([file, count]) => typeof pins.files?.[file] === 'number' && count < pins.files[file])
	.map(([file, count]) => ({ file, pin: pins.files[file], count, delta: pins.files[file] - count }));

if (asJson) {
	console.log(JSON.stringify({ total, pinnedTotal: pins.total, regressions, reductions }, null, 2));
} else {
	console.log(`design-token ratchet — raw hex literals: ${total} (pinned ${pins.total})`);
	for (const row of regressions) {
		console.log(`  ✗ ${row.file}: ${row.count} > pin ${row.pin} (+${row.delta}) [${row.reason}]`);
	}
	for (const row of reductions) {
		console.log(`  ↓ ${row.file}: ${row.count} < pin ${row.pin} (−${row.delta}) — re-pin with --update`);
	}
}

if (regressions.length > 0) {
	console.error(
		`design_token_palette_regression — ${regressions.length} file(s) added raw hex. Consume a token from src/lib/styles/tokens.css, or a role token if one is missing.`
	);
	process.exit(1);
}

console.log('design_token_gate_clean');
