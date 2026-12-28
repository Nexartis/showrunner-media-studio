// SPDX-License-Identifier: MIT
import { test, expect } from '@playwright/test';
test('Home replaces the old overview and keeps motion and the tour under operator control', async ({
	page
}) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.goto('/?station=inbox&tab=overview');
	await expect(page.getByRole('link', { name: 'Studio home' })).toHaveAttribute(
		'aria-current',
		'page'
	);
	await expect(
		page.getByRole('button', { name: 'Play background motion', exact: true })
	).toBeVisible();
	await page.getByRole('button', { name: /Watch tour/ }).click();
	const movie = page.getByRole('dialog', { name: 'Studio tour' });
	await expect(movie).toBeVisible();
	await movie.getByRole('button', { name: 'Sequence' }).click();
	await expect(movie.getByRole('button', { name: 'Sequence' })).toHaveAttribute(
		'aria-current',
		'step'
	);
	await page.keyboard.press('Escape');
	await expect(movie).toBeHidden();
	await page.getByRole('button', { name: 'Compact view' }).click();
	await page.reload();
	await expect(page.getByRole('button', { name: 'Show intro' })).toBeVisible();
	await page.getByRole('button', { name: 'Open inbox' }).click();
	await expect(page.getByRole('tab', { name: 'Submissions', exact: true })).toHaveAttribute(
		'aria-selected',
		'true'
	);
	await expect(page.getByRole('tab', { name: 'Overview' })).toHaveCount(0);
});
test('hourly intake is explicit and never offers an OCME render switch', async ({ page }) => {
	let settings = { enabled: true, brandAimv: true };
	await page.route('**/api/local/intake/automation', async (route) => {
		if (route.request().method() === 'POST') settings = route.request().postDataJSON();
		await route.fulfill({
			json: {
				linked: true,
				settings,
				last: {
					checkedAt: new Date().toISOString(),
					worksheet: 20,
					branded: 7,
					awaiting: 2,
					ocme: 11,
					arrivals: 1
				}
			}
		});
	});
	await page.goto('/');
	await page.getByRole('button', { name: 'Automation', exact: true }).click();
	const switches = page.getByRole('switch');
	await expect(switches).toHaveCount(2);
	await switches.last().click();
	await expect(switches.last()).not.toBeChecked();
	await switches.first().click();
	await expect(switches.last()).toBeDisabled();
	await expect(page.getByText('Preview only', { exact: true })).toBeVisible();
	await page.reload();
	await expect(switches.first()).not.toBeChecked();
	await expect(switches.last()).not.toBeChecked();
	expect(settings).toEqual({ enabled: false, brandAimv: false });
});

test('operator can inspect tab labels without starting work, return home, and recover history', async ({
	page
}) => {
	await page.goto('/?station=inbox');
	const initial = page.getByRole('tab', { name: 'Submissions' });
	const downloads = page.getByRole('tab', { name: /Downloads/ });
	await initial.focus();
	await page.keyboard.press('ArrowRight');
	await expect(downloads).toBeFocused();
	await expect(initial).toHaveAttribute('aria-selected', 'true');
	await page.keyboard.press('Enter');
	await expect(downloads).toHaveAttribute('aria-selected', 'true');
	await page.goBack();
	await expect(initial).toHaveAttribute('aria-selected', 'true');
	// The tab state is restored before the submissions panel installs its keyboard handler.
	await expect(page.getByRole('searchbox')).toBeVisible();
	await page.keyboard.press('/');
	await expect(page.getByRole('searchbox')).toBeFocused();
	await page.keyboard.type('demo');
	await page.getByRole('button', { name: 'Clear filters' }).click();
	await expect(page.getByRole('searchbox')).toHaveValue('');
	// Shortcuts leave text and select controls alone.
	await page.keyboard.press('Alt+0');
	await expect(initial).toHaveAttribute('aria-selected', 'true');
	await initial.focus();
	await page.keyboard.press('Alt+0');
	await expect(page.getByRole('link', { name: 'Studio home' })).toHaveAttribute(
		'aria-current',
		'page'
	);
});

test('Home lists compiler projects even when the older draft collection is empty', async ({
	page
}) => {
	const comps = ['Sunset', 'Night edition'].map((title, i) => ({
		id: 'project-' + i,
		name: title,
		title,
		clipIds: [],
		items: []
	}));
	await page.route('**/api/local/show-compiler/state', (route) =>
		route.fulfill({ json: { revision: 1, schema: 'aimvs-dj-sets-state/v2', comps } })
	);
	await page.route('**/api/local/compilations', (route) => route.fulfill({ json: { drafts: [] } }));
	await page.route('**/api/local/show-compiler/catalog', (route) =>
		route.fulfill({ json: { items: [] } })
	);
	await page.goto('/');
	await expect(page.getByRole('heading', { name: '2 saved shows' })).toBeVisible();
	await expect(page.getByText('No compilation draft yet')).toHaveCount(0);
	await page.getByRole('button', { name: /Night edition/ }).click();
	await expect(page).toHaveURL(/compId=project-1/);
	await expect(page.locator('.comp-title-input')).toHaveValue('Night edition');
});
test('the tour keeps navigation and its final action visible in a 720p window', async ({
	page,
	isMobile
}) => {
	test.skip(isMobile, 'Desktop size');
	await page.setViewportSize({ width: 1280, height: 720 });
	await page.goto('/');
	await page.getByRole('button', { name: /Watch tour/ }).click();
	const dialog = page.getByRole('dialog', { name: 'Studio tour' });
	await expect(dialog.getByRole('button', { name: 'Open inbox' })).toBeInViewport({ ratio: 1 });
	await expect(dialog.getByRole('button', { name: 'Close tour' })).toBeInViewport({ ratio: 1 });
});

test('review shortcuts match the current check and keep OCME separate', async ({ page }) => {
	await page.route('**/api/local/intake/automation', (r) =>
		r.fulfill({
			json: {
				linked: true,
				settings: { enabled: true, brandAimv: true },
				last: {
					checkedAt: new Date().toISOString(),
					arrivals: 0,
					awaiting: 0,
					branded: 22,
					ocme: 193,
					worksheet: 241
				}
			}
		})
	);
	await page.goto('/');
	const summary = page.getByRole('region', { name: 'Director review' });
	await expect(summary.getByRole('link', { name: /Open review/ })).toHaveAttribute(
		'href',
		/view=branded$/
	);
	await expect(summary.getByRole('link', { name: /193 OCME previews/ })).toHaveAttribute(
		'href',
		/view=OCME$/
	);
	await expect(summary.getByRole('link', { name: /22 AIMV branded/ })).toHaveAttribute(
		'href',
		/view=branded$/
	);
});
