// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// OpenRouter OAuth PKCE Browser Callback (`/oauth/openrouter/callback`).
// Receives `{ code, state }` from `https://openrouter.ai/auth`, exchanges for a
// user-scoped API key via PKCE S256, activates OpenRouter in Co-Drive, broadcasts
// `backend_updated` over SSE, and displays a clean auto-closing confirmation page.

import * as env from '$app/env/private';
import type { RequestHandler } from './$types';
import { completeOpenRouterOAuth } from '$lib/server/agent-os/oauth-outbound';
import { requireLocalControlPlane } from '../../../api/local/_control-plane';

function escapeHtml(text: string): string {
	return text
		.replace(/&/gu, '&amp;')
		.replace(/</gu, '&lt;')
		.replace(/>/gu, '&gt;')
		.replace(/"/gu, '&quot;')
		.replace(/'/gu, '&#39;');
}

function renderCallbackHtml(options: {
	ok: boolean;
	title: string;
	detail: string;
	model?: string;
	keyPreview?: string | null;
	origin: string;
}): Response {
	const safeTitle = escapeHtml(options.title);
	const safeDetail = escapeHtml(options.detail);
	const safeModel = escapeHtml(options.model ?? '');
	const safeKey = escapeHtml(options.keyPreview ?? '');
	const studioUrl = `${options.origin}/?station=settings`;
	const okFlag = options.ok ? 'true' : 'false';

	const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${safeTitle} — Showrunner Media Studio</title>
<style>
  :root { color-scheme: dark; }
  body {
    margin: 0; min-height: 100vh; display: grid; place-items: center;
    background: #0d0e11; color: #f2f3f5; font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif;
    padding: 24px;
  }
  .card {
    max-width: 440px; width: 100%; background: #16181e; border: 1px solid #2b2f3a;
    border-radius: 14px; padding: 28px; box-shadow: 0 20px 50px rgba(0,0,0,0.45);
  }
  .badge {
    display: inline-block; font-size: 11px; font-weight: 700; letter-spacing: 0.08em;
    text-transform: uppercase; padding: 4px 10px; border-radius: 999px; margin-bottom: 14px;
    background: ${options.ok ? 'rgba(34,197,94,0.16)' : 'rgba(239,68,68,0.16)'};
    color: ${options.ok ? '#4ade80' : '#f87171'};
    border: 1px solid ${options.ok ? 'rgba(74,222,128,0.35)' : 'rgba(248,113,113,0.35)'};
  }
  h1 { margin: 0 0 10px; font-size: 20px; line-height: 1.25; }
  p { margin: 0 0 14px; font-size: 14px; line-height: 1.5; color: #a7b0c0; }
  .meta {
    background: #101218; border: 1px solid #232732; border-radius: 8px;
    padding: 10px 12px; font-size: 12px; color: #cfd6e2; margin-bottom: 18px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  }
  .actions { display: flex; gap: 10px; }
  a.btn, button.btn {
    display: inline-flex; align-items: center; justify-content: center;
    padding: 9px 14px; border-radius: 8px; font-size: 13px; font-weight: 600;
    text-decoration: none; cursor: pointer; border: 1px solid #353a47;
    background: #232733; color: #f2f3f5;
  }
  a.btn.primary { background: #3b82f6; border-color: #3b82f6; color: #ffffff; }
</style>
</head>
<body>
  <div class="card">
    <div class="badge">${options.ok ? 'Connected' : 'Connection Failed'}</div>
    <h1>${safeTitle}</h1>
    <p>${safeDetail}</p>
    ${
			options.ok
				? `<div class="meta">Provider: OpenRouter (OAuth PKCE)<br/>Model: ${safeModel}${safeKey ? `<br/>Key: ${safeKey}` : ''}</div>`
				: ''
		}
    <div class="actions">
      <a class="btn primary" href="${escapeHtml(studioUrl)}">Return to Showrunner Studio</a>
      <button class="btn" type="button" onclick="window.close()">Close Tab</button>
    </div>
  </div>
  <script>
    try {
      if (window.opener && !window.opener.closed) {
        window.opener.postMessage({ type: 'showrunner:openrouter-oauth-complete', ok: ${okFlag} }, window.location.origin);
      }
    } catch (_) {}
    if (${okFlag}) {
      setTimeout(function () { try { window.close(); } catch (_) {} }, 1800);
    }
  </script>
</body>
</html>`;

	return new Response(html, {
		status: options.ok ? 200 : 400,
		headers: {
			'content-type': 'text/html; charset=utf-8',
			'cache-control': 'no-store'
		}
	});
}

export const GET: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;

	const code = event.url.searchParams.get('code');
	const state = event.url.searchParams.get('state');
	const runtimeEnv = { ...process.env, ...env, ...(event.platform?.env ?? {}) } as Record<
		string,
		unknown
	>;

	const result = await completeOpenRouterOAuth({
		code,
		state,
		runtimeEnv
	});

	if (!result.ok) {
		return renderCallbackHtml({
			ok: false,
			title: 'OpenRouter Sign-In Incomplete',
			detail: result.error,
			origin: event.url.origin
		});
	}

	return renderCallbackHtml({
		ok: true,
		title: 'OpenRouter Connected to Co-Drive',
		detail:
			'Your OpenRouter account is now active in Showrunner Media Studio Co-Drive. You can return to the desktop app — your rail updates automatically.',
		model: result.activeModel,
		keyPreview: result.keyPreview,
		origin: event.url.origin
	});
};
