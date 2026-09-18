import adapter from '@sveltejs/adapter-cloudflare';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

/** @type {import('@sveltejs/kit').Config} */
const config = {
	preprocess: vitePreprocess(),
	kit: {
		adapter: adapter(),
		csp: {
			mode: 'auto',
			directives: {
				'default-src': ['self'],
				'base-uri': ['self'],
				'connect-src': ['self', 'http://127.0.0.1:*', 'http://localhost:*', 'wss://kraken-dev.helixpods.ai'],
				'font-src': ['self'],
				'frame-ancestors': ['self', 'vscode-webview:', 'http://127.0.0.1:*', 'http://localhost:*'],
				'img-src': ['self', 'blob:', 'data:'],
				'media-src': ['self', 'blob:', 'data:'],
				'object-src': ['none'],
				'script-src': ['self'],
				'style-src': ['self', 'unsafe-inline']
			}
		}
	}
};

export default config;
