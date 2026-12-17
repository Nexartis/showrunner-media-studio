// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { expect, test } from '@playwright/test';

test.skip(
	process.env.STUDIO_GATEWAY_FIXTURE !== '1',
	'Use pnpm test:codrive:gateway with a Gen AI checkout.'
);

test('Co-Drive discovers the provisioned gateway and accepts only complete chat replies', async ({
	page,
	request
}) => {
	test.setTimeout(90_000);
	const backend = '/api/local/agent-os/backend';
	const current = await (await request.get(backend)).json();
	expect(current.backend).toMatchObject({
		provider: 'nexartis',
		ready: true,
		activeModel: '@cf/meta/llama-4-scout-17b-16e-instruct'
	});
	expect(JSON.stringify(current)).not.toContain('GEN_AI_API_TOKEN');
	await page.goto('/');
	await page.getByTestId('dock-codrive-button').click();
	const rail = page.getByTestId('agent-codrive-rail');
	await expect(rail).toContainText('Nexartis AI Gateway');
	await rail.getByTestId('codrive-connect-agent-btn').first().click();
	await page.getByTestId('connect-tab-brain').click();
	const card = page.getByTestId('brain-card-nexartis');
	await expect(card).toContainText('Configured');
	await card.getByTestId('test-nexartis').click();
	await expect(page.getByText(/Live test OK.*READY/)).toBeVisible();
	await page.keyboard.press('Escape');
	const composer = rail.getByRole('textbox', { name: 'Send Co-Drive signal or instruction' });
	const send = async (text: string) => {
		const response = page.waitForResponse(
			(r) => r.url().endsWith('/api/local/agent-os/chat') && r.request().method() === 'POST'
		);
		await composer.fill(text);
		await rail.getByRole('button', { name: 'Send', exact: true }).click();
		const result = await (await response).json();
		if (result.reply.agentId === 'internal-nexartis') expect(result.invokeId).toMatch(/^inv_/);
		else expect(result.invokeId).toBeUndefined();
		return result.reply;
	};
	expect(await send('Suggest a title for a lunar dance show.')).toMatchObject({
		sender: 'agent',
		agentId: 'internal-nexartis',
		text: 'Moonlit Steps 🌙'
	});
	await expect(rail).toContainText('Moonlit Steps 🌙');
	expect((await send('Simulate interrupted inference.')).sender).toBe('system');
	await expect(rail).toContainText(/incomplete|invalid stream/);
	await expect(rail.getByText('READY', { exact: true })).toHaveCount(0);
	expect((await send('What do you see?')).agentId).toBe('internal-director');
	await expect(rail).toContainText('Watching');
	const local = await request.put(backend, {
		headers: { origin: new URL(page.url()).origin },
		data: { provider: 'local' }
	});
	expect((await local.json()).backend.provider).toBe('local');
	await rail.getByTestId('codrive-connect-agent-btn').first().click();
	await page.getByTestId('connect-tab-brain').click();
	await page.getByTestId('select-nexartis').click();
	await expect(card.getByTestId('test-nexartis')).toBeEnabled();
	expect((await (await request.get(backend)).json()).backend.provider).toBe('nexartis');
});
