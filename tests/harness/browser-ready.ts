// SPDX-License-Identifier: MIT
import { chromium, type FullConfig } from '@playwright/test';

// The health route can answer before Vite has compiled the Command UI. Check
// hydration separately on each server, with no cookies shared with the tests.
export default async function browserReady(config: FullConfig) {
	const browser = await chromium.launch();
	try {
		for (const { name, use } of config.projects) {
			if (!use.baseURL || new URL(use.baseURL).hostname !== '127.0.0.1') {
				throw new Error(`Expected a loopback auth server for ${name}`);
			}
			const page = await browser.newPage({ baseURL: use.baseURL });
			try {
				const response = await page.goto('/?station=command', {
					waitUntil: 'domcontentloaded',
					timeout: 60_000
				});
				if (!response?.ok()) throw new Error(`Command returned ${response?.status()}`);
				await page.locator('#studio-boot').waitFor({ state: 'detached', timeout: 60_000 });
				const ready = name === 'local' ? 'sidebar-toggle-button' : 'sign-in-panel';
				await page.getByTestId(ready).waitFor({ state: 'visible', timeout: 60_000 });
			} catch (cause) {
				throw new Error(`Auth browser startup failed on ${name}`, { cause });
			} finally {
				await page.close();
			}
		}
	} finally {
		await browser.close();
	}
}
