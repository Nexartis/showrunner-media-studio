import adapterCloudflare from '@sveltejs/adapter-cloudflare';
import adapterNode from '@sveltejs/adapter-node';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import type { Config } from '@sveltejs/kit/vite';

// Two runtime targets, one app. The Cloudflare adapter is the deployed shape
// (four Workers). The Node adapter is the DESKTOP shape: the bundled Studio
// runtime that ships inside Showrunner-MediaStudio.app (a self-contained
// server, no pnpm on the target machine). Selecting it is explicit —
// `STUDIO_ADAPTER=node pnpm run build`, wired through `pnpm run
// build:desktop-runtime` — so a local build can never silently ship the wrong
// runtime shape into the deployed artifact.
const target = process.env.STUDIO_ADAPTER === 'node' ? 'node' : 'cloudflare';
const adapter = target === 'node' ? adapterNode({ out: 'build' }) : adapterCloudflare();

// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary

const authHarnessPlane = process.env.MEDIA_STUDIO_AUTH_HARNESS_PLANE;
if (authHarnessPlane && !['local', 'dev', 'prod'].includes(authHarnessPlane)) {
	throw new Error('auth_harness_plane_invalid');
}

const config: Config = {
	// Concurrent harness servers must never share generated environment modules.
	...(authHarnessPlane ? { outDir: `.svelte-kit/auth-harness-${authHarnessPlane}` } : {}),
	preprocess: vitePreprocess(),

	adapter,
	// Desktop Node build enforces strict loopback + Origin CSRF in `src/hooks.server.ts`
	// so native OAuth 2.1 MCP clients can POST `application/x-www-form-urlencoded`
	// to `/api/oauth/token` and `/api/oauth/revoke` without a browser Origin header.
	...(target === 'node' ? { csrf: { trustedOrigins: ['*'] } } : {}),
	csp: {
		mode: 'auto',
		directives: {
			'default-src': ['self'],
			'base-uri': ['self'],
			'connect-src': [
				'self',
				'http://127.0.0.1:*',
				'http://localhost:*',
				'wss://kraken-dev.helixpods.ai'
			],
			'font-src': ['self'],
			'frame-ancestors': ['self', 'vscode-webview:', 'http://127.0.0.1:*', 'http://localhost:*'],
			'img-src': ['self', 'blob:', 'data:'],
			'media-src': ['self', 'blob:', 'data:'],
			'object-src': ['none'],
			'script-src': ['self'],
			'style-src': ['self', 'unsafe-inline']
		}
	}
};

export default config;
