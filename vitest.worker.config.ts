import { cloudflarePool, readD1Migrations } from '@cloudflare/vitest-pool-workers';
import { defineConfig } from 'vitest/config';

const testMigrations = await readD1Migrations('./migrations');

export default defineConfig({
	test: {
		pool: cloudflarePool({
			miniflare: { bindings: { TEST_MIGRATIONS: testMigrations } },
			wrangler: {
				configPath: './wrangler.generation.jsonc',
				environment: 'dev'
			}
		}),
		include: ['tests/worker/**/*.{test,spec}.{js,ts}']
	}
});
