// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import type {} from './src/deno-desktop.d.ts';
import { join } from 'node:path';
import { resolveStudioOrigin } from './src/attach.ts';
import { createDesktopHandler } from './src/server.ts';

export const WINDOW_CONFIG = {
	title: 'Showrunner Media Studio · The AI Music Video Show',
	width: 1480,
	height: 960
};

export const DESKTOP_SERVE_PORT = 5180;

async function main(): Promise<void> {
	const workspaceRoot = Deno.env.get('CUBICLE_WORKSPACE') || Deno.cwd();
	console.log(`[showrunner-desktop] booting desktop container from workspace: ${workspaceRoot}`);

	const attach = await resolveStudioOrigin(workspaceRoot);
	console.log(
		`[showrunner-desktop] studio origin resolved: ${attach.origin} (online=${attach.ok})`
	);

	const handler = createDesktopHandler({
		studioOrigin: attach.origin,
		workspaceRoot,
		fontFile: join(workspaceRoot, 'static', 'fonts', 'inter-700-normal.ttf')
	});

	const server = Deno.serve(
		{
			port: DESKTOP_SERVE_PORT,
			hostname: '127.0.0.1'
		},
		handler
	);
	const activePort = (server.addr as Deno.NetAddr).port;

	const appUrl = `http://127.0.0.1:${activePort}/`;
	console.log(`[showrunner-desktop] local gateway ready at ${appUrl}`);
	console.log(
		`[showrunner-desktop] hardware acceleration: ${Deno.build.os === 'darwin' ? 'Apple Silicon VideoToolbox (Enabled)' : 'Software libx264'}`
	);

	// Adopt implicit window when running under `deno desktop`
	if (typeof Deno.BrowserWindow === 'function') {
		const win = new Deno.BrowserWindow({ ...WINDOW_CONFIG });
		let targetUrl = appUrl;
		const protocolArg = Deno.args.find(
			(arg) => arg.startsWith('showrunner://') || arg.startsWith('aimvs://')
		);
		if (protocolArg) {
			targetUrl = `http://127.0.0.1:${activePort}/open?url=${encodeURIComponent(protocolArg)}`;
		}
		await win.navigate(targetUrl);
		console.log(`[showrunner-desktop] native desktop window created and navigated to ${targetUrl}`);
	} else {
		console.log(
			`[showrunner-desktop] running in headless serve mode (open ${appUrl} in browser or launch with 'deno task dev')`
		);
	}

	await server.finished;
}

if (import.meta.main) {
	await main();
}
