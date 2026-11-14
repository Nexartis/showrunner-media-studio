import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { resolveFinalizeRendererOptions } from '../src/lib/compilation/render-options.ts';
import { createLocalSqliteControlPlaneStore } from '../src/lib/server/local-sqlite/node.ts';
import { parseSourceRoots } from '../src/lib/server/local-sqlite/source-roots.ts';
import { verifyPackagedBoldFont } from '../src/lib/server/quality/packaged-fonts-node.ts';
import { requireSourceSha } from '../src/lib/server/source-version.ts';
import {
	createMediaStudioMcpApplication,
	resolveMcpShowrunnerIdentityFromEnvironment
} from './media-studio.ts';
import { createNativeCompilationRenderPort } from './native-compilation-render.ts';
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
// The label font ladder is the same one the HTTP finalize route uses. The
// packaged bold face is digest-verified when present (a swapped font must still
// refuse loud); a missing bold face falls back to the regular face.
const labelBoldFont =
	process.env.MEDIA_STUDIO_COMPILATION_FONT_FILE ??
	resolve(root, 'static/fonts/inter-700-normal.ttf');
const labelBoldFontFile = existsSync(labelBoldFont)
	? verifyPackagedBoldFont(labelBoldFont)
	: undefined;
const store = createLocalSqliteControlPlaneStore({
	path: process.env.MEDIA_STUDIO_DB_PATH ?? resolve(root, '.media-studio/control-plane.db'),
	artifactRoot,
	ffmpegPath: process.env.MEDIA_STUDIO_FFMPEG_PATH ?? 'ffmpeg',
	ffprobePath: process.env.MEDIA_STUDIO_FFPROBE_PATH ?? 'ffprobe',
	sourceRoots
});
const application = createMediaStudioMcpApplication({
	store,
	sourceSha,
	tenantRef,
	artifactRoot,
	sourceRoots,
	...(showrunnerIdentity ? { showrunnerIdentity } : {}),
	...(sourceRoots.length > 0
		? {
				renderPort: createNativeCompilationRenderPort(
					resolveFinalizeRendererOptions({
						artifactRoot,
						sourceRoots,
						ffmpegPath: process.env.MEDIA_STUDIO_FFMPEG_PATH ?? 'ffmpeg',
						...(labelBoldFontFile !== undefined ? { fontFile: labelBoldFontFile } : {}),
						fontFileFallback: resolve(root, 'static/fonts/inter-400-normal.ttf')
					})
				)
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
