// SPDX-License-Identifier: MIT
import { expect, test, type Locator } from '@playwright/test';

test.use({
	hasTouch: true,
	reducedMotion: 'reduce',
	serviceWorkers: 'block',
	storageState: { cookies: [], origins: [] }
});

async function reachable(target: Locator) {
	await expect(target).toBeInViewport({ ratio: 0.98 });
	await expect
		.poll(() =>
			target.evaluate((el) => {
				const box = el.getBoundingClientRect();
				return el.contains(
					document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
				);
			})
		)
		.toBe(true);
}

test('compact Studio keeps running order, library, display and Co-Drive controls reachable', async ({
	page,
	context,
	baseURL
}) => {
	test.skip(
		!baseURL || !/^http:\/\/127\.0\.0\.1:\d+\/?$/u.test(baseURL),
		'Local Vite fixture only'
	);
	const origin = new URL(baseURL!).origin;
	const ids = Array.from({ length: 12 }, (_, n) => `sample-${n + 1}`);
	const fixtures: Record<string, unknown> = {
		'/api/local/show-compiler/state': {
			schema: 'aimvs-dj-sets-state/v2',
			revision: 1,
			comps: [
				{ id: 'draft', title: 'Sample programme', name: 'Sample', clipIds: ids, targetMinutes: 30 }
			]
		},
		'/api/local/show-compiler/catalog': {
			items: ids.map((id) => ({
				id,
				name: id,
				title: id,
				artist: 'Sample artist',
				path: `/fixture/${id}.mp4`,
				durationSeconds: 90,
				kind: 'clip',
				safetyStatus: 'clear'
			}))
		},
		'/api/local/show-compiler/corrections': { revision: 1, entries: {} },
		'/api/local/show-compiler/plan': {
			revision: 1,
			fps: 30,
			reviewOnly: true,
			comps: [],
			programming: { ok: true, issues: [] }
		},
		'/api/local/agent-os/backend': { ok: true, backend: { provider: 'nexartis', ready: true } }
	};
	// No app API, media, telemetry or provider request reaches a real backend.
	await context.routeWebSocket('**/*', () => {});
	await context.route('**/*', (route) => {
		const request = route.request();
		const url = new URL(request.url());
		if (url.origin !== origin) return route.abort();
		if (request.method() !== 'GET') return route.fulfill({ status: 204 });
		if (!url.pathname.startsWith('/api/')) return route.continue();
		if (url.pathname === '/api/local/agent-os/stream') {
			return route.fulfill({ contentType: 'text/event-stream', body: 'retry: 60000\n\n' });
		}
		const body = fixtures[url.pathname];
		return route.fulfill({ status: body ? 200 : 404, json: body ?? { ok: false } });
	});

	await page.setViewportSize({ width: 320, height: 568 });
	await page.goto('/?station=compiler');
	await expect(page.locator('#studio-boot')).toHaveCount(0);
	const order = page.locator('[data-oaei-target="compiler-running-order"] > li');
	const catalog = page.locator('[data-oaei-target="compiler-catalog-rail"] .catalog-list > li');
	for (const [width, height] of [
		[320, 568],
		[390, 844],
		[768, 1024],
		[1024, 768]
	]) {
		await test.step(`${width} × ${height}`, async () => {
			await page.setViewportSize({ width, height });
			for (const rows of [order, catalog]) {
				await expect(rows).toHaveCount(ids.length);
				for (const item of [rows.first(), rows.last()]) {
					await item.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
					await reachable(item);
				}
			}
		});
	}

	await page.setViewportSize({ width: 320, height: 568 });
	const sidebar = page.getByTestId('sidebar-toggle-button');
	for (const expanded of [false, true]) {
		await expect(sidebar).toHaveAttribute('aria-expanded', String(expanded));
		await page.getByTestId('compiler-layout-trigger').tap();
		await reachable(page.getByTestId('compiler-layout-popover'));
		await page.keyboard.press('Escape');
		await sidebar.tap();
	}
	// A tap auto-scrolls a clipped header, masking a launcher users cannot see.
	const launcher = page.getByTestId('dock-codrive-button');
	await reachable(launcher);
	await launcher.tap();
	const rail = page.getByTestId('agent-codrive-rail');
	await reachable(rail.getByRole('button', { name: 'Raw', exact: true }));
	await reachable(rail.getByRole('textbox', { name: 'Send Co-Drive signal or instruction' }));
	await rail.getByRole('button', { name: 'Close Co-Drive' }).tap();
	await expect(rail).toHaveCount(0);
});
