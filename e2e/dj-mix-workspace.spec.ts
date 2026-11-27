// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { expect, test } from '@playwright/test';
import { djMixDraftSchema } from '../src/lib/dj-mix/contracts';

test('reviews draft and rendered output fullscreen with Escape and focus restoration', async ({
	page
}) => {
	const projectId = 'qa-dj-fullscreen';
	const sha256 = 'f'.repeat(64);
	const draft = djMixDraftSchema.parse({
		schemaVersion: 1,
		state: 'draft',
		title: 'Fullscreen review fixture',
		artist: 'QA',
		audio: {
			normalize: false,
			sources: [
				{
					id: 'recording',
					filePath: '/e2e/fullscreen.wav',
					sha256,
					byteLength: 100,
					durationSeconds: 60,
					sampleRate: 48000,
					channels: 2,
					bitDepth: 24,
					codec: 'pcm_s24le',
					startOffsetSeconds: 0
				}
			]
		},
		tracks: [
			{ id: 'track', index: 1, startSeconds: 0, endSeconds: 60, title: 'Fixture', artist: 'QA' }
		],
		branding: {},
		output: { preset: 'vertical', width: 1080, height: 1920 }
	});
	const writes: string[] = [];
	await page.route('**/api/local/dj-mix**', async (route) => {
		const url = new URL(route.request().url());
		if (route.request().method() !== 'GET') {
			writes.push(url.pathname);
			await route.fulfill({
				json: {
					ok: true,
					artifact: {
						outputPath: '/e2e/fullscreen.mp4',
						artifactUri: 'file:///e2e/fullscreen.mp4',
						sha256,
						byteLength: 200,
						durationSeconds: 60
					}
				}
			});
			return;
		}
		await route.fulfill({
			json: url.pathname.endsWith('/assets')
				? { ok: true, assets: [] }
				: url.pathname.endsWith('/generation')
					? { ok: true, available: false, models: [], reason: 'isolated_fixture' }
					: url.searchParams.has('projectId')
						? { ok: true, draft, record: { projectId, revision: 1, sha256 } }
						: {
								ok: true,
								drafts: [
									{
										projectId,
										revision: 1,
										sha256,
										title: draft.title,
										artist: draft.artist,
										trackCount: 1,
										durationSeconds: 60
									}
								]
							}
		});
	});
	await page.route('**/api/compilation/stream**', (route) =>
		route.fulfill({ status: 404, body: 'isolated fixture' })
	);
	await page.goto('/?station=dj-mix');
	await page.getByLabel('DJ MIX', { exact: true }).selectOption(projectId);
	await page.getByRole('button', { name: 'Open', exact: true }).click();
	const expand = page.getByRole('button', { name: 'Fullscreen preview', exact: true });
	const nativeFullscreen = await page.evaluate(() => document.fullscreenEnabled);
	await expand.click();
	const viewer = page.getByRole('main', { name: 'DJ mix preview', exact: true });
	await expect(viewer).toHaveClass(/preview-expanded/);
	if (nativeFullscreen) {
		await expect
			.poll(() => viewer.evaluate((node) => document.fullscreenElement === node))
			.toBe(true);
	}
	const screen = viewer.locator('.monitor-screen');
	const dimensions = await screen.boundingBox();
	expect(dimensions!.height).toBeGreaterThan(300);
	expect(dimensions!.width / dimensions!.height).toBeCloseTo(9 / 16, 1);
	await page.getByRole('button', { name: 'Exit fullscreen', exact: true }).click();
	await expect(viewer).not.toHaveClass(/preview-expanded/);
	await expect(expand).toBeFocused();

	// The desktop WebView may not expose browser fullscreen. Its expanded
	// viewport must still trap focus and restore the same editor/playhead.
	await page.evaluate(() =>
		Object.defineProperty(document, 'fullscreenEnabled', {
			configurable: true,
			get: () => false
		})
	);
	await expand.click();
	await expect(viewer).toHaveClass(/preview-expanded/);
	await expect(viewer.locator('.fullscreen-notice')).toContainText('Studio window');
	await page.keyboard.press('Shift+Tab');
	await expect(viewer.getByRole('button', { name: 'Proof / Export', exact: true })).toBeFocused();
	await page.keyboard.press('Tab');
	await expect(page.getByRole('button', { name: 'Exit fullscreen', exact: true })).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(viewer).not.toHaveClass(/preview-expanded/);
	await expect(expand).toBeFocused();
	expect(writes).toEqual([]);

	await page.getByRole('button', { name: 'Proof / Export', exact: true }).click();
	await page.getByRole('button', { name: 'Save & make 2-minute proof', exact: true }).click();
	await page.getByRole('button', { name: 'Review rendered output', exact: true }).click();
	const output = page.getByRole('region', { name: 'Rendered output preview', exact: true });
	await expect(output).toHaveClass(/preview-expanded/);
	await expect(output.locator('video')).toHaveAttribute('src', /fullscreen\.mp4/);
	await page.keyboard.press('Escape');
	await expect(output).not.toHaveClass(/preview-expanded/);
	await expect(
		page.getByRole('button', { name: 'Review rendered output', exact: true })
	).toBeFocused();
	expect(writes).toHaveLength(1);
});

// Wire-only fixture: all DJ API requests are intercepted; production data is never changed.
test('opens a saved DJ recording and preserves unsaved edits when station navigation is declined', async ({
	page
}) => {
	const projectId = 'qa-dj-navigation';
	const sha256 = 'a'.repeat(64);
	const draft = djMixDraftSchema.parse({
		schemaVersion: 1,
		state: 'draft',
		title: 'Isolated DJ recording',
		artist: 'QA',
		audio: {
			normalize: false,
			sources: [
				{
					id: 'recording',
					filePath: '/e2e/recording.wav',
					sha256,
					byteLength: 100,
					durationSeconds: 60,
					sampleRate: 48000,
					channels: 2,
					bitDepth: 24,
					codec: 'pcm_s24le',
					startOffsetSeconds: 0
				}
			]
		},
		tracks: [
			{ id: 'track-1', index: 1, startSeconds: 0, endSeconds: 60, title: 'QA track', artist: 'QA' }
		],
		branding: {},
		output: {}
	});
	const mutations: string[] = [];
	await page.route('**/api/local/dj-mix**', async (route) => {
		const request = route.request();
		if (request.method() !== 'GET') {
			mutations.push(request.method() + ' ' + request.url());
			await route.fulfill({ status: 409, json: { ok: false, error: 'fixture_mutation_refused' } });
			return;
		}
		const url = new URL(request.url());
		const body = url.pathname.endsWith('/assets')
			? { ok: true, assets: [] }
			: url.pathname.endsWith('/generation')
				? { ok: true, available: false, models: [], reason: 'isolated_fixture' }
				: url.searchParams.has('projectId')
					? { ok: true, draft, record: { projectId, revision: 3, sha256 } }
					: {
							ok: true,
							drafts: [
								{
									projectId,
									title: draft.title,
									revision: 3,
									sha256,
									trackCount: 1,
									durationSeconds: 60
								}
							]
						};
		await route.fulfill({ json: body });
	});
	await page.route('**/api/compilation/stream**', (route) =>
		route.fulfill({ status: 404, body: 'Fixture has no playable media' })
	);
	await page.goto('/?station=dj-mix');
	const nav = page.getByRole('navigation', { name: 'Showrunner workstation stations' });
	await expect(nav.getByRole('button', { name: 'DJ Sets', exact: true })).toHaveAttribute(
		'aria-current',
		'page'
	);
	await page.getByLabel('DJ MIX', { exact: true }).selectOption(projectId);
	await page.getByRole('button', { name: 'Open', exact: true }).click();
	await expect(page.getByText('r3 · Saved', { exact: true })).toBeVisible();
	await page
		.getByRole('group', { name: 'Inspector panels' })
		.getByRole('button', { name: 'Project', exact: true })
		.click();
	const title = page.getByLabel('Title', { exact: true });
	await expect(title).toHaveValue(draft.title);
	await title.fill('Retained local DJ edit');
	await title.blur();
	await expect(page.getByText('r3 · Unsaved changes', { exact: true })).toBeVisible();
	await Promise.all([
		page.waitForEvent('dialog').then(async (confirmation) => {
			expect(confirmation.message()).toContain('unsaved draft edits');
			await confirmation.dismiss();
		}),
		nav.getByRole('button', { name: 'Home', exact: true }).click()
	]);
	await expect(nav.getByRole('button', { name: 'DJ Sets', exact: true })).toHaveAttribute(
		'aria-current',
		'page'
	);
	await expect(title).toHaveValue('Retained local DJ edit');
	await expect(
		page.getByText('Stayed in the editor. Your unsaved edits are preserved.')
	).toBeVisible();
	expect(mutations).toEqual([]);
	const recovery = await page.evaluate(
		(id) => JSON.parse(localStorage.getItem('aimvs:dj-recovery:' + id)!),
		projectId
	);
	expect(recovery).toMatchObject({ baseRevision: 3, draft: { title: 'Retained local DJ edit' } });
});

test('fits and resizes an hour-long recording, keeps annotations candidate and preserves edits on external revision', async ({
	page
}, testInfo) => {
	const projectId = 'qa-long-dj-fit',
		sha256 = 'b'.repeat(64),
		duration = 3752.530431;
	const draft = djMixDraftSchema.parse({
		schemaVersion: 1,
		state: 'draft',
		title: 'Long recording viewport proof',
		artist: 'QA',
		audio: {
			normalize: false,
			sources: [
				{
					id: 'recording',
					filePath: '/e2e/long-recording.wav',
					sha256,
					byteLength: 661946484,
					durationSeconds: duration,
					sampleRate: 44100,
					channels: 2,
					bitDepth: 16,
					codec: 'pcm_s16le',
					startOffsetSeconds: 0
				}
			]
		},
		tracks: Array.from({ length: 25 }, (_, i) => ({
			id: `chapter-${i}`,
			index: i + 1,
			startSeconds: (i * duration) / 25,
			endSeconds: ((i + 1) * duration) / 25,
			title: `Chapter ${String(i + 1).padStart(2, '0')}`,
			artist: 'QA'
		})),
		production: {
			sourceSha256: sha256,
			annotations: Array.from({ length: 187 }, (_, i) => ({
				id: `vocal-${i}`,
				kind: 'note',
				clock: 'recording',
				startSeconds: (i * duration) / 187,
				text: `Vocal candidate ${i}`,
				review: 'candidate'
			}))
		},
		branding: {},
		output: {}
	});
	const mutations: string[] = [];
	let savedRevision = 2;
	const analysis = {
		id: sha256,
		sha256,
		engine: 'aimvs-pcm-bands/v1',
		sourceSha256: sha256,
		durationSeconds: duration,
		sampleRate: 8000,
		hopSeconds: 0.1,
		waveform: Array.from({ length: 37526 }, (_, i) => {
			const peak = 0.08 + 0.25 * Math.abs(Math.sin(i * 0.007));
			return [-peak, peak];
		}),
		frames: []
	};
	await page.route('**/api/local/dj-mix**', async (route) => {
		const req = route.request(),
			url = new URL(req.url());
		if (req.method() !== 'GET') {
			mutations.push(req.method());
			await route.fulfill({
				status: 409,
				json: { ok: false, message: 'Fixture refuses mutations' }
			});
			return;
		}
		const body =
			url.pathname.endsWith('/assets') || url.pathname.endsWith('/audio-assets')
				? { ok: true, assets: [] }
				: url.pathname.endsWith('/generation')
					? { ok: true, available: false, models: [], reason: 'isolated_fixture' }
					: url.searchParams.has('projectId')
						? { ok: true, draft, record: { projectId, revision: 2, sha256 } }
						: {
								ok: true,
								drafts: [
									{
										projectId,
										title: draft.title,
										artist: 'QA',
										revision: savedRevision,
										sha256,
										trackCount: 25,
										durationSeconds: duration
									}
								]
							};
		await route.fulfill({ json: body });
	});
	await page.route('**/api/local/audio-analysis?**', (route) =>
		route.fulfill({ json: { ok: true, analysis } })
	);

	const detailRequests: Array<{ startSeconds: number; endSeconds: number }> = [];
	await page.route('**/api/local/audio-analysis/detail', async (route) => {
		const body = route.request().postDataJSON();
		detailRequests.push(body);
		const startSample = Math.floor(body.startSeconds * 8000),
			endSample = Math.floor(body.endSeconds * 8000),
			count = Math.ceil((endSample - startSample) / 80);
		await route.fulfill({
			json: {
				ok: true,
				detail: {
					schema: 'aimvs-audio-detail/v1',
					engine: 'aimvs-pcm-detail/v1',
					id: sha256,
					sha256,
					sourceSha256: sha256,
					sampleRate: 8000,
					hopSeconds: 0.01,
					startSample,
					endSample,
					startSeconds: startSample / 8000,
					endSeconds: endSample / 8000,
					durationSeconds: (endSample - startSample) / 8000,
					waveform: Array.from({ length: count }, () => [-0.2, 0.2]),
					frames: Array.from({ length: count }, (_, i) => ({
						timeSeconds: (startSample + i * 80) / 8000,
						rms: 0.1,
						peak: 0.2,
						low: 0.1,
						mid: 0.1,
						high: 0.1,
						onset: 0
					}))
				}
			}
		});
	});
	const wav = Buffer.alloc(44 + 17640);
	wav.write('RIFF', 0);
	wav.writeUInt32LE(wav.length - 8, 4);
	wav.write('WAVEfmt ', 8);
	wav.writeUInt32LE(16, 16);
	wav.writeUInt16LE(1, 20);
	wav.writeUInt16LE(2, 22);
	wav.writeUInt32LE(44100, 24);
	wav.writeUInt32LE(176400, 28);
	wav.writeUInt16LE(4, 32);
	wav.writeUInt16LE(16, 34);
	wav.write('data', 36);
	wav.writeUInt32LE(17640, 40);
	await page.route('**/api/compilation/stream**', (route) =>
		route.fulfill({ contentType: 'audio/wav', body: wav })
	);
	await page.goto('/?station=dj-mix');
	await page.getByLabel('DJ MIX', { exact: true }).selectOption(projectId);
	await page.getByRole('button', { name: 'Open', exact: true }).click();
	const timeline = page.getByRole('region', { name: 'DJ mix timeline' }),
		viewport = timeline.locator('.timeline-scroll'),
		inner = timeline.locator('.timeline-inner');
	await expect(timeline.getByLabel('Measured recording waveform')).toBeVisible();
	await expect(timeline.getByLabel('Recording time ruler')).toContainText('1:02:32.5');
	await page.getByLabel('Timeline zoom', { exact: true }).fill('12');
	await expect
		.poll(
			async () =>
				(await inner.evaluate((el) => el.getBoundingClientRect().width)) /
				(await viewport.evaluate((el) => el.clientWidth))
		)
		.toBeGreaterThan(11);
	await viewport.evaluate((el) => {
		el.scrollLeft = el.scrollWidth;
	});
	await expect.poll(() => viewport.evaluate((el) => el.scrollLeft)).toBeGreaterThan(100);
	await page.getByRole('button', { name: 'Fit full mix', exact: true }).click();
	await expect.poll(() => viewport.evaluate((el) => el.scrollLeft)).toBe(0);
	await expect
		.poll(
			async () =>
				(await inner.evaluate((el) => el.getBoundingClientRect().width)) -
				(await viewport.evaluate((el) => el.clientWidth))
		)
		.toBeLessThan(2);
	await expect(timeline.locator('.track-markers button').last()).toBeVisible();
	const monitor = page.locator('.preview-stage .monitor-screen');
	await expect
		.poll(() => monitor.evaluate((el) => el.getBoundingClientRect().width))
		.toBeGreaterThanOrEqual(280);
	const monitorBounds = await monitor.boundingBox(),
		viewerBounds = await page.locator('.viewer-column').boundingBox();
	expect(monitorBounds!.y + monitorBounds!.height).toBeLessThanOrEqual(
		viewerBounds!.y + viewerBounds!.height + 1
	);

	// Mobile emulation must also preserve the complete monitor when resized to
	// the desktop breakpoint; neither viewport may hide content below its viewer.
	await page.setViewportSize({ width: 1280, height: 720 });
	await expect
		.poll(async () => {
			const screen = await monitor.boundingBox(),
				viewer = await page.locator('.viewer-column').boundingBox();
			return screen!.y + screen!.height - (viewer!.y + viewer!.height);
		})
		.toBeLessThanOrEqual(1);
	await expect
		.poll(() => monitor.evaluate((el) => el.getBoundingClientRect().width))
		.toBeGreaterThanOrEqual(280);

	// Layout is local, keyboard operable and survives reload without draft edits.
	const timelineSizer = page.getByRole('separator', { name: 'Resize layer timeline' });
	const initialHeight = Number(await timelineSizer.getAttribute('aria-valuenow'));
	await timelineSizer.focus();
	await page.keyboard.press('ArrowUp');
	await expect(timelineSizer).toHaveAttribute('aria-valuenow', String(initialHeight + 20));
	expect(
		await page.evaluate(
			() => JSON.parse(localStorage.getItem('aimvs:dj-layout:v1')!).timelineHeight
		)
	).toBe(initialHeight + 20);

	await page.reload();
	await page.getByLabel('DJ MIX', { exact: true }).selectOption(projectId);
	await page.getByRole('button', { name: 'Open', exact: true }).click();
	await expect(timelineSizer).toHaveAttribute('aria-valuenow', String(initialHeight + 20));
	const grip = await timelineSizer.boundingBox();
	await page.mouse.move(grip!.x + grip!.width / 2, grip!.y + grip!.height / 2);
	await page.mouse.down();
	await page.mouse.move(grip!.x + grip!.width / 2, grip!.y + grip!.height / 2 - 20);
	await page.mouse.up();
	await expect
		.poll(async () => Number(await timelineSizer.getAttribute('aria-valuenow')))
		.toBeGreaterThan(initialHeight + 20);
	await page.getByRole('button', { name: 'Reset panel sizes', exact: true }).click();
	await expect(page.getByText('r2 · Saved', { exact: true })).toBeVisible();
	await page.locator('.audio-tools > summary').click();
	const sharedWindow = page.getByLabel('Shared waveform viewport');
	await expect(sharedWindow).toContainText('0.000–3752.530');
	await expect(page.getByLabel('Linked measured recording overview')).toBeVisible();
	const graphBounds = await page.getByLabel('Linked measured recording overview').boundingBox();
	const layerBounds = await viewport.boundingBox();
	expect(Math.abs(graphBounds!.x - layerBounds!.x)).toBeLessThan(3);
	expect(Math.abs(graphBounds!.width - layerBounds!.width)).toBeLessThan(3);
	await page.getByLabel('Shared audio window length', { exact: true }).selectOption('60');
	await expect.poll(() => detailRequests.length).toBeGreaterThan(0);
	await expect(
		page.getByRole('slider', { name: 'Seek within detailed waveform', exact: true })
	).toBeVisible();
	await expect
		.poll(async () => await viewport.evaluate((e) => e.scrollWidth / e.clientWidth))
		.toBeGreaterThan(62);
	const playheadBefore = await page.getByLabel('Playhead seconds', { exact: true }).inputValue();
	await viewport.evaluate((el) => {
		el.scrollLeft = el.clientWidth * 3;
	});
	await expect
		.poll(async () => Number((await sharedWindow.innerText()).match(/Recording ([0-9.]+)/)?.[1]))
		.toBeGreaterThan(170);
	await expect(page.getByLabel('Playhead seconds', { exact: true })).toHaveValue(playheadBefore);
	await page.getByLabel('Follow playback in both views', { exact: true }).check();
	await expect(page.getByLabel('Follow playback', { exact: true })).toBeChecked();
	await viewport.dispatchEvent('wheel', { deltaX: 100 });
	await expect(page.getByLabel('Follow playback', { exact: true })).not.toBeChecked();
	const detailSizer = page.getByRole('separator', { name: 'Resize detailed audio panel' });
	await detailSizer.focus();
	await page.keyboard.press('Home');
	await expect(detailSizer).toHaveAttribute('aria-valuenow', '150');
	await page.getByRole('button', { name: 'Fit full mix', exact: true }).click();
	await expect(sharedWindow).toContainText('0.000–3752.530');
	await expect.poll(() => viewport.evaluate((e) => e.scrollLeft)).toBe(0);
	await page.screenshot({
		path: testInfo.outputPath('linked-waveform-panels.png'),
		fullPage: true
	});
	await page.locator('.audio-tools > summary').click();
	await expect(timeline.getByLabel('Measured recording waveform')).toBeVisible();
	await page.getByRole('button', { name: 'Reset panel sizes', exact: true }).click();
	await expect(page.getByText('r2 · Saved', { exact: true })).toBeVisible();
	await page.screenshot({ path: testInfo.outputPath('long-recording-fit.png'), fullPage: true });
	await page.setViewportSize({ width: 900, height: 850 });
	await expect
		.poll(
			async () =>
				(await inner.evaluate((el) => el.getBoundingClientRect().width)) -
				(await viewport.evaluate((el) => el.clientWidth))
		)
		.toBeLessThan(2);
	await page.screenshot({
		path: testInfo.outputPath('long-recording-fit-small.png'),
		fullPage: true
	});
	await page.getByRole('button', { name: 'Mark this moment', exact: true }).click();
	const notes = page.getByRole('region', { name: 'Production layers and review notes' });
	await page.getByRole('combobox', { name: 'Filter moments', exact: true }).selectOption('vocal');
	await expect(notes.locator('details.item')).toHaveCount(20);
	await expect(notes.locator('details.item[open]')).toHaveCount(0);
	await page.getByLabel('Search moments', { exact: true }).fill('candidate 186');
	await expect(notes.locator('details.item')).toHaveCount(1);
	await page.getByLabel('Search moments', { exact: true }).fill('');
	await page
		.getByRole('combobox', { name: 'Filter moments', exact: true })
		.selectOption('transition');
	await page.getByRole('combobox', { name: 'Moment type', exact: true }).selectOption('transition');
	await page.getByLabel('Review note', { exact: true }).fill('Review the late rough transition');
	await page.getByRole('button', { name: 'Add candidate at playhead', exact: true }).click();
	await expect(
		page.getByLabel('Candidate and confirmed review notes').getByRole('button', {
			name: 'candidate transition note: Review the late rough transition',
			exact: true
		})
	).toHaveAttribute('aria-label', 'candidate transition note: Review the late rough transition');
	await expect(page.getByText('r2 · Unsaved changes', { exact: true })).toBeVisible();

	await notes.getByRole('button', { name: 'Context', exact: true }).click();
	await page.getByLabel('Universe', { exact: true }).fill('A playful moonlit Solunaria dance city');
	await page.getByLabel('Universe', { exact: true }).blur();
	await page
		.getByLabel('Recurring motifs (one per line)', { exact: true })
		.fill('Moonlight\nFriendly visual mischief');
	await page.getByLabel('Recurring motifs (one per line)', { exact: true }).blur();
	await expect(
		notes.getByText('Candidate design direction is not generation approval.', { exact: true })
	).toBeVisible();
	await notes.getByText('Source-bound context · app and MCP', { exact: true }).click();
	await expect(notes.locator('.context-json')).toContainText(
		'A playful moonlit Solunaria dance city'
	);
	await expect(notes.locator('.context-json')).toContainText('"approvedForGeneration": false');
	await expect(notes.locator('.context-json')).toContainText(sha256);
	await page.screenshot({ path: testInfo.outputPath('production-context.png'), fullPage: true });
	savedRevision = 3;
	await page.getByRole('button', { name: 'Refresh', exact: true }).first().click();
	await expect(page.getByText('Saved revision 3 is available.', { exact: false })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
	const recovery = await page.evaluate(
		(id) => JSON.parse(localStorage.getItem('aimvs:dj-recovery:' + id)!),
		projectId
	);
	expect(recovery.baseRevision).toBe(2);
	expect(
		recovery.draft.production.annotations.find(
			(note: { text: string }) => note.text === 'Review the late rough transition'
		)
	).toMatchObject({
		text: 'Review the late rough transition',
		review: 'candidate'
	});
	expect(recovery.draft.audio.normalize).toBe(false);
	expect(mutations).toEqual([]);
});

test('previews production clocks, layer keyframes and Web Audio gain plus ducking without touching project storage', async ({
	page
}, testInfo) => {
	await page.addInitScript(() => {
		const target = window as typeof window & { __djGains: number[] };
		target.__djGains = [];
		const paused = new WeakMap<HTMLMediaElement, boolean>(),
			times = new WeakMap<HTMLMediaElement, number>();
		Object.defineProperties(HTMLMediaElement.prototype, {
			readyState: {
				get() {
					return 4;
				}
			},
			duration: {
				get() {
					return 100;
				}
			},
			paused: {
				get() {
					return paused.get(this) ?? true;
				}
			},
			ended: {
				get() {
					return false;
				}
			},
			currentTime: {
				get() {
					return times.get(this) ?? 0;
				},
				set(value: number) {
					times.set(this, value);
				}
			},
			play: {
				value: function (this: HTMLMediaElement) {
					paused.set(this, false);
					return Promise.resolve();
				}
			},
			pause: {
				value: function (this: HTMLMediaElement) {
					paused.set(this, true);
				}
			}
		});
		class FixtureAudioContext {
			destination = {};
			currentTime = 0;
			createMediaElementSource() {
				return { connect() {} };
			}
			createGain() {
				return {
					connect() {},
					disconnect() {},
					gain: {
						setValueAtTime(value: number) {
							target.__djGains.push(value);
						}
					}
				};
			}
			resume() {
				return Promise.resolve();
			}
			close() {
				return Promise.resolve();
			}
		}
		Object.defineProperty(window, 'AudioContext', { value: FixtureAudioContext });
	});
	const sha256 = 'c'.repeat(64),
		projectId = 'qa-production-preview';
	const draft = djMixDraftSchema.parse({
		schemaVersion: 1,
		state: 'draft',
		title: 'Production preview fixture',
		artist: 'QA',
		audio: {
			normalize: false,
			sources: [
				{
					id: 'recording',
					filePath: '/e2e/base.wav',
					sha256,
					byteLength: 100,
					durationSeconds: 60,
					sampleRate: 44100,
					channels: 2,
					bitDepth: 16,
					codec: 'pcm_s16le',
					startOffsetSeconds: 0
				}
			]
		},
		tracks: [
			{
				id: 'chapter',
				index: 1,
				startSeconds: 0,
				endSeconds: 60,
				title: 'Fixture chapter',
				artist: 'QA'
			}
		],
		branding: {},
		output: {},
		visual: {
			regions: [
				{ id: 'fixture-base', startSeconds: 0, endSeconds: 60, kind: 'color', card: 'none' }
			]
		},
		musicalTiming: {
			sourceSha256: sha256,
			segments: [],
			markers: [
				{
					id: 'fixture-drop',
					kind: 'section',
					timeSeconds: 8,
					label: 'Drop · fixture return',
					review: 'candidate'
				}
			]
		},
		production: {
			sourceSha256: sha256,
			program: { prerollSeconds: 10, postrollSeconds: 5 },
			videoLayers: [
				{
					id: 'picture-layer',
					name: 'Picture',
					enabled: true,
					clips: [
						{
							id: 'picture',
							clock: 'recording',
							startSeconds: 0,
							endSeconds: 10,
							kind: 'image',
							filePath: '/e2e/picture.svg',
							sha256,
							byteLength: 100,
							inSeconds: 0,
							x: 0.25,
							y: 0.5,
							width: 0.5,
							height: 0.5,
							opacity: 0.6,
							keyframes: [
								{ timeSeconds: 0, x: 0.25, y: 0.5 },
								{ timeSeconds: 10, x: 0.75, y: 0.5 }
							]
						}
					]
				}
			],
			audioLayers: [
				{
					id: 'voice-layer',
					name: 'Voice',
					enabled: true,
					clips: [
						{
							id: 'voice',
							clock: 'recording',
							startSeconds: 0,
							endSeconds: 10,
							filePath: '/e2e/voice.wav',
							sha256,
							byteLength: 100,
							sourceDurationSeconds: 20,
							inSeconds: 0,
							gainDb: 6,
							duckRecordingDb: -12
						}
					]
				}
			],
			textOverlays: [
				{
					id: 'opening-credit',
					clock: 'program',
					startSeconds: 0,
					endSeconds: 10,
					text: 'Opening production credit',
					role: 'credit'
				}
			]
		}
	});
	const mutations: string[] = [];
	const renderRequests: Array<{
		durationLimitSeconds: number;
		expectedRevision: number;
		expectedSha256: string;
	}> = [];
	await page.route('**/api/local/dj-mix**', async (route) => {
		const req = route.request(),
			url = new URL(req.url());
		if (new URL(req.url()).pathname.endsWith('/render') && req.method() === 'POST') {
			renderRequests.push(req.postDataJSON());
			await route.fulfill({
				status: 409,
				json: { ok: false, message: 'Isolated render request inspected; no rendering performed.' }
			});
			return;
		}
		if (req.method() !== 'GET') {
			mutations.push(req.method());
			await route.fulfill({ status: 409, json: { ok: false } });
			return;
		}
		const body = url.pathname.endsWith('/assets')
			? { ok: true, assets: [] }
			: url.pathname.endsWith('/generation')
				? { ok: true, available: false, models: [] }
				: url.searchParams.has('projectId')
					? { ok: true, draft, record: { projectId, revision: 2, sha256 } }
					: {
							ok: true,
							drafts: [
								{
									projectId,
									title: draft.title,
									revision: 2,
									sha256,
									trackCount: 1,
									durationSeconds: 60
								}
							]
						};
		await route.fulfill({ json: body });
	});
	await page.route('**/api/compilation/stream**', (route) =>
		route.fulfill({
			contentType: 'image/svg+xml',
			body: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="teal"/></svg>'
		})
	);
	await page.goto('/?station=dj-mix');
	await page.getByLabel('DJ MIX', { exact: true }).selectOption(projectId);
	await page.getByRole('button', { name: 'Open', exact: true }).click();
	await page
		.getByRole('group', { name: 'Inspector panels' })
		.getByRole('button', { name: 'Production', exact: true })
		.click();
	await page
		.getByRole('navigation', { name: 'Production tools' })
		.getByRole('button', { name: 'Program', exact: true })
		.click();

	await expect(page.getByLabel('Production readiness', { exact: true })).toContainText(
		'Picture time scheduled 17%'
	);
	// The fixture picture is half-frame and translucent: scheduled time is not full-frame coverage.
	await page
		.getByRole('group', { name: 'Inspector panels' })
		.getByRole('button', { name: 'Export', exact: true })
		.click();
	await expect(page.getByText('Picture time scheduled · program', { exact: true })).toBeVisible();
	await expect(
		page.getByText(
			'Scheduled picture time includes small overlays, logos, transparent assets and fades.',
			{ exact: false }
		)
	).toBeVisible();
	await page
		.getByRole('group', { name: 'Inspector panels' })
		.getByRole('button', { name: 'Production', exact: true })
		.click();
	await page
		.getByRole('navigation', { name: 'Production tools' })
		.getByRole('button', { name: 'Program', exact: true })
		.click();
	await page.getByLabel('Program preview position', { exact: true }).fill('0');
	await expect(page.getByText('Opening production credit', { exact: true })).toBeVisible();
	await expect(page.getByText('Pre-roll / 01:00.0', { exact: true })).toBeVisible();
	await page.getByLabel('Program preview position', { exact: true }).fill('15');
	const picture = page.locator('.production-picture');
	await expect
		.poll(() => picture.locator('img').evaluate((el: HTMLImageElement) => el.naturalWidth))
		.toBeGreaterThan(0);
	await expect(picture).toHaveCSS('opacity', '0.6');
	await expect.poll(() => picture.evaluate((el) => el.style.left)).toBe('50%');
	await expect(page.getByText('Opening production credit', { exact: true })).not.toBeVisible();
	await page.getByRole('button', { name: 'Play', exact: true }).click();
	await expect
		.poll(() =>
			page.evaluate(() => {
				const values = (window as typeof window & { __djGains: number[] }).__djGains;
				return (
					values.some((value) => Math.abs(value - Math.pow(10, -12 / 20)) < 0.000001) &&
					values.some((value) => Math.abs(value - Math.pow(10, 6 / 20)) < 0.000001)
				);
			})
		)
		.toBe(true);

	const followViewport = page.locator('.timeline-scroll');
	await page.getByLabel('Timeline zoom', { exact: true }).fill('12');
	await page.getByLabel('Follow playback', { exact: true }).check();
	await page
		.locator('audio')
		.first()
		.evaluate((audio: HTMLAudioElement) => {
			audio.currentTime = 45;
		});
	await expect.poll(() => followViewport.evaluate((el) => el.scrollLeft)).toBeGreaterThan(1000);
	expect(
		await page
			.locator('audio')
			.first()
			.evaluate((audio: HTMLAudioElement) => audio.currentTime)
	).toBe(45);
	await page.getByRole('button', { name: 'Pause', exact: true }).click();
	await page.getByLabel('Follow playback', { exact: true }).uncheck();
	await page.getByRole('button', { name: 'Fit full mix', exact: true }).click();
	await page.getByLabel('Program preview position', { exact: true }).fill('15');
	await page.locator('.viewer-column').evaluate((el) => {
		el.scrollTop = 0;
	});
	await page.screenshot({
		path: testInfo.outputPath('production-layer-preview.png'),
		fullPage: true
	});
	await page.getByRole('button', { name: 'Preview closing', exact: true }).click();
	await expect(page.getByText('Post-roll / 01:00.0', { exact: true })).toBeVisible();

	const timing = page.getByRole('region', { name: 'Music and picture timing', exact: true });
	await timing.getByRole('combobox', { name: 'Cue', exact: true }).selectOption('fixture-drop');
	await expect(page.getByLabel('Program preview position', { exact: true })).toHaveValue('18');
	await timing.getByRole('combobox', { name: 'Keyframe', exact: true }).selectOption('1');
	await expect(timing.getByLabel('Program seconds')).toHaveValue('20');
	await expect(timing.getByRole('button', { name: 'Apply snap' })).toBeDisabled();

	const second = timing.getByRole('button', { name: /Select position keyframe 2 for picture.svg/ });
	await second.press('ArrowLeft');
	await expect(timing.getByLabel('Program seconds')).toHaveValue('19.966667');
	await second.scrollIntoViewIfNeeded();
	const start = await second.boundingBox();
	if (!start) throw new Error('The fixture position keyframe was not visible.');
	await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
	await page.mouse.down();
	await page.mouse.move(start.x + start.width / 2 - 26, start.y + start.height / 2, { steps: 4 });
	await page.mouse.up();
	await expect
		.poll(async () => Number(await timing.getByLabel('Program seconds').inputValue()))
		.toBeLessThan(19.966667);
	await page.getByRole('button', { name: 'Undo', exact: true }).click();
	await expect(timing.getByLabel('Program seconds')).toHaveValue('19.966667');
	await page.getByRole('button', { name: 'Undo', exact: true }).click();
	await expect(timing.getByLabel('Program seconds')).toHaveValue('20');

	await page
		.getByRole('group', { name: 'Inspector panels' })
		.getByRole('button', { name: 'Export', exact: true })
		.click();
	await page.getByRole('button', { name: 'Save & make 2-minute proof', exact: true }).click();
	await expect.poll(() => renderRequests.length).toBe(1);
	expect(renderRequests[0]).toMatchObject({
		durationLimitSeconds: 75,
		expectedRevision: 2,
		expectedSha256: sha256
	});
	expect(mutations).toEqual([]);
	await expect(page.getByText('r2 · Saved', { exact: true })).toBeVisible();
});
