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

test.beforeEach(async ({ page }) => {
	await page.route('**/api/state', (route) => route.request().method() === 'PUT'
		? route.fulfill({ status: 503, json: { ok: false, error: 'fixture_writes_disabled' } })
		: route.continue());
	await page.route('**/api/plan', (route) => {
		if (route.request().method() !== 'POST') return route.continue();
		const draft = route.request().postDataJSON();
		delete draft.expectedRevision;
		delete draft.expectedCompilation;
		return route.continue({ postData: JSON.stringify(draft) });
	});
});

test('autosaves only the edited show and retains all other station cues', async ({ page }) => {
	await openEditor(page);
	const saved = await (await page.request.get(STATE_URL)).json();
	const premiere = saved.comps[0];
	const card = firstComp(page);
	const ident = card.locator('.track[data-cue-kind="premiere"]').first();
	const identCount = await card.locator('.track[data-cue-kind="premiere"]').count();
	const originalCount = await card.locator('.track[draggable="true"]').count();
	const openingCount = await card.locator('.track[data-cue-kind="opening"]').count();
	const signoffCount = await card.locator('.track[data-cue-kind="signoff"]').count();
	let captured = null;
	await page.route('**/api/state', async (route) => {
		if (route.request().method() !== 'PUT') return route.continue();
		captured = route.request().postDataJSON();
		await route.fulfill({ json: { ok: true, revision: saved.revision + 1,
			saved: [{ ...captured.updates[0].after }] } });
	});
	await ident.getByRole('button', { name: /^Remove World Premiere ident:/ }).click();
	await expect(card.locator('.track[data-cue-kind="premiere"]')).toHaveCount(identCount - 1);
	await expect(page.locator('#status')).toContainText('Saved order');
	expect(captured).toMatchObject({ revision: saved.revision, updates: [{
		before: premiere, after: { id: premiere.id, explicitStationCues: true }
	}] });
	const update = (captured as unknown as { updates: Array<{ after: { items: { role?: string }[] } }> }).updates[0].after;
	expect(update.items).toHaveLength(originalCount - 1);
	expect(update.items.filter(({ role }) => role === 'premiere')).toHaveLength(identCount - 1);
	expect(update.items.filter(({ role }) => role === 'intro')).toHaveLength(openingCount);
	expect(update.items.filter(({ role }) => role === 'end')).toHaveLength(signoffCount);
	expect(await (await page.request.get(STATE_URL)).json()).toEqual(saved);
});

test('persists edits made while the prior autosave is in flight', async ({ page }) => {
	await openEditor(page);
	const initial = await (await page.request.get(STATE_URL)).json();
	const original = initial.comps[0];
	const title = firstComp(page).locator('.title-input');
	const requests: Array<{ revision: number; updates: Array<{ before: { title: string }; after: { id: string; title: string } }> }> = [];
	let releaseFirst!: () => void;
	const holdFirst = new Promise<void>((resolve) => { releaseFirst = resolve; });
	await page.route('**/api/state', async (route) => {
		if (route.request().method() !== 'PUT') return route.continue();
		const payload = route.request().postDataJSON();
		requests.push(payload);
		const revision = initial.revision + requests.length;
		if (requests.length === 1) await holdFirst;
		await route.fulfill({ json: { ok: true, revision, saved: [payload.updates[0].after] } });
	});
	try {
		await title.fill('First autosave edit');
		await expect.poll(() => requests.length).toBe(1);
		await title.fill('Second autosave edit');
		releaseFirst();
		await expect.poll(() => requests.length).toBe(2);
		await expect(page.locator('#status')).toContainText('Saved order');
		await expect(title).toHaveValue('Second autosave edit');
		expect(requests[0].updates[0].before).toEqual(original);
		expect(requests[1].updates[0].before).toEqual(requests[0].updates[0].after);
		expect(requests[1].updates[0].after.title).toBe('Second autosave edit');
		expect(requests[1].revision).toBe(initial.revision + 1);
	} finally {
		releaseFirst();
	}
});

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
		const row = firstComp(page).locator(`.track[data-cue-frame="${cue.startFrame}"]`);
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

test.describe('DJ Sets shared editor and player preview', () => {
	test('edits the canonical running order below the large player and auditions unsaved bookends', async ({ page }) => {
		test.skip(!(await editorIsUp()), 'DJ Sets fixture server is unavailable');
		const original = await (await page.request.get(STATE_URL)).json();
		const comp = original.comps.find(({ id }: { id: string }) => id === 'comp-04');
		const nextComp = original.comps.find(({ id }: { id: string }) => id === 'comp-06');
		await page.goto(new URL('/player.html?mode=catalog&comp=' + comp.id, EDITOR_URL).toString());
		await page.getByRole('button', { name: 'Edit order', exact: true }).click();
		await expect(page).toHaveURL(/\/player\.html\?/);
		const editor = page.frameLocator('#orderEditor');
		const active = editor.locator('.comp.active');
		await expect(active).toHaveAttribute('data-comp-id', comp.id);
		await expect(page.locator('#list')).toBeHidden();
		const preview = page.locator('.stage');
		const playlist = page.locator('#runningOrder');
		expect((await preview.boundingBox())!.y).toBeLessThan((await playlist.boundingBox())!.y);

		let changedOpening = '';
		for (const [role, label] of [['opening', 'Opening'], ['show sign-off', 'Show sign-off']]) {
			await active.getByRole('button', { name: new RegExp('^Replace ' + role + ':') }).click();
			const picker = editor.getByRole('dialog', { name: new RegExp('^Replace ' + role + ':') });
			await expect(picker.getByRole('searchbox', { name: 'Search media for this cue' })).toBeFocused();
			const search = picker.getByRole('searchbox', { name: 'Search media for this cue' });
			const name = await picker.locator('.replacement-name').first().evaluate((node) => node.firstChild!.textContent!);
			if (role === 'opening') changedOpening = name;
			await search.fill('no-station-video-matches-this-query');
			await expect(picker).toContainText('No matching media');
			await search.fill(name);
			await picker.getByRole('button').filter({ hasText: name }).first().click();
			const row = active.locator('.track[data-index]').filter({ hasText: name }).filter({
				has: editor.getByRole('button', { name: 'Replace ' + role + ': ' + name, exact: true })
			});
			await row.locator('.title .name').click();
			await expect(page.locator('#nowTitle')).toHaveText(label);
			await expect(page.locator('#metaBody')).toContainText(name);
		}

		await page.locator('#compSelect').selectOption(nextComp.id);
		await expect(active).toHaveAttribute('data-comp-id', nextComp.id);
		await editor.locator('#jumpComp').selectOption(comp.id);
		await expect(page.locator('#compSelect')).toHaveValue(comp.id);
		await page.getByRole('tab', { name: 'Last render', exact: true }).click();
		await expect(playlist).toBeHidden();
		await page.getByRole('tab', { name: 'Current order', exact: true }).click();
		await expect(active.getByRole('button', { name: 'Replace opening: ' + changedOpening })).toBeVisible();
		expect(await (await page.request.get(STATE_URL)).json()).toEqual(original);
	});

	test('removes opening and sign-off independently, recalculates runtime and adds them back', async ({ page }) => {
		test.skip(!(await editorIsUp()), 'DJ Sets fixture server is unavailable');
		const saved = await (await page.request.get(STATE_URL)).json();
		const plans = await (await page.request.get(new URL('/api/plan', EDITOR_URL).toString())).json();
		const { compId, plan } = plans.comps.find((entry: { compId: string }) => entry.compId === 'comp-04');
		await page.goto(new URL(`/player.html?mode=comp&comp=${compId}&source=playlist`, EDITOR_URL).toString());
		const editor = page.frameLocator('#orderEditor');
		const active = editor.locator('.comp.active');
		let frames = plan.totalFrames;
		for (const [role, label] of [['intro', 'Opening'], ['end', 'Show sign-off']]) {
			const oldCue = plan.segments.find((segment: { role?: string }) => segment.role === role);
			const response = page.waitForResponse((res) => res.url().endsWith('/api/plan') && res.request().method() === 'POST');
			await active.getByRole('button', { name: new RegExp('^Remove ' + label + ':') }).click();
			const { plan: current, refusal } = await (await response).json();
			expect(refusal).toBeNull();
			frames -= oldCue.frameCount + plan.pauseFrames;
			expect(current.totalFrames).toBe(frames);
			expect(current.segments.map((segment: { role?: string }) => segment.role)).not.toContain(role);
			expect(current.segments[0]).toMatchObject({ startFrame: 0 });
			expect(current.segments.at(-1).kind).not.toBe('pause');
			await expect(active.getByRole('button', { name: 'Add cue', exact: true })).toBeVisible();
		}
		for (const [kind, label] of [['opening', 'opening'], ['signoff', 'show sign-off']]) {
			await active.getByRole('button', { name: 'Add cue', exact: true }).click();
			const picker = editor.getByRole('dialog', { name: 'Add cue', exact: true });
			await picker.getByRole('combobox', { name: 'Cue kind' }).selectOption(kind);
			const name = await picker.locator('.replacement-name').first().evaluate((node) => node.firstChild!.textContent!);
			await picker.getByRole('searchbox').fill(name);
			await picker.getByRole('button').filter({ hasText: name }).first().click();
			await expect(active.getByRole('button', { name: 'Replace ' + label + ': ' + name, exact: true })).toBeVisible();
		}
		expect(await (await page.request.get(STATE_URL)).json()).toEqual(saved);
	});

	test('searches and replaces videos, interlude bumpers and premiere idents in the running order', async ({ page }) => {
		test.skip(!(await editorIsUp()), 'DJ Sets fixture server is unavailable');
		const state = await (await page.request.get(STATE_URL)).json();
		const comp = state.comps[0];
		await page.goto(new URL(`/player.html?mode=comp&comp=${comp.id}&source=playlist`, EDITOR_URL).toString());
		const editor = page.frameLocator('#orderEditor');
		const active = editor.locator('.comp.active');
		for (const kind of ['premiere ident', 'bumper', 'video']) {
			const label = new RegExp(`^Replace ${kind}:`);
			const triggers = active.getByRole('button', { name: label });
			// Use a regular music video to keep the premiere cue available in this draft.
			await (kind === 'video' ? triggers.last() : triggers.first()).click();
			const picker = editor.getByRole('dialog', { name: label });
			const search = picker.getByRole('searchbox');
			await expect(search).toBeFocused();
			const name = await picker.locator('.replacement-name').first().evaluate((node) => node.firstChild!.textContent!);
			await search.fill('no-catalog-video-matches-this-query');
			await expect(picker).toContainText('No matching media');
			await search.fill(name);
			await picker.getByRole('button').filter({ hasText: name }).first().click();
			const cue = active.locator('.track').filter({
				has: editor.locator('.title .name', { hasText: name })
			}).first();
			await expect(cue).toHaveAttribute('data-cue-frame', /^\d+$/);
			await cue.locator('.title .name').click();
			await expect(cue).toHaveAttribute('aria-current', 'true');
			await expect(page.locator('#nowTitle')).not.toBeEmpty();
		}
		expect(await (await page.request.get(STATE_URL)).json()).toEqual(state);
	});

	test('adds a cue and changes its kind from the same searchable picker', async ({ page }) => {
		test.skip(!(await editorIsUp()), 'DJ Sets fixture server is unavailable');
		const original = await (await page.request.get(STATE_URL)).json();
		await openEditor(page);
		const comp = firstComp(page);
		await comp.getByRole('button', { name: 'Add cue', exact: true }).click();
		let picker = page.getByRole('dialog', { name: 'Add cue', exact: true });
		await picker.getByRole('combobox', { name: 'Cue kind' }).selectOption('bumper');
		let name = await picker.locator('.replacement-name').first().evaluate((node) => node.firstChild!.textContent!);
		await picker.getByRole('searchbox').fill(name);
		await picker.getByRole('button').filter({ hasText: name }).first().click();
		const row = comp.locator('.track[draggable="true"]').last();
		await row.getByRole('button', { name: 'Replace bumper: ' + name, exact: true }).click();
		picker = page.getByRole('dialog', { name: 'Replace bumper: ' + name, exact: true });
		await picker.getByRole('combobox', { name: 'Cue kind' }).selectOption('clip');
		name = await picker.locator('.replacement-name').first().evaluate((node) => node.firstChild!.textContent!);
		await picker.getByRole('searchbox').fill(name);
		await picker.getByRole('button').filter({ hasText: name }).first().click();
		await expect(row.getByRole('button', { name: 'Replace video: ' + name, exact: true })).toBeVisible();
		await row.getByRole('button', { name: 'Remove ' + name, exact: true }).click();
		await expect(row.getByRole('button', { name: 'Replace video: ' + name, exact: true })).toHaveCount(0);
		expect(await (await page.request.get(STATE_URL)).json()).toEqual(original);
	});

	test('starts a clicked playlist title at source zero and follows the same frame in the editor', async ({ page }) => {
		test.skip(!(await editorIsUp()), 'DJ Sets fixture server is unavailable');
		const plans = await (await page.request.get(new URL('/api/plan', EDITOR_URL).toString())).json();
		const { compId, plan } = plans.comps[0];
		const cue = plan.segments.find((segment: { kind: string }) => segment.kind === 'clip');
		await page.goto(new URL(`/player.html?mode=comp&comp=${compId}&source=playlist`, EDITOR_URL).toString());
		const editor = page.frameLocator('#orderEditor');
		const row = editor.locator(`.comp.active .track[data-cue-frame="${cue.startFrame}"]`);
		const title = await row.locator('.title .name').innerText();
		await page.locator('#video').evaluate((element: HTMLVideoElement) => {
			element.addEventListener('playing', () => {
				element.dataset.firstPlayedAt = String(element.currentTime);
			}, { once: true });
		});
		await row.getByRole('button', { name: title, exact: true }).click();
		await expect(page.locator('#nowTitle')).toHaveText(title);
		await expect(row).toHaveAttribute('aria-current', 'true');
		await expect(row.locator('.dur')).toHaveText(await page.locator('#metaBody').locator('.kv').filter({ hasText: 'Duration' }).locator('.v').first().innerText());
		await expect.poll(async () => Number(await page.locator('#video').getAttribute('data-first-played-at') ?? 'NaN'))
			.toBeLessThan(1 / plan.fps);
		await expect(page.locator('#video')).toHaveAttribute('src', `/media?path=${encodeURIComponent(cue.id)}`);
	});

	test('keeps a rendered cue paused until metadata and the exact seek are ready', async ({ page }) => {
		test.skip(!(await editorIsUp()), 'DJ Sets fixture server is unavailable');
		const plans = await (await page.request.get(new URL('/api/plan', EDITOR_URL).toString())).json();
		const { compId, renderedPlan } = plans.comps.find((entry: { renderedPlan?: unknown; rendered: boolean }) => entry.rendered && entry.renderedPlan) ?? {};
		test.skip(!renderedPlan, 'No local render with a verified timeline');
		const segments = renderedPlan.segments.filter((segment: { kind: string }) => segment.kind !== 'pause');
		const index = segments.findIndex((segment: { kind: string }) => segment.kind === 'clip');
		let allowMedia!: () => void;
		let beginMedia!: () => void;
		const gate = new Promise<void>((resolve) => { allowMedia = resolve; });
		const requested = new Promise<void>((resolve) => { beginMedia = resolve; });
		await page.route(`**/media?comp=${compId}*`, async (route) => {
			beginMedia();
			await gate;
			await route.continue();
		});
		try {
			await page.goto(new URL(`/player.html?mode=comp&comp=${compId}&source=rendered`, EDITOR_URL).toString(), { waitUntil: 'domcontentloaded' });
			await requested;
			const video = page.locator('#video');
			await video.evaluate((element: HTMLVideoElement) => {
				element.addEventListener('playing', () => {
					element.dataset.firstPlayedAt = String(element.currentTime);
				}, { once: true });
			});
			await page.locator('#list .cue-play').nth(index).click();
			expect(await video.evaluate((element: HTMLVideoElement) => [element.readyState, element.paused])).toEqual([0, true]);
			allowMedia();
			const expected = segments[index].startFrame / renderedPlan.fps;
			await expect.poll(async () => Math.abs(Number(await video.getAttribute('data-first-played-at') ?? 'NaN') - expected))
				.toBeLessThan(1 / renderedPlan.fps);
		} finally {
			allowMedia();
		}
	});

	test('blocks stale source playback while a new draft compiles or is refused', async ({ page }) => {
		test.skip(!(await editorIsUp()), 'DJ Sets fixture server is unavailable');
		const state = await (await page.request.get(STATE_URL)).json();
		const comp = state.comps.find(({ id }: { id: string }) => id === 'comp-04');
		let release!: () => void;
		const gate = new Promise<void>((resolve) => { release = resolve; });
		let previewRequests = 0;
		await page.route('**/api/plan', async (route) => {
			if (route.request().method() !== 'POST' || ++previewRequests > 1) return route.continue();
			await gate;
			await route.fulfill({ status: 409, json: { error: 'state_revision_mismatch' } });
		});
		try {
			await page.goto(new URL(`/player.html?mode=comp&comp=${comp.id}&source=playlist`, EDITOR_URL).toString());
			const editor = page.frameLocator('#orderEditor');
			const active = editor.locator('.comp.active');
			await active.locator('.track[draggable="true"]').first().getByRole('button', { name: /^Move .* down$/ }).click();
			await expect(page.locator('#nowSub')).toHaveText('Calculating timeline…');
			await expect(page.locator('#play')).toBeDisabled();
			await expect(page.locator('#video')).not.toHaveAttribute('src', /.+/);
			const opening = active.getByRole('button', { name: /^Replace opening:/ });
			const signoff = active.getByRole('button', { name: /^Replace show sign-off:/ });
			await expect(opening).toBeEnabled();
			await expect(signoff).toBeEnabled();
			await opening.click();
			await expect(editor.getByRole('searchbox', { name: 'Search media for this cue' })).toBeFocused();
			await editor.getByRole('searchbox', { name: 'Search media for this cue' }).press('Escape');
			release();
			await expect(page.locator('#nowSub')).toContainText('The saved order changed.');
			await expect(page.locator('#play')).toBeDisabled();
			await signoff.click();
			await expect(editor.getByRole('searchbox', { name: 'Search media for this cue' })).toBeFocused();
			await editor.getByRole('searchbox', { name: 'Search media for this cue' }).press('Escape');
			await active.locator('.track[draggable="true"]').first().getByRole('button', { name: /^Move .* down$/ }).click();
			await expect(page.locator('#nowTitle')).toHaveText('Opening');
			await expect(page.locator('#play')).toBeEnabled();
			expect(await (await page.request.get(STATE_URL)).json()).toEqual(state);
		} finally {
			release();
		}
	});

	test('keeps older edit links on the player and opens the selected show for editing', async ({ page }) => {
		test.skip(!(await editorIsUp()), 'DJ Sets fixture server is unavailable');
		const state = await (await page.request.get(STATE_URL)).json();
		const comp = state.comps.at(-1);
		await page.goto(new URL(`/player.html?mode=comp&comp=${comp.id}&source=playlist&edit=1`, EDITOR_URL).toString());
		await expect(page).toHaveURL(/\/player\.html\?/);
		await expect(page.frameLocator('#orderEditor').locator('.comp.active')).toHaveAttribute('data-comp-id', comp.id);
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

  test('auditions a cloud download once and returns to the compilation without saving a cue', async ({ page }) => {
    test.skip(!(await editorIsUp()), 'DJ Sets editor is unavailable');
    const state = await (await page.request.get(STATE_URL)).json();
    const comp = state.comps.find((entry: { items: unknown[] }) => entry.items.length);
    const catalog = await (await page.request.get(new URL('/api/catalog', EDITOR_URL).toString())).json();
    const source = catalog.items.find((entry: { videoCodec: string; durationSeconds: number }) =>
      entry.videoCodec === 'h264' && entry.durationSeconds > 10);
    test.skip(!comp || !source, 'No playable fixture');
    const key = 'a'.repeat(64);
    const name = 'Cloud audition fixture';
    const item = { ...source, cloudKey: key, name, title: name };
    let starts = 0;
    await page.route('**/api/showrunner-library?*', (route) => route.fulfill({ json: {
      ok: true, source: 'published', total: 1, nextOffset: null,
      items: [{ key, name, kind: 'clip', cachedLocally: false }]
    } }));
    await page.route('**/api/showrunner-library/download?*', (route) => {
      if (route.request().method() === 'POST') {
        starts += 1;
        return route.fulfill({ json: { ok: true, job: { phase: 'downloading', received: 2, bytes: 4 } } });
      }
      return route.fulfill({ json: { ok: true, job: { phase: 'complete', item } } });
    });
    await page.goto(new URL(`/player.html?mode=comp&comp=${comp.id}&source=playlist`, EDITOR_URL).toString());
    const editor = page.frameLocator('#orderEditor');
    await expect(editor.locator('#catalog .cat-item').first()).toBeVisible();
    await editor.getByRole('combobox', { name: 'Media library' }).selectOption({ label: 'Published Showrunner' });
    await editor.getByRole('button', { name: 'Download and preview ' + name }).click();
    await expect(editor.locator('#catalog')).toContainText('Downloading 50%');
    const preview = editor.getByRole('button', { name: 'Preview ' + name, exact: true });
    await expect(preview).toBeVisible();
    await expect(preview).toBeFocused();
    await expect(page.locator('#nowSub')).toContainText('Catalog preview');
    await expect(page.locator('#detailsToggle')).toHaveAttribute('aria-expanded', 'false');
    await expect.poll(() => page.locator('video').evaluate((video) => video.currentTime)).toBeGreaterThan(0);
    await preview.click();
    expect(starts).toBe(1);
    await editor.getByRole('button', { name: 'Keep in working crate: ' + name }).click();
    await expect(editor.locator('#catalogCrate')).toContainText(name);
    await editor.locator('.title-input').focus();
    await expect(page.getByRole('button', { name: 'Back to compilation' })).toBeHidden();
    await expect(editor.locator('#comps .track[data-index]')).toHaveCount(comp.items.length);
  });

  test('keeps metadata focus contained and restores the invoking row', async ({ page }) => {
    await openEditor(page);
    const row = page.locator('#catalog .cat-item').first();
    const details = row.getByRole('button', { name: /^Metadata for / });
    await details.focus();
    await details.press('Enter');
    await expect(page.locator('#drawer')).toHaveAttribute('aria-hidden', 'false');
    await expect(page.locator('#drawerClose')).toBeFocused();
    await expect(page.locator('main')).toHaveAttribute('inert', '');
    await page.keyboard.press('Shift+Tab');
    await expect(page.locator('#drawer')).toContainText('Rights');
    expect(await page.locator('#drawer').evaluate((node) => node.contains(document.activeElement))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(page.locator('#drawer')).toHaveAttribute('inert', '');
    await expect(details).toBeFocused();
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
    await expect(page.frameLocator('#orderEditor').locator('.comp.active')).toBeVisible();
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
    await page.keyboard.press('ArrowRight');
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
    await expect(page.locator('#modal')).toContainText('AIMVS broadcast master');
    await expect(page.locator('#modal input[data-comp]:checked')).toHaveCount(1);
    await expect(page.locator('#modal input[data-comp="comp-01"]')).toBeChecked();
    await expect(page.locator('#modal input[data-comp="comp-02"]')).toBeDisabled();
    await expect(page.locator('#modal')).toContainText('Replace the composite station cue.');
    await page.locator('#renderSubmit').click();
    await expect(page.locator('#status')).toContainText('already current');
    await expect(page.locator('#modal')).toHaveAttribute('aria-hidden', 'true');
    expect(requestBody?.target).toBe('broadcast');
  });

  test('runs a selected preview from the queue and removes only terminal entries', async ({ page }) => {
    await openEditor(page);
    const plans = await (await page.request.get(new URL('/api/plan', EDITOR_URL).toString())).json();
    const info = plans.comps[0];
    const selected = info.compId;
    const failedLog = 'render-jobs/2026-11-27T22-00-00-000Z-00000000-0000-4000-8000-000000000001.log';
    const runningLog = 'render-jobs/2026-11-27T22-00-00-000Z-00000000-0000-4000-8000-000000000002.log';
    let removed = '';
    await page.route('**/api/render-queue*', async (route) => {
      if (route.request().method() === 'DELETE') {
        removed = new URL(route.request().url()).searchParams.get('log') || '';
        await route.fulfill({ json: { ok: true, log: removed } });
        return;
      }
      const job = { at: '2026-11-27T22:00:00.000Z', comps: [selected], purpose: 'review' };
      await route.fulfill({ json: { ok: true, jobs: [
        ...(removed ? [] : [{ ...job, log: failedLog, status: 'failed', detail: 'Could not read the input stream.' }]),
        { ...job, log: runningLog, comps: ['comp-99'], status: 'running' }
      ] } });
    });
    await page.locator('#renderQueue').click();
    const dialog = page.getByRole('dialog');
    const failed = dialog.locator('.queue-job').filter({ hasText: 'Could not read the input stream.' });
    const running = dialog.locator('.queue-job').filter({ hasText: 'comp-99' });
    await expect(running).toContainText('Rendering');
    await expect(running.getByRole('button', { name: /^Remove/ })).toHaveCount(0);
    await failed.getByRole('button', { name: /^Remove/ }).click();
    await expect(failed).toHaveCount(0);
    await expect(dialog).toContainText('Render files and logs are retained.');
    expect(removed).toBe(failedLog);

    await page.route('**/api/plan', async (route) => {
      const response = await route.fetch();
      const latest = await response.json();
      latest.programming = { ok: false, issues: [{ compIds: [selected], message: 'Review the branding cue.' }] };
      await route.fulfill({ response, json: latest });
    });
    let requestBody: Record<string, unknown> | undefined;
    await page.route('**/api/render', async (route) => {
      requestBody = route.request().postDataJSON();
      await route.fulfill({ json: { ok: true, started: false, current: true } });
    });
    await dialog.getByRole('button', { name: 'New preview render' }).click();
    await expect(dialog).toContainText('Review the branding cue.');
    await expect(dialog.locator('input[data-comp]:checked')).toHaveCount(1);
    await page.locator('#renderSubmit').click();
    await expect(page.locator('#status')).toContainText('already current');
    expect(requestBody).toMatchObject({
      revision: plans.revision, comps: [selected], purpose: 'review', audio: true, video: false,
      expectedDigests: { [selected]: info.plan.digest }
    });
  });

  test('opens a revision-pinned publish handoff from the pop-out review render', async ({ page }) => {
    test.skip(!(await editorIsUp()), 'DJ Sets fixture server is unavailable');
    const plans = await (await page.request.get(new URL('/api/plan', EDITOR_URL).toString())).json();
    const { compId, plan } = plans.comps.find((entry: { plan?: unknown }) => entry.plan);
    await page.route('**/api/plan', async (route) => {
      const response = await route.fetch();
      const latest = await response.json();
      const selected = latest.comps.find((entry: { compId: string }) => entry.compId === compId);
      selected.reviewRender = { plan, matchesCurrent: true, master: { bound: true, integratedLufs: -23.04 } };
      await route.fulfill({ response, json: latest });
    });
    let query: URLSearchParams | undefined;
    await page.route('**/api/showrunner-playlist?**', async (route) => {
      query = new URL(route.request().url()).searchParams;
      await route.fulfill({ json: {
        ok: true, revision: plans.revision, entries: [{ title: 'Registered video', creatorName: 'Artist' }],
        omitted: [], wheel: { path: '/media/current-master.mp4', integratedLufs: -23.04, truePeakDbtp: -3.05 }
      } });
    });
    await page.goto(new URL('/player.html?' + new URLSearchParams({ mode: 'comp', comp: compId, source: 'review' }), EDITOR_URL).toString());
    await page.locator('#publishHandoff').click();
    const dialog = page.frameLocator('#orderEditor').getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'Publish handoff' })).toBeVisible();
    await expect(dialog.getByRole('textbox', { name: 'Verified broadcast master' })).toHaveValue('/media/current-master.mp4');
    await expect(dialog.getByRole('link', { name: 'Open Showrunner' })).toHaveAttribute('href', 'https://musicvideoshow.ai/showrunner/playlists/builder');
    expect([query?.get('compId'), query?.get('revision'), query?.get('digest'), query?.get('handoff')])
      .toEqual([compId, String(plans.revision), plan.digest, '1']);
  });

  test('opens the selected compilation in the player workspace', async ({ page }) => {
    test.skip(!(await editorIsUp()), 'DJ Sets fixture server is unavailable');
    const stateResponse = await page.request.get(STATE_URL);
    const state = await stateResponse.json();
    const comp = state.comps.at(-1);
    await page.goto(new URL('/player.html?' + new URLSearchParams({ mode: 'comp', comp: comp.id, source: 'playlist' }), EDITOR_URL).toString());
    await page.getByRole('button', { name: 'Edit order', exact: true }).click();
    await expect(page.frameLocator('#orderEditor').locator('.comp.active')).toHaveAttribute('data-comp-id', comp.id);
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
    await expect(page.locator('.delivery-result')).toContainText('Delivery package refused (409): The saved order changed.');
    expect(requests).toBe(2);
    await firstComp(page).locator('.title-input').fill('Unsaved title');
    await page.getByRole('button', { name: /^Prepare delivery for/ }).last().click();
    await expect(page.locator('.delivery-result').last()).toContainText('Save order before preparing delivery');
    expect(requests).toBe(2);
    expect(saves).toBe(0);
  });

});
