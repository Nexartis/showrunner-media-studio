// SPDX-License-Identifier: MIT
import { existsSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

import { createLocalSqliteControlPlaneStore } from '../../src/lib/server/local-sqlite/node.ts';

const [databasePath, readyPath, gatePath] = process.argv.slice(2);
if (!databasePath || !readyPath || !gatePath) throw new Error('missing_process_fixture_argument');

const store = createLocalSqliteControlPlaneStore({ path: databasePath });
writeFileSync(readyPath, 'ready');
while (!existsSync(gatePath)) await delay(2);

const result = store.createProjectIdempotently({
	id: 'project-race',
	tenantRef: 'tenant-race',
	name: 'Race-safe project'
});
store.close();
process.stdout.write(JSON.stringify(result));
