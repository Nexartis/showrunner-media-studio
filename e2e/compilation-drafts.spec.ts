// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

// Isolated wire fixture: never imports, saves, or changes the operator's weekly database.
async function openHeldFixture(page: Page, twoSources = false): Promise<void> {
	const sha = 'a'.repeat(64);
	const title = 'QA isolated weekly draft';
	const projectId = 'qa-held-draft';
	const clip = {
		id: 'qa-clip',
		contentDid: 'qa:content',
		title: 'QA source',
		artist: 'QA creator',
		creatorDid: 'qa:creator',
		handle: '',
		handleColor: '#ffffff',
		color: '#09090b',
		durationSeconds: 120,
		sourceDurationSeconds: 120,
		filePath: '/e2e/source.mp4',
		sourceSha256: sha,
		originalFilePath: '/e2e/source.mp4',
		originalSha256: sha,
		sourceKind: 'existing-approved',
		overlayPolicy: 'preserve-source',
		reviewStatus: 'hold',
		holdReasons: ['Creator identity requires review'],
		metadataEvidence: {}
	};
	await page.route('**/api/local/compilations**', async (route) => {
		expect(route.request().method()).toBe('GET');
		const body = new URL(route.request().url()).searchParams.has('projectId')
			? {
					ok: true,
					record: { projectId, revision: 2, sha256: sha },
					draft: {
						schemaVersion: 1,
						state: 'draft',
						title,
						clips: twoSources
							? [
									clip,
									{
										...clip,
										id: 'qa-clip-2',
										contentDid: 'qa:second-content',
										title: 'QA second source',
										filePath: '/e2e/second.mp4'
									}
								]
							: [clip],
						audioTracks: [],
						encoder: 'software-h264',
						loudnessNormalize: false,
						brandingPolicy: 'preserve-source',
						note: 'Isolated UI fixture'
					}
				}
			: { ok: true, drafts: [{ projectId, title, revision: 2, sha256: sha, clipCount: 1 }] };
		await route.fulfill({ json: body });
	});
	await page.route('**/api/compilation/stream**', (route) =>
		route.fulfill({ status: 404, body: 'QA source unavailable' })
	);
	await page.goto(`/?station=compilation&projectId=${projectId}`);
	const nleTab = page.getByRole('tab', { name: 'Multi-Track NLE', exact: true });
	if (await nleTab.isVisible().catch(() => false)) {
		if ((await nleTab.getAttribute('aria-selected')) !== 'true') {
			await nleTab.click();
		}
	}
	await expect(page.getByLabel('Draft title', { exact: true })).toHaveValue(title, {
		timeout: 15_000
	});
}

test('preview, inspector and Director stay inside their rows above the timeline', async ({
	page
}) => {
	await page.goto('/?station=compilation&demo=1');
	await expect(page.locator('.monitor-screen')).toBeVisible();
	const bounds = await page.evaluate(() => {
		const box = (selector: string) => {
			const rect = document.querySelector(selector)!.getBoundingClientRect();
			return {
				top: rect.top,
				bottom: rect.bottom,
				left: rect.left,
				right: rect.right,
				height: rect.height
			};
		};
		return {
			body: box('.studio-body'),
			monitor: box('.monitor-section'),
			screen: box('.monitor-screen'),
			inspector: box('.inspector-section'),
			director: box('.copilot-drawer'),
			chat: box('.copilot-body'),
			command: box('.input-form'),
			timeline: box('.timeline-section')
		};
	});
	for (const panel of [bounds.monitor, bounds.inspector, bounds.director]) {
		expect(panel.top).toBeGreaterThanOrEqual(bounds.body.top - 1);
		expect(panel.bottom).toBeLessThanOrEqual(bounds.body.bottom + 1);
		expect(panel.right).toBeLessThanOrEqual(bounds.body.right + 1);
		expect(panel.bottom).toBeLessThanOrEqual(bounds.timeline.top + 1);
	}
	expect(bounds.screen.top).toBeGreaterThanOrEqual(bounds.monitor.top);
	expect(bounds.screen.bottom).toBeLessThanOrEqual(bounds.monitor.bottom);
	expect(bounds.chat.height).toBeGreaterThan(100);
	expect(bounds.command.right).toBeLessThanOrEqual(bounds.director.right);
});

test('timeline ruler and clip boundaries share the programme clock', async ({ page }) => {
	await page.goto('/?station=compilation&demo=1');
	const ruler = page.getByRole('slider', { name: 'Timeline scrubber' });
	await expect(page.locator('.video-block')).toHaveCount(5);
	const geometry = await page.locator('.timeline-section').evaluate((section) => {
		const ruler = section.querySelector('.timeline-ruler-header')!.getBoundingClientRect();
		const videos = Array.from(section.querySelectorAll('.video-block'));
		const titles = Array.from(section.querySelectorAll('.title-block'));
		const transitions = Array.from(section.querySelectorAll('.transition-indicator'));
		return {
			ruler: { left: ruler.left, width: ruler.width },
			clips: videos.map((video, index) => {
				const rect = video.getBoundingClientRect();
				return {
					left: rect.left,
					right: rect.right,
					titleLeft: titles[index].getBoundingClientRect().left,
					duration: Number(video.querySelector('.block-dur')!.textContent!.replace('s', '')),
					overlap: Number(
						transitions[index]?.getAttribute('title')?.match(/\(([\d.]+)s\)/)?.[1] ?? 0
					)
				};
			})
		};
	});
	const total = geometry.clips.reduce((sum, clip) => sum + clip.duration - clip.overlap, 0);
	let cursor = 0;
	for (const clip of geometry.clips) {
		const expectedLeft = geometry.ruler.left + (cursor / total) * geometry.ruler.width;
		expect(Math.abs(clip.left - expectedLeft)).toBeLessThan(1);
		expect(Math.abs(clip.titleLeft - expectedLeft)).toBeLessThan(1);
		cursor += clip.duration - clip.overlap;
	}
	expect(
		Math.abs(geometry.clips.at(-1)!.right - geometry.ruler.left - geometry.ruler.width)
	).toBeLessThan(1);
	await ruler.click({ position: { x: 1, y: 10 } });
	expect(Number(await ruler.getAttribute('aria-valuenow'))).toBeLessThan(1);
});

test('saved weekly draft opens full-length sources and export intent remains non-mutating', async ({
	page,
	request
}) => {
	const listing = await (await request.get('/api/local/compilations')).json();
	const draft = listing.drafts?.find((item: { title: string }) =>
		item.title.startsWith('Weekend Show')
	);
	test.skip(!draft, 'No operator weekly intake has been imported in this test environment');
	const persisted = await (
		await request.get(`/api/local/compilations?projectId=${draft.projectId}`)
	).json();
	let renderRequests = 0;
	page.on('request', (request) => {
		if (request.method() === 'POST' && request.url().includes('/api/compilation/render'))
			renderRequests++;
	});
	await page.goto(`/?station=compilation&projectId=${draft.projectId}`);
	await expect(page.getByLabel('Draft title', { exact: true })).toHaveValue(draft.title);
	await expect(
		page
			.getByLabel('Saved compilation drafts')
			.getByRole('button', { name: 'Save draft', exact: true })
	).toBeDisabled();
	await expect(
		page.getByRole('status').filter({ hasText: `Revision ${draft.revision} · Saved` })
	).toBeVisible();
	await expect(page.getByLabel('Song Title (Line 1)')).toHaveValue(persisted.draft.clips[0].title);
	await expect(page.getByRole('spinbutton', { name: /Duration Seconds/ })).toHaveValue(
		String(persisted.draft.clips[0].durationSeconds)
	);
	await expect(page.locator('.station-bug')).toHaveCount(0);
	await expect(page.locator('.lower-third-overlay')).toHaveCount(0);
	expect((await page.locator('.copilot-body').boundingBox())!.height).toBeGreaterThan(100);
	await page.getByRole('button', { name: 'Show capabilities', exact: true }).click();
	await expect(page.getByText(/Read-only response: no editing, rendering/)).toBeVisible();
	await page.getByRole('button', { name: 'Final review', exact: true }).click();
	await expect(
		page.getByRole('dialog', { name: 'Final review and export approval' })
	).toBeVisible();
	expect(renderRequests).toBe(0);
	await page.getByRole('button', { name: 'Close final review' }).click();
	await page.reload();
	await expect(page.getByLabel('Draft title', { exact: true })).toHaveValue(draft.title);
	await expect(
		page
			.getByLabel('Saved compilation drafts')
			.getByRole('button', { name: 'Save draft', exact: true })
	).toBeDisabled();
});

test('held fixture has honest status and a quiet default Director view', async ({ page }) => {
	await openHeldFixture(page);
	await expect(page.getByRole('status').filter({ hasText: '1 clip with holds' })).toBeVisible();
	await expect(page.locator('.smart-mix-bar, .vu-bar, .hw-badge, .tool-call-block')).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Outcome', exact: true })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	await expect(page.getByLabel('Director request')).toBeVisible();
	await expect(page.locator('.mini-transport-bar')).toHaveCount(0);
	await page.getByRole('button', { name: 'Evidence', exact: true }).click();
	await expect(page.getByRole('button', { name: 'Evidence', exact: true })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	await expect(page.getByText(/Saved-spec digest, not a signed approval receipt/)).toBeVisible();
	await page.getByRole('button', { name: 'Outcome', exact: true }).click();
	await page.getByRole('button', { name: 'Final review', exact: true }).click();
	await expect(
		page.getByRole('dialog', { name: 'Final review and export approval' })
	).toBeVisible();
	await expect(page.getByRole('status').filter({ hasText: 'BLOCKED' })).toBeVisible();
	await page.getByRole('button', { name: 'Close final review' }).click();
});

test('scrubber moves exactly once and plan dialog contains and restores focus', async ({
	page
}) => {
	await openHeldFixture(page);
	const scrubber = page.getByRole('slider', { name: 'Timeline scrubber' });
	await scrubber.focus();
	await page.keyboard.press('ArrowRight');
	await expect(scrubber).toHaveAttribute('aria-valuenow', '1');
	await page.keyboard.press('Shift+ArrowRight');
	await expect(scrubber).toHaveAttribute('aria-valuenow', '6');
	await page.keyboard.press('End');
	await expect(scrubber).toHaveAttribute('aria-valuenow', '120');
	await page.keyboard.press('Home');
	await expect(scrubber).toHaveAttribute('aria-valuenow', '0');
	await page.getByText('Saved draft evidence (L3)', { exact: true }).click();
	const plan = page.getByRole('button', { name: 'Plan JSON', exact: true });
	await plan.click();
	const dialog = page.getByRole('dialog', { name: 'Export Plan Preview' });
	await expect(dialog).toBeVisible();
	await page.keyboard.press('ArrowRight');
	await expect(scrubber).toHaveAttribute('aria-valuenow', '0');
	for (let i = 0; i < 5; i++) {
		await page.keyboard.press('Tab');
		expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
	}
	await page.keyboard.press('Escape');
	await expect(dialog).toHaveCount(0);
	await expect(plan).toBeFocused();
});

test('source failure is visible and leaves the transport paused', async ({ page }) => {
	await openHeldFixture(page);
	await expect(page.getByRole('alert').filter({ hasText: 'Source unavailable' })).toBeVisible();
	await page.getByRole('button', { name: 'Play', exact: true }).click();
	await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
	await expect(page.getByRole('slider', { name: 'Timeline scrubber' })).toHaveAttribute(
		'aria-valuenow',
		'0'
	);
	await expect(page.getByRole('button', { name: 'Reload preview', exact: true })).toBeVisible();
});

test('declining shell navigation preserves unsaved draft edits', async ({ page }) => {
	await openHeldFixture(page);
	await page.getByLabel('Draft title', { exact: true }).fill('QA unsaved edit');
	page.on('dialog', (dialog) => dialog.dismiss());
	await page.getByRole('button', { name: 'Inbox & Sync', exact: true }).click();
	await expect(page.getByLabel('Draft title', { exact: true })).toHaveValue('QA unsaved edit');
	await expect(
		page.getByRole('status').filter({ hasText: 'Your unsaved edits are preserved' })
	).toBeVisible();
	await page.getByRole('combobox', { name: 'Saved compilation draft', exact: true }).focus();
	await page.keyboard.press('Tab');
	await page.getByRole('button', { name: 'Show Compiler', exact: true }).focus();
	await page.keyboard.press('Alt+1');
	await expect(page.getByLabel('Draft title', { exact: true })).toHaveValue('QA unsaved edit');
	await page.getByRole('link', { name: 'Media Studio', exact: true }).click();
	await expect(page.getByLabel('Draft title', { exact: true })).toHaveValue('QA unsaved edit');
});

test('Director audio configuration reflects and toggles real normalization state', async ({
	page
}) => {
	await openHeldFixture(page);
	await page.getByRole('button', { name: 'Details', exact: true }).click();
	const normalize = page.getByRole('button', { name: 'Normalize target', exact: true });
	await expect(normalize).toHaveAttribute('aria-pressed', 'false');
	await normalize.click();
	await expect(normalize).toHaveAttribute('aria-pressed', 'true');
	await normalize.click();
	await expect(normalize).toHaveAttribute('aria-pressed', 'false');
	await page.getByRole('button', { name: 'Branding', exact: true }).click();
	await expect(page.getByText(/Source branding is preserved/)).toBeVisible();
	await expect(page.getByLabel('Color Variant')).toHaveCount(0);
});

test('default Director passes accessibility checks including text contrast', async ({ page }) => {
	await openHeldFixture(page);
	const audit = await new AxeBuilder({ page })
		.include('.copilot-drawer')
		.withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
		.analyze();
	expect(audit.violations).toEqual([]);
});

test('Director refuses demo-only source branding edits in a saved weekly draft', async ({
	page
}) => {
	await openHeldFixture(page);
	const source = await page.locator('.monitor-screen video').getAttribute('src');
	for (const message of ['Move logo left', 'Toggle vignette', 'Toggle premiere badge']) {
		const response = page.waitForResponse(
			(res) => res.url().endsWith('/api/agent/chat') && res.request().method() === 'POST'
		);
		await page.getByLabel('Director request').fill(message);
		await page.getByRole('button', { name: 'Send', exact: true }).click();
		await response;
		await expect(page.getByLabel('Director request')).toBeEnabled();
		await expect(
			page
				.getByRole('status')
				.filter({ hasText: 'Logo, vignette and premiere-label edits are not applied' })
		).toBeVisible();
		await expect(page.getByRole('status').filter({ hasText: 'Revision 2 · Saved' })).toBeVisible();
		await expect(
			page.getByText(/1 clip with holds · Saved\. Final export requires your approval\./)
		).toBeVisible();
		await expect(page.locator('.monitor-screen video')).toHaveAttribute('src', source!);
		await expect(page.locator('.station-bug, .lower-third-overlay, .premiere-badge')).toHaveCount(
			0
		);
		await expect(
			page.getByText(/Branding updated:|Bottom vignette:|Toggled Premiere badge/)
		).toHaveCount(0);
		await expect(
			page
				.getByLabel('Saved compilation drafts')
				.getByRole('button', { name: 'Save draft', exact: true })
		).toBeDisabled();
	}
	await page.getByRole('slider', { name: 'Timeline scrubber' }).press('v');
	await expect(page.getByText(/Bottom vignette:/)).toHaveCount(0);
});

test('pending playback cannot change a different source or restart after unmount', async ({
	page
}) => {
	// Suppress the fixture's deliberate media error only for this async race
	// test. Play is a controlled promise; no actual media is played or saved.
	await page.addInitScript(() => {
		const state = window as typeof window & {
			qaPlay?: { resolve: () => void; reject: () => void };
			qaTicks?: number;
		};
		const add = HTMLMediaElement.prototype.addEventListener;
		HTMLMediaElement.prototype.addEventListener = function (type, listener, options) {
			if (type !== 'error') add.call(this, type, listener, options);
		};
		HTMLMediaElement.prototype.play = function () {
			return new Promise<void>((resolve, reject) => {
				state.qaPlay = { resolve, reject: () => reject(new Error('QA delayed play rejection')) };
			});
		};
		const frame = window.requestAnimationFrame.bind(window);
		state.qaTicks = 0;
		window.requestAnimationFrame = (callback) => {
			if (callback.name === 'tick') state.qaTicks!++;
			return frame(callback);
		};
	});
	await openHeldFixture(page, true);
	const scrubber = page.getByRole('slider', { name: 'Timeline scrubber' });
	const play = page.getByRole('button', { name: 'Play', exact: true });
	await play.click();
	await scrubber.press('End');
	for (let i = 0; i < 5; i++) await scrubber.press('Shift+ArrowLeft');
	await expect(scrubber).toHaveAttribute('aria-valuenow', '215');
	await page.evaluate(() =>
		(window as typeof window & { qaPlay: { resolve: () => void } }).qaPlay.resolve()
	);
	await expect(play).toBeVisible();
	await expect(scrubber).toHaveAttribute('aria-valuenow', '215');
	await play.click();
	await scrubber.press('Home');
	await page.evaluate(() =>
		(window as typeof window & { qaPlay: { reject: () => void } }).qaPlay.reject()
	);
	await expect(play).toBeVisible();
	await expect(page.getByText(/Playback could not start/)).toHaveCount(0);
	await play.click();
	await page.getByRole('button', { name: 'Inbox & Sync', exact: true }).click();
	await expect(scrubber).toHaveCount(0);
	await page.evaluate(() =>
		(window as typeof window & { qaPlay: { resolve: () => void } }).qaPlay.resolve()
	);
	expect(await page.evaluate(() => (window as typeof window & { qaTicks: number }).qaTicks)).toBe(
		0
	);
});

test('Director rejects malformed replies and blocks duplicate picker requests while busy', async ({
	page
}) => {
	await openHeldFixture(page);
	let requests = 0;
	let release!: () => void;
	const waiting = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route('**/api/agent/chat', async (route) => {
		requests++;
		await waiting;
		await route.fulfill({
			status: 503,
			json: { ok: true, reply: 'Saved', action: { type: 'save_compilation_draft' } }
		});
	});
	await page.getByRole('button', { name: 'Show capabilities', exact: true }).click();
	await expect(page.getByRole('button', { name: 'Save draft', exact: true }).last()).toBeDisabled();
	await expect(page.getByLabel('Director request')).toBeDisabled();
	release();
	await expect(page.getByText(/Request not applied \(director_http_503\)/)).toBeVisible();
	expect(requests).toBe(1);
	await expect(page.getByLabel('Director request')).toBeEnabled();
	await expect(page.getByRole('status').filter({ hasText: 'Revision 2 · Saved' })).toBeVisible();
});
