// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
/**
 * DJ Sets editor — served by scripts/dj-sets-editor-server.mjs on :8089.
 *
 * These checks ride the operator's live editor surface, not the SvelteKit app,
 * so they skip cleanly when the editor server is not running:
 *   node scripts/dj-sets-editor-server.mjs
 */
import { expect, test, type Page } from '@playwright/test';

const EDITOR_URL = process.env.DJ_SETS_EDITOR_URL ?? 'http://127.0.0.1:8089/editor.html';
const STATE_URL = new URL('/api/state', EDITOR_URL).toString();

async function editorIsUp(): Promise<boolean> {
	try {
		const response = await fetch(STATE_URL, { signal: AbortSignal.timeout(1_500) });
		return response.ok;
	} catch {
		return false;
	}
}

async function openEditor(page: Page): Promise<void> {
	test.skip(!(await editorIsUp()), `DJ Sets editor server is not running at ${EDITOR_URL}`);
	await page.goto(EDITOR_URL);
	await expect(page.locator('#comps .comp').first()).toBeVisible();
	await expect(page.locator('#catalog .cat-item').first()).toBeVisible();
}

function firstComp(page: Page) {
	return page.locator('#comps .comp').first();
}

test.describe('DJ Sets editor (live :8089 server)', () => {
	test('moves row 1 onto row 2 with the available pointer controls', async ({ page, isMobile }) => {
		await openEditor(page);
		const rows = firstComp(page).locator('.track[draggable="true"]');
		expect(await rows.count()).toBeGreaterThanOrEqual(2);

		const names = rows.locator('.name');
		const before = [await names.nth(0).innerText(), await names.nth(1).innerText()];
		expect(before[0]).not.toBe(before[1]);

		if (isMobile) await rows.nth(0).getByRole('button', { name: /^Move .* down$/ }).click();
		else await rows.nth(0).dragTo(rows.nth(1));

		await expect(names.nth(0)).toHaveText(before[1]);
		await expect(names.nth(1)).toHaveText(before[0]);
	});

	test('adds a catalog item to the active compilation', async ({ page }) => {
		await openEditor(page);
		const rows = firstComp(page).locator('.track[draggable="true"]');
		const initial = await rows.count();

		await page.selectOption('#kind', 'clip');
		const addable = page.locator('#catalog .cat-item button:not([disabled])');
		expect(await addable.count()).toBeGreaterThan(0);
		await addable.first().click();

		await expect(rows).toHaveCount(initial + 1);
		await expect(
			page.locator('#catalog .cat-item button', { hasText: 'Added' }).first()
		).toBeVisible();
	});

	test('derives runtime from whole cues and pauses while editing the draft', async ({ page }) => {
		await openEditor(page);
		const compId = await firstComp(page).getAttribute('data-comp-id');
		const beforeState = await (await page.request.get(STATE_URL)).json();
		const plans = await (await page.request.get(new URL('/api/plan', EDITOR_URL).toString())).json();
		const before = plans.comps.find((entry: { compId: string }) => entry.compId === compId).plan;
		const removeIndex = before.editableItems.findIndex((item: { kind: string }) => item.kind === 'bumper');
		expect(removeIndex).toBeGreaterThanOrEqual(0);
		const removable = before.editableItems[removeIndex];
		const cue = before.segments.find((entry: { id: string }) => entry.id === removable.id);
		const row = firstComp(page).locator('.track[draggable="true"]').nth(removeIndex);
		const response = page.waitForResponse((result) =>
			result.url().endsWith('/api/plan') && result.request().method() === 'POST');
		await row.getByRole('button', { name: /^Remove / }).click();
		const preview = await (await response).json();
		expect(preview.refusal).toBeNull();
		expect(preview.plan.totalFrames).toBe(before.totalFrames - cue.frameCount - before.pauseFrames);
		expect(preview.plan.segments.some((entry: { kind: string }) => entry.kind === 'generated')).toBe(false);
		await expect(firstComp(page).locator('input.target')).toHaveCount(0);
		await expect(firstComp(page).locator('.meta')).toContainText('Runtime');
		const afterState = await (await page.request.get(STATE_URL)).json();
		expect(afterState).toEqual(beforeState);
	});
});

test.describe('DJ Sets navigation and local library scale', () => {
  test('bounds catalog rows while retaining searchable media across every page', async ({ page }) => {
    test.skip(!(await editorIsUp()), 'DJ Sets fixture server is unavailable');
    await page.route('**/api/catalog', async (route) => {
      const response = await route.fetch();
      const catalog = await response.json();
      const source = catalog.items[0];
      catalog.items = Array.from({ length: 2_500 }, (_, index) => ({
        ...source, id: 'fixture-' + index, name: 'Library fixture ' + index
      }));
      await route.fulfill({ response, json: catalog });
    });
    await page.goto(EDITOR_URL);
    await expect(page.locator('#catalog .cat-item')).toHaveCount(100);
    await expect(page.locator('#catalogPager')).toContainText('1–100 of 2500');
    await page.locator('#catalogPager').getByRole('button', { name: 'Next', exact: true }).click();
    await expect(page.locator('#catalogPager')).toContainText('101–200 of 2500');
    await expect(page.locator('#catalog .name').first()).toHaveText('Library fixture 100');
    await page.locator('#search').fill('Library fixture 2499');
    await expect(page.locator('#catalog .cat-item')).toHaveCount(1);
    await expect(page.locator('#catalog .name')).toHaveText('Library fixture 2499');
  });

  test('keeps metadata focus contained and restores the invoking row', async ({ page }) => {
    await openEditor(page);
    const row = page.locator('#catalog .cat-item').first();
    await row.focus();
    await row.press('Enter');
    await expect(page.locator('#drawer')).toHaveAttribute('aria-hidden', 'false');
    await expect(page.locator('#drawerClose')).toBeFocused();
    await expect(page.locator('main')).toHaveAttribute('inert', '');
    await page.keyboard.press('Shift+Tab');
    await expect(page.locator('#drawer')).toContainText('Rights');
    expect(await page.locator('#drawer').evaluate((node) => node.contains(document.activeElement))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(page.locator('#drawer')).toHaveAttribute('inert', '');
    await expect(row).toBeFocused();
  });

  test('supports keyboard reorder and warns before unsaved navigation', async ({ page }) => {
    await openEditor(page);
    const rows = firstComp(page).locator('.track[draggable="true"]');
    const names = rows.locator('.name');
    const before = [await names.nth(0).innerText(), await names.nth(1).innerText()];
    await rows.nth(0).getByRole('button', { name: /^Move .* down$/ }).click();
    await expect(names.nth(0)).toHaveText(before[1]);
    await expect(names.nth(1)).toHaveText(before[0]);
    const prevented = await page.evaluate(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    });
    expect(prevented).toBe(true);
  });

  test('fits the player viewport and shows errors on narrow screens', async ({ page }) => {
    test.skip(!(await editorIsUp()), 'DJ Sets fixture server is unavailable');
    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto(new URL('/player.html?mode=comp&comp=comp-01&source=playlist', EDITOR_URL).toString());
    await expect(page.locator('#list .row').first()).toBeVisible();
    await page.evaluate(() => {
      const status = document.getElementById('status')!;
      status.textContent = 'Save conflict · edits retained';
      status.className = 'bad';
    });
    await expect(page.locator('#status')).toBeVisible();
    const bounds = await page.evaluate(() => ({
      bottom: document.querySelector('main')!.getBoundingClientRect().bottom,
      width: document.body.scrollWidth
    }));
    expect(bounds.bottom).toBeLessThanOrEqual(901);
    expect(bounds.width).toBeLessThanOrEqual(390);
    await expect(page.locator('#sourcePlaylist')).toHaveAttribute('aria-selected', 'true');
    await page.locator('#sourcePlaylist').focus();
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('#sourceRendered')).toHaveAttribute('aria-selected', 'true');
  });

  test('clears playback when catalog filters produce no results', async ({ page }) => {
    test.skip(!(await editorIsUp()), 'DJ Sets fixture server is unavailable');
    await page.goto(new URL('/player.html?mode=catalog&q=', EDITOR_URL).toString());
    await expect(page.locator('#list .row').first()).toBeVisible();
    await page.locator('#q').fill('no-media-matches-this-fixture-query-4938');
    await expect(page.locator('#list .row')).toHaveCount(0);
    await expect(page.locator('#video')).not.toHaveAttribute('src');
    await expect(page.locator('#play')).toBeDisabled();
    await expect(page.locator('#nowTitle')).toHaveText('No media');
  });

  test('requires explicit review on metadata conflicts and keeps local input', async ({ page }) => {
    await openEditor(page);
    let puts = 0;
    await page.route('**/api/corrections', async (route) => {
      if (route.request().method() !== 'PUT') return route.continue();
      puts += 1;
      const payload = route.request().postDataJSON();
      const id = Object.keys(payload.entries)[0];
      await route.fulfill({ status: 409, json: { ok: false, error: 'corrections_revision_mismatch',
        revision: payload.revision + 1, entries: { [id]: { creatorName: 'Saved by colleague' } } } });
    });
    await page.locator('#catalog .cat-item').first().click();
    await page.getByRole('textbox', { name: 'Creator name', exact: true }).fill('Local creator correction');
    await page.getByRole('button', { name: 'Save correction', exact: true }).click();
    await expect(page.locator('#correctionConflict')).toContainText('Saved by colleague');
    await expect(page.getByRole('textbox', { name: 'Creator name', exact: true })).toHaveValue('Local creator correction');
    await expect.poll(() => puts).toBe(1);
    await expect(page.locator('#status')).toContainText('your edits are retained');
  });

  test('selects only the active eligible show and reports a current render without starting a watcher', async ({ page }) => {
    await page.route('**/api/plan', async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch();
      const plan = await response.json();
      plan.programming = { ok: false, issues: [
        { compIds: ['comp-02'], message: 'Replace the composite station cue.' }
      ] };
      await route.fulfill({ response, json: plan });
    });
    await openEditor(page);
    let requestBody: Record<string, unknown> | undefined;
    await page.route('**/api/render', async (route) => {
      requestBody = route.request().postDataJSON();
      await route.fulfill({ json: { ok: true, started: false, current: true, comps: requestBody?.comps } });
    });
    await page.locator('#render').click();
    await expect(page.locator('#renderTarget')).toHaveValue('broadcast');
    await expect(page.locator('#modal input[data-comp]:checked')).toHaveCount(1);
    await expect(page.locator('#modal input[data-comp="comp-01"]')).toBeChecked();
    await expect(page.locator('#modal input[data-comp="comp-02"]')).toBeDisabled();
    await expect(page.locator('#modal')).toContainText('Replace the composite station cue.');
    await page.locator('#renderSubmit').click();
    await expect(page.locator('#status')).toContainText('already current');
    await expect(page.locator('#modal')).toHaveAttribute('aria-hidden', 'true');
    expect(requestBody?.target).toBe('broadcast');
  });

  test('returns from the player to the selected compilation', async ({ page }) => {
    test.skip(!(await editorIsUp()), 'DJ Sets fixture server is unavailable');
    const stateResponse = await page.request.get(STATE_URL);
    const state = await stateResponse.json();
    const comp = state.comps.at(-1);
    await page.goto(new URL('/player.html?' + new URLSearchParams({ mode: 'comp', comp: comp.id, source: 'playlist' }), EDITOR_URL).toString());
    await expect(page.locator('#editorLink')).toHaveAttribute('href', '/?comp=' + comp.id);
    await page.locator('#editorLink').click();
    await expect(page.locator('.comp.active')).toHaveAttribute('data-comp-id', comp.id);
  });

  test('prepares a delivery package with download links and surfaces stale-revision refusal', async ({ page }) => {
    test.skip(!(await editorIsUp()), 'DJ Sets fixture server is unavailable');
    await page.route('**/api/plan', async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch();
      const plan = await response.json();
      for (const comp of plan.comps) { comp.matchesRender = true; comp.broadcastMaster = {}; }
      await route.fulfill({ response, json: plan });
    });
    let requests = 0;
    let saves = 0;
    let deliveryRequest: Record<string, unknown> | undefined;
    await page.route('**/api/state', async (route) => {
      if (route.request().method() !== 'PUT') return route.continue();
      saves += 1;
      await route.fulfill({ status: 500, json: { ok: false, error: 'unexpected_state_save' } });
    });
    await page.route('**/api/delivery-package', async (route) => {
      deliveryRequest = route.request().postDataJSON();
      requests += 1;
      if (requests > 1) return route.fulfill({ status: 409, json: { ok: false, error: 'state_revision_mismatch' } });
      await route.fulfill({ json: { ok: true, masterPath: '/fixtures/broadcast.mp4',
        playlistUrl: '/fixtures/showrunner-import.csv', cuesUrl: '/fixtures/cues.json' } });
    });
    await openEditor(page);
    await page.getByRole('button', { name: /^Prepare delivery for/ }).first().click();
    await expect(page.getByRole('textbox', { name: 'Broadcast master path' })).toHaveValue('/fixtures/broadcast.mp4');
    await expect(page.getByRole('link', { name: 'Download playlist CSV' })).toHaveAttribute('href', '/fixtures/showrunner-import.csv');
    await expect(page.getByRole('link', { name: 'Download cue sheet JSON' })).toHaveAttribute('href', '/fixtures/cues.json');
    expect(deliveryRequest?.expectedDigest).toMatch(/^[a-f0-9]{64}$/u);
    await page.getByRole('button', { name: /^Prepare delivery for/ }).first().click();
    await expect(page.locator('.delivery-result')).toContainText('Delivery package refused (409): state_revision_mismatch');
    expect(requests).toBe(2);
    await firstComp(page).locator('.title-input').fill('Unsaved title');
    await page.getByRole('button', { name: /^Prepare delivery for/ }).last().click();
    await expect(page.locator('.delivery-result').last()).toContainText('Save order before preparing delivery');
    expect(requests).toBe(2);
    expect(saves).toBe(0);
  });

});
