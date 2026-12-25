// SPDX-License-Identifier: MIT
import { execSync, spawnSync } from 'node:child_process';
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const STATIC = path.join(ROOT, 'static');
const ASSETS = path.join(STATIC, 'assets');
const DESKTOP = path.join(ROOT, 'desktop');

const SOURCE_CHANNEL_LOGO = path.join(ASSETS, 'channel-logo.png');
const MASTER_ICON_1024 = path.join(ASSETS, 'app-icon-1024.png');
const OUT_ICNS = path.join(DESKTOP, 'AppIcon.icns');
const STATIC_ICNS = path.join(ASSETS, 'AppIcon.icns');

/**
 * Publish a generated binary atomically (NEE-P-ATOMIC): a killed build leaves
 * the previous icon in place, never a truncated PNG/ICO.
 */
async function toFileAtomic(pipeline, target) {
	const temp = `${target}.${process.pid}.tmp`;
	await pipeline.toFile(temp);
	renameSync(temp, target);
	return target;
}

function copyAtomic(source, target) {
	const temp = `${target}.${process.pid}.tmp`;
	copyFileSync(source, temp);
	renameSync(temp, target);
}

export async function generateMasterAppIcon(outputPath = MASTER_ICON_1024) {
	if (!existsSync(SOURCE_CHANNEL_LOGO)) {
		throw new Error(`source_logo_missing: ${SOURCE_CHANNEL_LOGO}`);
	}

	const size = 1024;
	const padding = 100;
	const squircleSize = size - padding * 2; // 824x824
	const radius = 185;

	// Precision Apple-standard squircle with broadcast obsidian & coral/violet rim
	const squircleSvg = Buffer.from(`
    <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <radialGradient id="studioGlow" cx="50%" cy="40%" r="60%">
          <stop offset="0%" stop-color="#241938" stop-opacity="0.9"/>
          <stop offset="60%" stop-color="#121018" stop-opacity="0.95"/>
          <stop offset="100%" stop-color="#09090b" stop-opacity="1"/>
        </radialGradient>
        <linearGradient id="rimGlow" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#ff582d" stop-opacity="0.8"/>
          <stop offset="35%" stop-color="#c4b5fd" stop-opacity="0.6"/>
          <stop offset="70%" stop-color="#8b5cf6" stop-opacity="0.5"/>
          <stop offset="100%" stop-color="#27272a" stop-opacity="0.9"/>
        </linearGradient>
        <linearGradient id="innerShine" x1="50%" y1="0%" x2="50%" y2="100%">
          <stop offset="0%" stop-color="#ffffff" stop-opacity="0.12"/>
          <stop offset="30%" stop-color="#ffffff" stop-opacity="0.02"/>
          <stop offset="100%" stop-color="#000000" stop-opacity="0.4"/>
        </linearGradient>
        <filter id="subtleDrop" x="-10%" y="-10%" width="120%" height="120%">
          <feDropShadow dx="0" dy="16" stdDeviation="24" flood-color="#000000" flood-opacity="0.65"/>
        </filter>
      </defs>
      <!-- Base macOS squircle container -->
      <rect x="${padding}" y="${padding}" width="${squircleSize}" height="${squircleSize}" rx="${radius}" ry="${radius}" fill="url(#studioGlow)" stroke="url(#rimGlow)" stroke-width="7" filter="url(#subtleDrop)"/>
      <rect x="${padding + 3}" y="${padding + 3}" width="${squircleSize - 6}" height="${squircleSize - 6}" rx="${radius - 2}" ry="${radius - 2}" fill="url(#innerShine)"/>
    </svg>
  `);

	// Scale the broadcast channel emblem to fit with optical balance inside the squircle
	const emblemSize = 580;
	const emblemBuffer = await sharp(SOURCE_CHANNEL_LOGO)
		.resize(emblemSize, emblemSize, {
			fit: 'contain',
			background: { r: 0, g: 0, b: 0, alpha: 0 }
		})
		.png()
		.toBuffer();

	// Composite the squircle with the emblem
	await toFileAtomic(
		sharp(squircleSvg)
			.composite([
				{
					input: emblemBuffer,
					top: Math.round((size - emblemSize) / 2),
					left: Math.round((size - emblemSize) / 2)
				}
			])
			.png({ compressionLevel: 9 }),
		outputPath
	);

	return outputPath;
}

export async function generateWebIcons(masterPng = MASTER_ICON_1024) {
	// 1. Favicon 48x48
	await toFileAtomic(
		sharp(masterPng).resize(48, 48, { fit: 'contain' }).png(),
		path.join(STATIC, 'favicon.png')
	);

	// 2. Favicon 32x32 & 16x16
	await toFileAtomic(
		sharp(masterPng).resize(32, 32, { fit: 'contain' }).png(),
		path.join(STATIC, 'favicon-32x32.png')
	);
	await toFileAtomic(
		sharp(masterPng).resize(16, 16, { fit: 'contain' }).png(),
		path.join(STATIC, 'favicon-16x16.png')
	);

	// 3. Apple Touch Icon 180x180 (Apple HIG: no alpha)
	await toFileAtomic(
		sharp(masterPng).resize(180, 180, { fit: 'cover' }).flatten({ background: '#09090b' }).png(),
		path.join(STATIC, 'apple-touch-icon.png')
	);
}

export async function generateMacOsIcns(masterPng = MASTER_ICON_1024) {
	const iconutilProbe = spawnSync('which', ['iconutil'], { stdio: 'ignore' });
	if (iconutilProbe.status !== 0) {
		console.warn('[build-icons] iconutil not available; skipping .icns compilation');
		return null;
	}

	const tmpDir = path.join(os.tmpdir(), `showrunner-iconset-${Date.now()}`);
	const iconsetDir = path.join(tmpDir, 'AppIcon.iconset');
	mkdirSync(iconsetDir, { recursive: true });

	const iconMap = [
		{ name: 'icon_16x16.png', size: 16 },
		{ name: 'icon_16x16@2x.png', size: 32 },
		{ name: 'icon_32x32.png', size: 32 },
		{ name: 'icon_32x32@2x.png', size: 64 },
		{ name: 'icon_128x128.png', size: 128 },
		{ name: 'icon_128x128@2x.png', size: 256 },
		{ name: 'icon_256x256.png', size: 256 },
		{ name: 'icon_256x256@2x.png', size: 512 },
		{ name: 'icon_512x512.png', size: 512 },
		{ name: 'icon_512x512@2x.png', size: 1024 }
	];

	try {
		for (const item of iconMap) {
			await sharp(masterPng)
				.resize(item.size, item.size)
				.png()
				.toFile(path.join(iconsetDir, item.name));
		}

		const tmpIcns = path.join(tmpDir, 'AppIcon.icns');
		execSync(`iconutil -c icns "${iconsetDir}" -o "${tmpIcns}"`, { stdio: 'pipe' });

		// Copy strictly to repo-local icon outputs; never mutate installed .app bundles
		// in /Applications or ~/Applications (which breaks codesign signatures).
		copyAtomic(tmpIcns, OUT_ICNS);
		copyAtomic(tmpIcns, STATIC_ICNS);
	} finally {
		rmSync(tmpDir, { recursive: true, force: true });
	}
	return OUT_ICNS;
}

export const LINUX_HICOLOR_SIZES = [48, 128, 256, 512, 1024];

export async function generateLinuxHicolorIcons(
	masterPng = MASTER_ICON_1024,
	hicolorRoot,
	slug = 'showrunner-mediastudio'
) {
	if (!hicolorRoot) {
		throw new Error('hicolorRoot is required for generateLinuxHicolorIcons');
	}
	const generated = [];
	for (const size of LINUX_HICOLOR_SIZES) {
		const dir = path.join(hicolorRoot, `${size}x${size}`, 'apps');
		mkdirSync(dir, { recursive: true });
		const out = path.join(dir, `${slug}.png`);
		await toFileAtomic(
			sharp(masterPng)
				.resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
				.png({ compressionLevel: 9 }),
			out
		);
		generated.push(out);
	}
	return generated;
}

export async function generateWindowsIco(masterPng = MASTER_ICON_1024) {
	// Standard Windows icon dimensions: 16, 24, 32, 48, 64, 128, 256
	const sizes = [16, 24, 32, 48, 64, 128, 256];
	const imageBuffers = [];

	for (const size of sizes) {
		const buf = await sharp(masterPng).resize(size, size, { fit: 'contain' }).png().toBuffer();
		imageBuffers.push({ size, buffer: buf });
	}

	// Calculate total file size and offsets
	// Header: 6 bytes
	// Directory: 16 bytes * sizes.length
	let currentOffset = 6 + 16 * sizes.length;
	const dirEntries = [];

	for (const item of imageBuffers) {
		const entry = Buffer.alloc(16);
		// width & height: 256 is represented as 0 in ICO format
		entry.writeUInt8(item.size === 256 ? 0 : item.size, 0);
		entry.writeUInt8(item.size === 256 ? 0 : item.size, 1);
		entry.writeUInt8(0, 2); // color count (0 = no color palette)
		entry.writeUInt8(0, 3); // reserved
		entry.writeUInt16LE(1, 4); // color planes
		entry.writeUInt16LE(32, 6); // bits per pixel
		entry.writeUInt32LE(item.buffer.length, 8); // image data size
		entry.writeUInt32LE(currentOffset, 12); // image data offset
		dirEntries.push(entry);
		currentOffset += item.buffer.length;
	}

	const header = Buffer.alloc(6);
	header.writeUInt16LE(0, 0); // reserved
	header.writeUInt16LE(1, 2); // image type (1 = icon)
	header.writeUInt16LE(sizes.length, 4); // number of images

	const icoBuffer = Buffer.concat([
		header,
		...dirEntries,
		...imageBuffers.map((item) => item.buffer)
	]);

	const outIcoDesktop = path.join(DESKTOP, 'AppIcon.ico');
	const outIcoAssets = path.join(ASSETS, 'AppIcon.ico');
	const outFaviconIco = path.join(STATIC, 'favicon.ico');

	mkdirSync(DESKTOP, { recursive: true });
	mkdirSync(ASSETS, { recursive: true });
	for (const target of [outIcoDesktop, outIcoAssets, outFaviconIco]) {
		const temp = `${target}.${process.pid}.tmp`;
		writeFileSync(temp, icoBuffer);
		renameSync(temp, target);
	}

	return outIcoDesktop;
}

async function main() {
	const args = process.argv.slice(2);
	const hicolorFlagIdx = args.indexOf('--linux-hicolor');
	const hicolorRoot = hicolorFlagIdx >= 0 ? args[hicolorFlagIdx + 1] : null;
	const slugFlagIdx = args.indexOf('--slug');
	const slug = (slugFlagIdx >= 0 && args[slugFlagIdx + 1]) || 'showrunner-mediastudio';

	if (hicolorRoot) {
		const master = existsSync(MASTER_ICON_1024)
			? MASTER_ICON_1024
			: await generateMasterAppIcon();
		const files = await generateLinuxHicolorIcons(master, hicolorRoot, slug);
		console.log(
			`✓ Linux hicolor icon set generated (${LINUX_HICOLOR_SIZES.join(', ')}): ${files.length} files in ${hicolorRoot}`
		);
		if (!args.includes('--all')) return;
	}

	console.log('=== Building Showrunner Media Studio Icons ===');
	console.log('Source mark:', SOURCE_CHANNEL_LOGO);

	const master = await generateMasterAppIcon();
	console.log('✓ Master 1024x1024 app icon:', master, `(${statSync(master).size} bytes)`);

	await generateWebIcons(master);
	console.log('✓ Web favicon & apple-touch-icon set generated');

	const icns = await generateMacOsIcns(master);
	if (icns) {
		console.log('✓ macOS native AppIcon.icns generated:', icns, `(${statSync(icns).size} bytes)`);
	}

	const ico = await generateWindowsIco(master);
	if (ico) {
		console.log(
			'✓ Windows / PC native AppIcon.ico generated:',
			ico,
			`(${statSync(ico).size} bytes)`
		);
	}

	console.log('=== Icon generation complete! ===');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	main().catch((err) => {
		console.error('build-icons failed:', err);
		process.exit(1);
	});
}
