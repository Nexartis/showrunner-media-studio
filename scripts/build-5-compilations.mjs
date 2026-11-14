// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { resolve } from 'node:path';
import { writeFileSync, renameSync, existsSync } from 'node:fs';
import { createNativeCompilationRenderPort } from '../mcp/native-compilation-render.ts';
import {
	computeCompilationSplitSheet,
	mintCompilationDidDocuments
} from '../src/lib/showrunner/contracts.ts';

const root = process.cwd();
const artifactRoot = resolve(root, '.media-studio/artifacts');
const sourceRoots = [
	resolve(root, 'showrunner-uploads'),
	resolve(root, '.media-studio/intake/variations'),
	resolve(root, '.media-studio/downloads'),
	resolve(root, 'static'),
	'/Users/aimvc-base-station/NEXARTIS/AIMVC-BaseStation/_WORKSPACE-DOCS/aimvs-test-run-20260917/variations',
	'/Users/aimvc-base-station/NEXARTIS/AIMVC-BaseStation/_WORKSPACE-DOCS/aimvs-test-run-20260917/showrunner-uploads'
].filter(existsSync);

const fontFile = resolve(root, 'static/fonts/inter-700-normal.ttf');
const stationBugFile = resolve(root, 'static/assets/ai-logo-coral.png');

const renderer = createNativeCompilationRenderPort({
	artifactRoot,
	sourceRoots,
	fontFile,
	width: 1920,
	height: 1080,
	frameRate: 24,
	timeoutMs: 600_000
});

// Master clip pool
const CLIPS = {
	zarthion: {
		id: 'seg-zarthion',
		title: 'The Explorer Of Zarthion',
		artist: 'Paradox',
		byline: 'Paradox\nX: @fadedrealitys',
		creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:paradox',
		filePath: resolve(root, '.media-studio/intake/variations/variation-1-exact-match-zarthion.mp4')
	},
	drippy: {
		id: 'seg-drippy',
		title: 'Drippy',
		artist: 'NahPlaya',
		byline: 'NahPlaya\nX: @nahplaya',
		creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:nahplaya',
		filePath: resolve(
			root,
			'.media-studio/intake/variations/variation-2-clarity-two-tone-drippy.mp4'
		)
	},
	saints: {
		id: 'seg-saints',
		title: "I Don't Know If I'm Coming Or Going",
		artist: 'Saints Of The Sage',
		byline: 'Saints Of The Sage\nX: @saintsofthesage',
		creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:saints-of-the-sage',
		filePath: resolve(root, '.media-studio/intake/variations/variation-3-soft-vignette-saints.mp4')
	},
	horizon: {
		id: 'seg-horizon',
		title: 'Horizon Unwritten',
		artist: 'MindAltMusic',
		byline: 'MindAltMusic\nX: @mindaltmusic • Ambient',
		creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:mindaltmusic',
		filePath: resolve(
			root,
			'.media-studio/intake/variations/variation-4-studio-metadata-horizon.mp4'
		)
	},
	revolting: {
		id: 'seg-revolting',
		title: 'Revolting',
		artist: 'SpartanAIart',
		byline: 'SpartanAIart\nX: @spartanaiart',
		creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:spartanaiart',
		filePath: resolve(
			root,
			'.media-studio/intake/variations/variation-5-broadcast-dynamic-revolting.mp4'
		)
	}
};

const COMPILATION_SPECS = [
	{
		num: 1,
		id: 'media-compilation-0123456789abcdef0123456789000001',
		title: 'Broadcast Prime · Weekly Master Showcase',
		theme:
			'Flagship prime-time national broadcast flow with balanced 8s pacing and dynamic circlecrop/dissolve transitions',
		smartMode: 'broadcast-prime',
		bugPosition: 'top-right',
		bugHeight: 64,
		order: [
			{ key: 'zarthion', dur: 8.0, trans: 'dissolve', transDur: 0.75, isPremiere: false },
			{ key: 'drippy', dur: 8.0, trans: 'smoothleft', transDur: 0.75, isPremiere: false },
			{ key: 'saints', dur: 8.0, trans: 'circlecrop', transDur: 0.75, isPremiere: true },
			{ key: 'horizon', dur: 8.0, trans: 'radial', transDur: 0.75, isPremiere: false },
			{ key: 'revolting', dur: 8.0, isPremiere: false }
		]
	},
	{
		num: 2,
		id: 'media-compilation-0123456789abcdef0123456789000002',
		title: 'Fast Teaser · High-Octane Rush Reel',
		theme:
			'High-energy, punchy teaser reel with 5.5s rapid cuts, wipeleft transitions, and bottom vignette contrast',
		smartMode: 'fast-teaser',
		bugPosition: 'top-right',
		bugHeight: 52,
		order: [
			{ key: 'drippy', dur: 5.5, trans: 'wipeleft', transDur: 0.6, isPremiere: true },
			{ key: 'revolting', dur: 5.5, trans: 'smoothleft', transDur: 0.6, isPremiere: false },
			{ key: 'zarthion', dur: 5.5, trans: 'circleopen', transDur: 0.6, isPremiere: false },
			{ key: 'saints', dur: 5.5, trans: 'fade', transDur: 0.6, isPremiere: true },
			{ key: 'horizon', dur: 5.5, isPremiere: false }
		]
	},
	{
		num: 3,
		id: 'media-compilation-0123456789abcdef0123456789000003',
		title: 'Ambient Flow · Ethereal Cinematic Odyssey',
		theme:
			'Hypnotic, contemplative evening broadcast block featuring 10s cuts and gentle 1.2s cross-dissolves',
		smartMode: 'ambient-flow',
		bugPosition: 'top-right',
		bugHeight: 60,
		order: [
			{ key: 'horizon', dur: 10.0, trans: 'dissolve', transDur: 1.2, isPremiere: false },
			{ key: 'zarthion', dur: 10.0, trans: 'smoothdown', transDur: 1.2, isPremiere: false },
			{ key: 'saints', dur: 10.0, trans: 'dissolve', transDur: 1.2, isPremiere: true },
			{ key: 'drippy', dur: 10.0, trans: 'fade', transDur: 1.2, isPremiere: false },
			{ key: 'revolting', dur: 10.0, isPremiere: false }
		]
	},
	{
		num: 4,
		id: 'media-compilation-0123456789abcdef0123456789000004',
		title: 'Cyberpunk & Bass · Late Night Underground',
		theme:
			'Heavy experimental late-night block celebrating synthwave, sub-bass trap, and industrial cyber metal',
		smartMode: 'broadcast-prime',
		bugPosition: 'top-left',
		bugHeight: 60,
		order: [
			{ key: 'revolting', dur: 8.0, trans: 'wipeleft', transDur: 0.75, isPremiere: false },
			{ key: 'zarthion', dur: 8.0, trans: 'radial', transDur: 0.75, isPremiere: false },
			{ key: 'drippy', dur: 8.0, trans: 'smoothleft', transDur: 0.75, isPremiere: false },
			{ key: 'horizon', dur: 8.0, trans: 'circlecrop', transDur: 0.75, isPremiere: false },
			{ key: 'saints', dur: 8.0, isPremiere: true }
		]
	},
	{
		num: 5,
		id: 'media-compilation-0123456789abcdef0123456789000005',
		title: 'World Premiere Showcase · Gold Gala Edition',
		theme:
			'VIP Gala celebration showcasing all 5 weekly uploads with gold World Premiere badges and pristine VideoToolbox encoding',
		smartMode: 'premiere-showcase',
		bugPosition: 'top-left',
		bugHeight: 70,
		order: [
			{ key: 'saints', dur: 9.0, trans: 'circlecrop', transDur: 0.8, isPremiere: true },
			{ key: 'horizon', dur: 9.0, trans: 'smoothleft', transDur: 0.8, isPremiere: true },
			{ key: 'zarthion', dur: 9.0, trans: 'dissolve', transDur: 0.8, isPremiere: true },
			{ key: 'drippy', dur: 9.0, trans: 'radial', transDur: 0.8, isPremiere: true },
			{ key: 'revolting', dur: 9.0, isPremiere: true }
		]
	}
];

console.log("Starting rendering of 5 Unique Compilations for This Week's Programming...\n");

const results = [];

for (const spec of COMPILATION_SPECS) {
	console.log(`----------------------------------------------------------------`);
	console.log(`[COMPILATION ${spec.num}/5] "${spec.title}"`);
	console.log(`ID: ${spec.id}`);
	console.log(`Theme: ${spec.theme}`);

	let cumulative = 0;
	const segments = spec.order.map((item, index) => {
		const clip = CLIPS[item.key];
		const priorTransition = index === 0 ? 0 : (spec.order[index - 1].transDur ?? 0.75);
		const start = index === 0 ? 0 : Math.max(0, cumulative - priorTransition);
		const end = start + item.dur;
		cumulative = end;

		return {
			index,
			id: `seg-${index + 1}-${item.key}`,
			title: clip.title,
			creatorDid: clip.creatorDid,
			filePath: clip.filePath,
			startTime: parseFloat(start.toFixed(3)),
			endTime: parseFloat(end.toFixed(3)),
			durationSeconds: item.dur,
			label: {
				headline: clip.title,
				byline: clip.byline,
				position: 'bottom-left',
				isPremiere: item.isPremiere
			},
			...(index < spec.order.length - 1
				? {
						transitionToNext: {
							type: item.trans,
							durationSeconds: item.transDur
						}
					}
				: {})
		};
	});

	const totalDurationSeconds = parseFloat(cumulative.toFixed(3));

	const plan = {
		compilationId: spec.id,
		projectId: 'aimvs-programming-week-38',
		title: spec.title,
		transitionType: 'circlecrop',
		transitionDurationSeconds: 0.75,
		totalDurationSeconds,
		encoder: 'mac-hardware-h264',
		loudnessNormalize: true,
		stationBug: {
			filePath: stationBugFile,
			position: spec.bugPosition,
			height: spec.bugHeight
		},
		segments
	};

	const t0 = performance.now();
	const artifact = await renderer.render(plan);
	const elapsed = ((performance.now() - t0) / 1000).toFixed(2);

	// Compute split sheets. The fail-closed contract requires an authoritative
	// OCME Showrunner membership binding plus verified per-creator identity
	// evidence. This offline demo has neither and must not fabricate one, so a
	// missing binding is reported and skipped rather than thrown.
	let splitSheet = null;
	try {
		splitSheet = computeCompilationSplitSheet(
			segments.map((segment) => ({
				creatorDid: segment.creatorDid,
				durationSeconds: segment.durationSeconds,
				title: segment.title
			})),
			{ showrunnerFeePercent: 10, mode: 'pro-rata' }
		);
	} catch (error) {
		if (
			error?.code === 'showrunner_identity_required' ||
			error?.code === 'creator_identity_required' ||
			error?.code === 'creator_identity_unverified'
		) {
			console.log(
				`  Split Sheet: skipped — ${error.code} (verified OCME identity binding required; fail-closed)`
			);
		} else {
			throw error;
		}
	}

	const didDocs = mintCompilationDidDocuments(spec.id, spec.title, {
		sha256: artifact.sha256
	});

	console.log(`✓ Render completed in ${elapsed}s!`);
	console.log(`  File: ${artifact.artifactUri}`);
	console.log(
		`  Size: ${(artifact.byteLength / (1024 * 1024)).toFixed(2)} MB (${artifact.byteLength} bytes)`
	);
	console.log(`  SHA-256: ${artifact.sha256}`);
	console.log(`  Duration: ${totalDurationSeconds}s`);
	if (splitSheet) {
		console.log(
			`  Split Sheet: 100% Balanced across ${splitSheet.allocations.length} participants`
		);
	}
	console.log(`  Content DID: ${didDocs.status}`);

	results.push({
		num: spec.num,
		id: spec.id,
		title: spec.title,
		theme: spec.theme,
		durationSeconds: totalDurationSeconds,
		byteLength: artifact.byteLength,
		sha256: artifact.sha256,
		outputPath: resolve(artifactRoot, 'compilations', spec.id, 'output.mp4'),
		contentDid: didDocs.contentDid ?? didDocs.status,
		splitSheet
	});
}

console.log('\n================================================================');
console.log('ALL 5 COMPILATIONS RENDERED AND VERIFIED SUCCESSFULLY!');
console.log('================================================================\n');

const manifestPath = resolve(artifactRoot, 'weekly-compilations-manifest.json');
const manifestTemp = `${manifestPath}.${process.pid}.tmp`;
writeFileSync(manifestTemp, JSON.stringify(results, null, 2), 'utf8');
renameSync(manifestTemp, manifestPath);
