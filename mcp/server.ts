// SPDX-License-Identifier: MIT
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createShowCompilerEngine } from '../src/lib/server/show-compiler/engine.ts';

import {
	resolveFinalizeRendererEnvironment,
	resolveFinalizeRendererOptions
} from '../src/lib/compilation/render-options.ts';
import { createLocalSqliteControlPlaneStore } from '../src/lib/server/local-sqlite/node.ts';
import { parseSourceRoots } from '../src/lib/server/local-sqlite/source-roots.ts';
import { requireSourceSha } from '../src/lib/server/source-version.ts';
import { createDjMixImportService } from '../src/lib/server/dj-mix-import.ts';
import { configuredDjMixProviderBridge } from '../src/lib/server/dj-mix-provider-bridge.ts';
import {
	createMediaStudioMcpApplication,
	resolveMcpShowrunnerIdentityFromEnvironment
} from './media-studio.ts';
import { createNativeCompilationRenderPort } from './native-compilation-render.ts';
import { renderNativeDjMix } from './native-dj-mix-render.ts';
import { createMediaStudioMcpServer } from './protocol.ts';

function resolveLocalSourceSha(): string {
	const configuredSourceSha = process.env.MEDIA_STUDIO_SOURCE_SHA
		? requireSourceSha(process.env.MEDIA_STUDIO_SOURCE_SHA)
		: undefined;
	let dirty: string;
	let checkoutSourceSha: string;
	try {
		dirty = execFileSync('git', ['status', '--porcelain'], {
			cwd: process.cwd(),
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'ignore']
		}).trim();
		checkoutSourceSha = requireSourceSha(
			execFileSync('git', ['rev-parse', 'HEAD'], {
				cwd: process.cwd(),
				encoding: 'utf8',
				stdio: ['ignore', 'pipe', 'ignore']
			})
		);
	} catch {
		if (configuredSourceSha) return configuredSourceSha;
		throw new Error('source_sha_unavailable');
	}
	if (dirty) throw new Error('dirty_worktree_refuses_exact_source');
	if (configuredSourceSha && configuredSourceSha !== checkoutSourceSha) {
		throw new Error('configured_source_sha_mismatch');
	}
	return configuredSourceSha ?? checkoutSourceSha;
}

const sourceSha = resolveLocalSourceSha();

const root = process.cwd();
const tenantRef = process.env.MEDIA_STUDIO_TENANT_REF?.trim();
if (!tenantRef) throw new Error('tenant_context_required');
const artifactRoot =
	process.env.MEDIA_STUDIO_ARTIFACT_ROOT ?? resolve(root, '.media-studio/artifacts');
const sourceRoots = parseSourceRoots(process.env.MEDIA_STUDIO_SOURCE_ROOTS_JSON);
const showrunnerIdentity = resolveMcpShowrunnerIdentityFromEnvironment(process.env);
// The label font ladder, ffmpeg path, and packaged-bold digest check are the
// exact ones HTTP finalize and `/render` use, so identical inputs bind the same
// font bytes on every transport.
const rendererEnvironment = resolveFinalizeRendererEnvironment(process.env, root);
const store = createLocalSqliteControlPlaneStore({
	path: process.env.MEDIA_STUDIO_DB_PATH ?? resolve(root, '.media-studio/control-plane.db'),
	artifactRoot,
	ffmpegPath: process.env.MEDIA_STUDIO_FFMPEG_PATH ?? 'ffmpeg',
	ffprobePath: process.env.MEDIA_STUDIO_FFPROBE_PATH ?? 'ffprobe',
	sourceRoots
});
const settingsRoot =
	process.env.MEDIA_STUDIO_SETTINGS_ROOT ?? resolve(root, '.media-studio/provider-settings');
const djMixImports = createDjMixImportService({
	store,
	tenantRef,
	artifactRoot,
	sourceRoots,
	ffmpegPath: rendererEnvironment.ffmpegPath,
	ffprobePath: process.env.MEDIA_STUDIO_FFPROBE_PATH
});
const djMixGenerationBridge = configuredDjMixProviderBridge({
	runtime: process.env,
	artifactRoot,
	localTenantRef: tenantRef,
	settingsRoot,
	importAsset: (source) => djMixImports.importAsset(source)
});
const showCompilerOut = process.env.DJ_SETS_OUT?.trim()
	? resolve(process.env.DJ_SETS_OUT.trim())
	: join(artifactRoot, 'dj-sets-drafts-v2');
const showCompilerEngine = createShowCompilerEngine({
	out: showCompilerOut,
	repoRoot: root,
	baseApiPath: '/api/local/show-compiler'
});
const application = createMediaStudioMcpApplication({
	store,
	environment: process.env,
	settingsRoot,
	djMixGenerationBridge,
	showCompilerEngine,
	sourceSha,
	tenantRef,
	artifactRoot,
	sourceRoots,
	...(showrunnerIdentity ? { showrunnerIdentity } : {}),
	...(sourceRoots.length > 0
		? {
				renderPort: createNativeCompilationRenderPort(
					// No plan duration here: the shared port derives a per-plan
					// timeout inside `render()`.
					resolveFinalizeRendererOptions({
						artifactRoot,
						sourceRoots,
						...rendererEnvironment
					})
				),
				djMixRenderPort: (plan, options) =>
					renderNativeDjMix(plan, {
						...options,
						readProvenance: djMixImports.getProvenance,
						artifactRoot,
						sourceRoots,
						ffmpegPath: rendererEnvironment.ffmpegPath,
						ffprobePath: process.env.MEDIA_STUDIO_FFPROBE_PATH,
						fontFile: rendererEnvironment.fontFile
					})
			}
		: {})
});
const server = createMediaStudioMcpServer({ application, sourceSha });

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
	process.once(signal, () => {
		store.close();
		process.exit(0);
	});
}

await server.connect(new StdioServerTransport());
