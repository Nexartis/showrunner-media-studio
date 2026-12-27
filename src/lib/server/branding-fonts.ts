// SPDX-License-Identifier: MIT
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	unlinkSync,
	writeFileSync
} from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { resolveDesktopIntakeRoot } from './local-showrunner-session';
import { workstationStateDir } from './working-storage-plan';

export interface BrandingFontEntry {
	id: string;
	name: string;
	fileName: string;
	filePath: string;
	format: 'ttf' | 'otf';
	source: 'custom' | 'bundled';
	sizeBytes: number;
	sha256: string;
	url: string;
}

interface FontConfigFile {
	activeFontId?: string;
	videoFonts?: Record<string, string>;
}

const DEFAULT_BUNDLED_FONT_FILE = 'poppins-500-normal.ttf';
export const DEFAULT_BRANDING_FONT_ID = `builtin:${DEFAULT_BUNDLED_FONT_FILE}`;

const CURATED_BUNDLED_FONTS: ReadonlyArray<{ fileName: string; name: string }> = [
	{ fileName: 'poppins-500-normal.ttf', name: 'Poppins Medium (Default)' },
	{ fileName: 'poppins-700-normal.ttf', name: 'Poppins Bold' },
	{ fileName: 'montserrat-700-normal.ttf', name: 'Montserrat Bold' },
	{ fileName: 'merriweather-700-normal.ttf', name: 'Merriweather Serif' },
	{ fileName: 'raleway-700-normal.ttf', name: 'Raleway Bold' },
	{ fileName: 'inter-700-normal.ttf', name: 'Inter Bold' },
	{ fileName: 'ibm-plex-sans-700-normal.ttf', name: 'IBM Plex Sans Bold' },
	{ fileName: 'lato-700-normal.ttf', name: 'Lato Bold' },
	{ fileName: 'roboto-700-normal.ttf', name: 'Roboto Bold' },
	{ fileName: 'nunito-sans-700-normal.ttf', name: 'Nunito Sans Bold' },
	{ fileName: 'open-sans-700-normal.ttf', name: 'Open Sans Bold' },
	{ fileName: 'source-sans-3-700-normal.ttf', name: 'Source Sans 3 Bold' }
];

const MAX_FONT_FILE_BYTES = 20 * 1024 * 1024; // 20 MiB per font
const MAX_ZIP_FONTS = 25;

export function customBrandingFontsDir(): string {
	const dir = join(workstationStateDir(resolveDesktopIntakeRoot()), 'fonts');
	mkdirSync(dir, { recursive: true });
	return dir;
}

function fontConfigPath(): string {
	return join(workstationStateDir(resolveDesktopIntakeRoot()), 'branding-font-config.json');
}

function resolveBundledFontsDir(): string {
	const envDir = process.env.MEDIA_STUDIO_FONT_DIR?.trim();
	const runtimeRoot = process.env.MEDIA_STUDIO_RUNTIME_ROOT?.trim();
	const candidates = [
		...(envDir ? [resolve(envDir)] : []),
		...(runtimeRoot ? [resolve(runtimeRoot, 'build', 'client', 'fonts')] : []),
		...(runtimeRoot ? [resolve(runtimeRoot, 'static', 'fonts')] : []),
		resolve(process.cwd(), 'static', 'fonts')
	];
	for (const candidate of candidates) {
		if (existsSync(candidate)) return candidate;
	}
	return resolve(process.cwd(), 'static', 'fonts');
}

function fileSha256(filePath: string): string {
	return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

export function humanizeFontName(fileName: string): string {
	const stem = fileName.replace(/\.(?:ttf|otf)$/iu, '');
	return stem
		.replace(/[_-]+/g, ' ')
		.replace(/([a-z])([A-Z])/g, '$1 $2')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function sanitizeFontFileName(rawName: string): string {
	const base = basename(rawName).trim();
	const ext = extname(base).toLowerCase();
	if (ext !== '.ttf' && ext !== '.otf') return '';
	const stem = base
		.slice(0, -ext.length)
		.replace(/[^A-Za-z0-9._ -]+/g, '-')
		.replace(/\s+/g, '-')
		.replace(/-+/g, '-')
		.replace(/^[.-]+|[.-]+$/g, '')
		.slice(0, 80);
	if (!stem) return '';
	return `${stem}${ext}`;
}

export function isValidFontBytes(bytes: Buffer): boolean {
	if (bytes.byteLength < 16 || bytes.byteLength > MAX_FONT_FILE_BYTES) return false;
	const sig = bytes.subarray(0, 4);
	// TrueType (00 01 00 00), Apple TrueType ('true'), OpenType ('OTTO'), TrueType Collection ('ttcf')
	const isSfnt = sig[0] === 0x00 && sig[1] === 0x01 && sig[2] === 0x00 && sig[3] === 0x00;
	const ascii = sig.toString('ascii');
	return isSfnt || ascii === 'OTTO' || ascii === 'true' || ascii === 'ttcf';
}

function readFontConfigFile(): FontConfigFile {
	const cfgPath = fontConfigPath();
	if (!existsSync(cfgPath)) return {};
	try {
		const parsed = JSON.parse(readFileSync(cfgPath, 'utf8')) as FontConfigFile;
		return parsed && typeof parsed === 'object' ? parsed : {};
	} catch {
		return {};
	}
}

function writeFontConfigFile(cfg: FontConfigFile): void {
	const cfgPath = fontConfigPath();
	mkdirSync(workstationStateDir(resolveDesktopIntakeRoot()), { recursive: true });
	writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
}

export function readActiveBrandingFontId(): string {
	const parsed = readFontConfigFile();
	if (typeof parsed.activeFontId === 'string' && parsed.activeFontId.trim()) {
		return parsed.activeFontId.trim();
	}
	return DEFAULT_BRANDING_FONT_ID;
}

export function setActiveBrandingFontId(fontId: string): BrandingFontEntry | null {
	const fonts = listBrandingFonts();
	const match = fonts.find((f) => f.id === fontId);
	if (!match) return null;
	const cfg = readFontConfigFile();
	writeFontConfigFile({ ...cfg, activeFontId: match.id });
	return match;
}

export function readVideoBrandingFonts(): Record<string, string> {
	const cfg = readFontConfigFile();
	return cfg.videoFonts && typeof cfg.videoFonts === 'object' ? { ...cfg.videoFonts } : {};
}

export function setVideoBrandingFonts(sourceShas: readonly string[], fontId: string): void {
	if (sourceShas.length === 0) return;
	const cfg = readFontConfigFile();
	const videoFonts: Record<string, string> =
		cfg.videoFonts && typeof cfg.videoFonts === 'object' ? { ...cfg.videoFonts } : {};
	for (const sha of sourceShas) {
		videoFonts[sha] = fontId;
	}
	writeFontConfigFile({ ...cfg, videoFonts });
}

export function listBrandingFonts(): BrandingFontEntry[] {
	const entries: BrandingFontEntry[] = [];
	const customDir = customBrandingFontsDir();

	if (existsSync(customDir)) {
		const files = readdirSync(customDir)
			.filter((name) => /\.(?:ttf|otf)$/iu.test(name))
			.sort((a, b) => a.localeCompare(b));
		for (const fileName of files) {
			const filePath = join(customDir, fileName);
			try {
				const st = statSync(filePath);
				if (!st.isFile() || st.size === 0) continue;
				const format = extname(fileName).toLowerCase() === '.otf' ? 'otf' : 'ttf';
				const id = `custom:${fileName}`;
				entries.push({
					id,
					name: humanizeFontName(fileName),
					fileName,
					filePath,
					format,
					source: 'custom',
					sizeBytes: st.size,
					sha256: fileSha256(filePath),
					url: `/api/local/branding/fonts?file=${encodeURIComponent(id)}`
				});
			} catch {
				// Skip unreadable entries
			}
		}
	}

	const bundledDir = resolveBundledFontsDir();
	for (const bundled of CURATED_BUNDLED_FONTS) {
		const filePath = join(bundledDir, bundled.fileName);
		if (!existsSync(filePath)) continue;
		try {
			const st = statSync(filePath);
			if (!st.isFile() || st.size === 0) continue;
			const id = `builtin:${bundled.fileName}`;
			entries.push({
				id,
				name: bundled.name,
				fileName: bundled.fileName,
				filePath,
				format: 'ttf',
				source: 'bundled',
				sizeBytes: st.size,
				sha256: fileSha256(filePath),
				url: `/api/local/branding/fonts?file=${encodeURIComponent(id)}`
			});
		} catch {
			// Skip unreadable entries
		}
	}

	return entries;
}

export function findBrandingFontById(fontId: string): BrandingFontEntry | null {
	return listBrandingFonts().find((f) => f.id === fontId) ?? null;
}

export function resolveActiveBrandingFont(): BrandingFontEntry | null {
	const fonts = listBrandingFonts();
	if (fonts.length === 0) return null;
	const activeId = readActiveBrandingFontId();
	return (
		fonts.find((f) => f.id === activeId) ??
		fonts.find((f) => f.id === DEFAULT_BRANDING_FONT_ID) ??
		fonts[0] ??
		null
	);
}

export function installBrandingFontUpload(
	originalFileName: string,
	bytes: Buffer
): { installed: BrandingFontEntry[]; skipped: string[] } {
	const customDir = customBrandingFontsDir();
	const ext = extname(originalFileName).toLowerCase();
	const installed: BrandingFontEntry[] = [];
	const skipped: string[] = [];

	const saveOne = (rawName: string, data: Buffer) => {
		const safeName = sanitizeFontFileName(rawName);
		if (!safeName) {
			skipped.push(`${rawName}: unsupported extension`);
			return;
		}
		if (!isValidFontBytes(data)) {
			skipped.push(`${rawName}: invalid TTF/OTF font header`);
			return;
		}
		const targetPath = join(customDir, safeName);
		writeFileSync(targetPath, data);
		const format = extname(safeName).toLowerCase() === '.otf' ? 'otf' : 'ttf';
		const id = `custom:${safeName}`;
		installed.push({
			id,
			name: humanizeFontName(safeName),
			fileName: safeName,
			filePath: targetPath,
			format,
			source: 'custom',
			sizeBytes: data.byteLength,
			sha256: createHash('sha256').update(data).digest('hex'),
			url: `/api/local/branding/fonts?file=${encodeURIComponent(id)}`
		});
	};

	if (ext === '.ttf' || ext === '.otf') {
		saveOne(originalFileName, bytes);
		return { installed, skipped };
	}

	if (ext === '.zip') {
		const tmpZip = join(
			customDir,
			`.upload-${Date.now()}-${Math.random().toString(36).slice(2)}.zip`
		);
		try {
			writeFileSync(tmpZip, bytes);
			const listOut = execFileSync('unzip', ['-Z1', tmpZip], {
				encoding: 'utf8',
				maxBuffer: 2 * 1024 * 1024
			});
			const members = listOut
				.split(/\r?\n/u)
				.map((line) => line.trim())
				.filter(
					(line) =>
						line &&
						!line.startsWith('__MACOSX/') &&
						!line.includes('/._') &&
						!basename(line).startsWith('._') &&
						/\.(?:ttf|otf)$/iu.test(line)
				)
				.slice(0, MAX_ZIP_FONTS);

			for (const member of members) {
				try {
					const extracted = execFileSync('unzip', ['-p', tmpZip, member], {
						maxBuffer: MAX_FONT_FILE_BYTES + 1024
					});
					saveOne(basename(member), Buffer.from(extracted));
				} catch {
					skipped.push(`${basename(member)}: could not extract from zip`);
				}
			}
			if (members.length === 0) {
				skipped.push(`${originalFileName}: no .ttf or .otf files found inside zip`);
			}
		} catch {
			skipped.push(`${originalFileName}: could not read zip archive`);
		} finally {
			try {
				rmSync(tmpZip, { force: true });
			} catch {
				// ignore
			}
		}
		return { installed, skipped };
	}

	skipped.push(`${originalFileName}: drop .ttf, .otf, or .zip font files`);
	return { installed, skipped };
}

export function deleteCustomBrandingFont(fontId: string): boolean {
	if (!fontId.startsWith('custom:')) return false;
	const match = findBrandingFontById(fontId);
	if (!match || match.source !== 'custom') return false;
	try {
		unlinkSync(match.filePath);
		if (readActiveBrandingFontId() === fontId) {
			setActiveBrandingFontId(DEFAULT_BRANDING_FONT_ID);
		}
		return true;
	} catch {
		return false;
	}
}
