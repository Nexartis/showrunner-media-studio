// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test.describe('Agent OS OAEI Co-Driving & Streamable HTTP MCP', () => {
	test('streams real pointer telemetry, executes external MCP co-driving (spotlight, navigate, prompt card), respects authority modes, and passes Axe WCAG', async ({
		page,
		request
	}) => {
		await page.goto('/');
		await expect(page.locator('#studio-boot')).toHaveCount(0);

		// 1. Open Co-Drive rail from Top Navigation Dock trigger
		const trigger = page.getByTestId('dock-codrive-button');
		await expect(trigger).toBeVisible({ timeout: 15_000 });
		await trigger.click();

		const rail = page.getByTestId('agent-codrive-rail');
		await expect(rail).toBeVisible();

		// 1b. Send a real chat message through the UI composer and verify live agent response
		const composer = rail.getByRole('textbox', { name: 'Send Co-Drive signal or instruction' });
		await composer.fill('What do you see?');
		await rail.getByRole('button', { name: 'Send', exact: true }).click();
		await expect(rail).toContainText('Watching', { timeout: 5_000 });

		// 1c. Verify Connect AI modal opens Built-In Co-Drive Brain providers (Google Gemini / OpenRouter)
		await rail.getByTestId('codrive-connect-agent-btn').first().click();
		await expect(page.getByTestId('connect-tab-brain')).toBeVisible();
		await page.getByTestId('connect-tab-brain').click();
		await expect(page.getByTestId('openrouter-oauth-btn')).toBeVisible();
		await expect(page.getByTestId('brain-card-gemini')).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(page.getByTestId('connect-tab-brain')).toHaveCount(0);

		// 2. Fetch live loopback MCP endpoint + bearer token from local control plane
		const modeRes = await request.get('/api/local/agent-os/mode');
		expect(modeRes.ok()).toBe(true);
		const modeJson = (await modeRes.json()) as {
			ok: boolean;
			toolCount: number;
			mcpUrl: string;
			mcpClientConfig: {
				mcpServers: {
					'showrunner-media-studio': {
						headers: { Authorization: string };
					};
				};
			};
		};
		expect(modeJson.ok).toBe(true);
		expect(modeJson.toolCount).toBeGreaterThanOrEqual(22);
		const authHeader =
			modeJson.mcpClientConfig.mcpServers['showrunner-media-studio'].headers.Authorization;
		expect(authHeader).toMatch(/^Bearer sms_/);

		// 3. Close Co-Drive rail if it overlaps the nav rail on narrow viewports, move pointer over [data-oaei-target], and verify telemetry
		const vpWidth = page.viewportSize()?.width ?? 1280;
		if (vpWidth < 900) {
			await rail.getByRole('button', { name: 'Close Co-Drive' }).click();
			await expect(rail).toHaveCount(0);
		}
		const brandNav = page.locator('[data-oaei-target="station-branding"]');
		const box = await brandNav.boundingBox();
		expect(box).not.toBeNull();
		await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
		await page.waitForTimeout(320);

		const telemRes = await request.get('/api/local/agent-os/telemetry');
		expect(telemRes.ok()).toBe(true);
		const telemJson = (await telemRes.json()) as {
			ok: boolean;
			snapshot: {
				telemetry: {
					pointer: { xPct: number; yPct: number; hoveredTarget: string | null } | null;
				};
			};
		};
		expect(telemJson.snapshot.telemetry.pointer).not.toBeNull();
		expect(telemJson.snapshot.telemetry.pointer?.hoveredTarget).toBe('station-branding');
		if (vpWidth < 900) {
			await trigger.click();
			await expect(rail).toBeVisible();
		}

		// 4. External MCP client handshake: initialize + tools/list
		const mcpHeaders = {
			Authorization: authHeader,
			'x-agent-id': 'e2e-external-mcp',
			'x-agent-label': 'Antigravity E2E'
		};

		const initRes = await request.post('/api/mcp', {
			headers: mcpHeaders,
			data: {
				jsonrpc: '2.0',
				id: 1,
				method: 'initialize',
				params: { protocolVersion: '2025-03-26', clientInfo: { name: 'antigravity-e2e' } }
			}
		});
		expect(initRes.ok()).toBe(true);
		const initBody = (await initRes.json()) as { result: { serverInfo: { name: string } } };
		expect(initBody.result.serverInfo.name).toBe('showrunner-media-studio-agent-os');

		const listRes = await request.post('/api/mcp', {
			headers: mcpHeaders,
			data: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }
		});
		expect(listRes.ok()).toBe(true);
		const listBody = (await listRes.json()) as { result: { tools: Array<{ name: string }> } };
		expect(listBody.result.tools.length).toBeGreaterThanOrEqual(22);
		expect(listBody.result.tools.map((tool) => tool.name)).toEqual(expect.arrayContaining([
			'showrunner_list_submissions', 'showrunner_downloads_manage', 'branding_list_reviews',
			'branding_save_label', 'branding_analyze_qc', 'branding_validate_signal', 'branding_start_rebrand'
		]));

		// 5. External MCP calls studio_codrive_point -> virtual Agent Spotlight Cursor renders on screen
		const pointRes = await request.post('/api/mcp', {
			headers: mcpHeaders,
			data: {
				jsonrpc: '2.0',
				id: 3,
				method: 'tools/call',
				params: {
					name: 'studio_codrive_point',
					arguments: {
						target: 'station-branding',
						caption: 'Checking Brand & Label',
						durationMs: 6000
					}
				}
			}
		});
		expect(pointRes.ok()).toBe(true);
		const overlay = page.getByTestId('agent-presence-overlay');
		await expect(overlay).toBeVisible({ timeout: 5_000 });
		await expect(overlay).toContainText('Checking Brand & Label');

		// 6. External MCP navigates the live UI to Settings and verifies Agent OS Settings card
		const navRes = await request.post('/api/mcp', {
			headers: mcpHeaders,
			data: {
				jsonrpc: '2.0',
				id: 4,
				method: 'tools/call',
				params: {
					name: 'studio_codrive_navigate',
					arguments: { station: 'settings' }
				}
			}
		});
		expect(navRes.ok()).toBe(true);
		await expect(page.getByRole('heading', { name: 'Workstation Settings' })).toBeVisible({
			timeout: 10_000
		});
		if (vpWidth < 900) {
			await rail.getByRole('button', { name: 'Close Co-Drive' }).click();
		}
		await page.getByRole('tab', { name: /Agent OS & MCP/ }).click();
		await expect(page.getByTestId('agent-os-settings-card')).toBeVisible({ timeout: 10_000 });
		if (vpWidth < 900) {
			await page.getByTestId('dock-codrive-button').click();
			await expect(rail).toBeVisible();
		}

		// 7. External MCP posts an interactive 1-click choice card and operator clicks it
		const askRes = await request.post('/api/mcp', {
			headers: mcpHeaders,
			data: {
				jsonrpc: '2.0',
				id: 5,
				method: 'tools/call',
				params: {
					name: 'studio_codrive_ask',
					arguments: {
						title: 'Co-Drive Next Step',
						question: 'Which workflow should we run next?',
						waitForReply: false,
						options: [
							{ id: 'audit_handles', label: 'Audit Missing Handles', tone: 'primary' },
							{ id: 'skip', label: 'Stay Here', tone: 'neutral' }
						]
					}
				}
			}
		});
		expect(askRes.ok()).toBe(true);
		const askBody = (await askRes.json()) as {
			result?: { structuredContent?: { result?: { prompt?: { promptId?: string } } } };
		};
		const promptId = askBody.result?.structuredContent?.result?.prompt?.promptId;
		expect(promptId).toMatch(/^prm_/);
		const promptCard = rail.getByTestId(`codrive-prompt-${promptId}`);
		const choiceBtn = promptCard.getByRole('button', { name: 'Audit Missing Handles' });
		await expect(choiceBtn).toBeVisible({ timeout: 5_000 });
		await choiceBtn.click();
		await expect(promptCard).toContainText('Selected: audit_handles', { timeout: 5_000 });

		// 8. Switch to Observe mode & verify external MCP driving call is cleanly refused
		await page.getByTestId('codrive-mode-observe').click();
		const blockedRes = await request.post('/api/mcp', {
			headers: mcpHeaders,
			data: {
				jsonrpc: '2.0',
				id: 6,
				method: 'tools/call',
				params: {
					name: 'studio_codrive_navigate',
					arguments: { station: 'branding' }
				}
			}
		});
		expect(blockedRes.ok()).toBe(true);
		const blockedBody = (await blockedRes.json()) as { result: { isError?: boolean } };
		expect(blockedBody.result.isError).toBe(true);

		// Restore Co-Drive mode so subsequent tests start cleanly
		await page.getByTestId('codrive-mode-codrive').click();

		// 9. Axe WCAG audit with Co-Drive rail + Settings Agent OS card open
		const axe = await new AxeBuilder({ page })
			.withTags(['wcag2a', 'wcag2aa'])
			.analyze();
		expect(axe.violations).toEqual([]);
	});
});
