// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

let denoBin = 'deno';
const homeDeno = join(homedir(), '.deno', 'bin', 'deno');

// Check if deno is in PATH
const check = spawnSync('which', ['deno'], { encoding: 'utf8' });
if (check.status !== 0) {
	if (existsSync(homeDeno)) {
		denoBin = homeDeno;
	} else {
		console.log('[test:desktop] Deno not found in PATH, auto-installing via install script...');
		const install = spawnSync('sh', ['-c', 'curl -fsSL https://deno.land/install.sh | sh'], {
			stdio: 'inherit'
		});
		if (install.status !== 0 || !existsSync(homeDeno)) {
			console.error('[test:desktop] deno_unavailable: install did not produce a usable binary');
			process.exit(1);
		}
		denoBin = homeDeno;
	}
}

console.log(`[test:desktop] Typechecking desktop/main.ts with ${denoBin}...`);
const typecheck = spawnSync(denoBin, ['check', 'desktop/main.ts'], {
	stdio: 'inherit'
});
if (typecheck.error || typecheck.status !== 0) {
	if (typecheck.error) {
		console.error(`[test:desktop] desktop_typecheck_spawn_failed: ${typecheck.error.message}`);
	}
	process.exit(typecheck.status ?? 1);
}

console.log(`[test:desktop] Running desktop tests with ${denoBin}...`);
const res = spawnSync(denoBin, ['test', '-A', 'desktop/test/'], {
	stdio: 'inherit'
});

if (res.error) {
	console.error(`[test:desktop] desktop_tests_spawn_failed: ${res.error.message}`);
	process.exit(1);
}
process.exit(res.status ?? 1);
