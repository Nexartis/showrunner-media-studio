// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import { spawn } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import type { RequestHandler } from './$types';
import { getIssueWorkspace, publishIssue, SignalCoreError } from '@nexartis/signal-core';
import { getEmbeddedSignalRuntime } from '$lib/server/signal-runtime';
import { isResponse, localApiError, requireLocalControlPlane } from '../../../../_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

function hasAppBundleSegment(filePath: string): boolean {
	return filePath.split(/[/\\]+/u).some((segment) => segment.toLowerCase().endsWith('.app'));
}

function openPathInOs(targetDir: string): void {
	const cmd =
		process.platform === 'darwin'
			? 'open'
			: process.platform === 'win32'
				? 'explorer'
				: 'xdg-open';
	const args = process.platform === 'darwin' ? ['-a', 'Finder', targetDir] : [targetDir];
	const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
	child.on('error', () => {});
	child.unref();
}

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	const issueNumber = Number(event.params.number);
	if (!Number.isInteger(issueNumber) || issueNumber < 1) {
		return localApiError('invalid_issue_number', 400, 'Issue number must be a positive integer.');
	}

	let body: Record<string, unknown> = {};
	try {
		body = (await event.request.json()) as Record<string, unknown>;
	} catch {
		// Allow empty body for publish
	}

	const runtime = await getEmbeddedSignalRuntime();
	const action = typeof body.action === 'string' ? body.action.trim() : 'publish';

	if (action === 'open_bundle') {
		const rawPath = typeof body.path === 'string' ? body.path.trim() : '';
		const target = rawPath ? resolve(rawPath) : '';
		const allowedRoot = resolve(runtime.workspaceRoot, 'publications');
		if (!target) {
			return localApiError('bundle_path_invalid', 400, 'Publication artifact path is invalid or missing.');
		}
		let realRoot: string;
		let realTarget: string;
		let targetDir: string;
		try {
			realRoot = realpathSync(allowedRoot);
			realTarget = realpathSync(target);
			if (realTarget !== realRoot && !realTarget.startsWith(`${realRoot}${sep}`)) {
				return localApiError('bundle_path_invalid', 400, 'Publication artifact path is invalid or missing.');
			}
			const st = statSync(realTarget);
			targetDir = st.isDirectory() ? realTarget : dirname(realTarget);
			if (
				(targetDir !== realRoot && !targetDir.startsWith(`${realRoot}${sep}`)) ||
				hasAppBundleSegment(realTarget) ||
				hasAppBundleSegment(targetDir)
			) {
				return localApiError('bundle_path_invalid', 400, 'Publication artifact path is invalid or missing.');
			}
		} catch {
			return localApiError('bundle_path_invalid', 400, 'Publication artifact path is invalid or missing.');
		}
		openPathInOs(targetDir);
		return json({ ok: true, opened: targetDir }, { headers: NO_STORE });
	}

	try {
		const publication = await publishIssue(runtime.db, issueNumber, {
			workspaceRoot: runtime.workspaceRoot,
			actor: typeof body.actor === 'string' && body.actor.trim() ? body.actor.trim() : 'studio-operator'
		});
		const workspace = await getIssueWorkspace(runtime.db, issueNumber);
		return json({ ok: true, publication, workspace }, { headers: NO_STORE });
	} catch (error) {
		if (error instanceof SignalCoreError) {
			return localApiError(error.code, error.status, error.message);
		}
		return localApiError(
			'signal_publish_failed',
			500,
			error instanceof Error ? error.message : 'Failed to publish SIGNAL magazine issue.'
		);
	}
};
