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
		spawnSync('sh', ['-c', 'curl -fsSL https://deno.land/install.sh | sh'], {
			stdio: 'inherit'
		});
		if (existsSync(homeDeno)) {
			denoBin = homeDeno;
		}
	}
}

console.log(`[test:desktop] Running desktop tests with ${denoBin}...`);
const res = spawnSync(denoBin, ['test', '-A', 'desktop/test/'], {
	stdio: 'inherit'
});

process.exit(res.status ?? 0);
