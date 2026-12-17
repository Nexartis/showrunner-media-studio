// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { randomUUID } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentOsDataDir } from '../src/lib/server/agent-os/session-hub.ts';
import {
	GATEWAY_PROFILE,
	gatewayConfiguration,
	probeGateway
} from '../src/lib/server/agent-os/nexartis-gateway.ts';

async function provision() {
	const dir = agentOsDataDir();
	const target = join(dir, GATEWAY_PROFILE);
	const config = gatewayConfiguration(process.env);
	if (!config?.profile)
		throw new Error(
			config?.error ??
				'Set GEN_AI_GATEWAY_URL, GEN_AI_GATEWAY_ID, GEN_AI_GATEWAY_MODEL, GEN_AI_TENANT_ID and GEN_AI_API_TOKEN in the server environment.'
		);
	if (existsSync(target) && !process.argv.includes('--replace')) {
		throw new Error('A gateway profile exists. Use --replace to rotate it after verification.');
	}
	const result = await probeGateway(config.profile);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const tmp = join(dir, GATEWAY_PROFILE + '.' + randomUUID());
	try {
		writeFileSync(tmp, JSON.stringify(config.profile) + '\n', { mode: 0o600, flag: 'wx' });
		if (process.argv.includes('--replace')) renameSync(tmp, target);
		else linkSync(tmp, target);
	} finally {
		rmSync(tmp, { force: true });
	}
	console.log('Verified and provisioned Nexartis AI Gateway for Co-Drive.', result.invokeId);
	console.log('Saved provider choices are unchanged. Reload Studio to pick up the connection.');
}

provision().catch((error) => {
	console.error(error.message);
	process.exitCode = 1;
});
