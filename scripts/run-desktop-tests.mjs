// SPDX-License-Identifier: MIT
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
		console.error(
			'[test:desktop] deno_unavailable: Deno 2.x is required to run desktop checks and tests.'
		);
		console.error(
			'[test:desktop] Install Deno manually (e.g. `pacman -S deno`, `brew install deno`, or https://docs.deno.com/runtime/getting_started/installation/) and ensure `deno` is on PATH.'
		);
		process.exit(1);
	}
}

console.log(`[test:desktop] Typechecking desktop/main.ts with ${denoBin}...`);
const typecheck = spawnSync(denoBin, ['check', '--config', 'desktop/deno.json', 'desktop/main.ts'], {
	stdio: 'inherit'
});
if (typecheck.error || typecheck.status !== 0) {
	if (typecheck.error) {
		console.error(`[test:desktop] desktop_typecheck_spawn_failed: ${typecheck.error.message}`);
	}
	process.exit(typecheck.status ?? 1);
}

console.log(`[test:desktop] Running desktop tests with ${denoBin}...`);
const res = spawnSync(denoBin, ['test', '--config', 'desktop/deno.json', '-A', 'desktop/test/'], {
	stdio: 'inherit'
});

if (res.error) {
	console.error(`[test:desktop] desktop_tests_spawn_failed: ${res.error.message}`);
	process.exit(1);
}
process.exit(res.status ?? 1);
