// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, type Stats } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';

import { FONT_FAMILIES } from '../../finishing/font-catalog.ts';

const INTER_REGULAR_SHA256 = 'ab3e34ebd21c8f3c11a8d10945e881495a1914d37654c59e70a718b4864f2234';
const INTER_BOLD_SHA256 = '6a2cf4109b855d6311e2ac28e01029f66246c2d8e03f7df214fab2ebdaf6f9b4';

/**
 * Digest of every packaged editor face, keyed by `fontStyleId`
 * (`{catalog-id}-{400|700}-{normal|italic}`). The two Inter roman faces reuse
 * the pinned constants above so there is a single source of truth.
 */
const PACKAGED_FONT_SHA256: Readonly<Record<string, string>> = Object.freeze({
	'roboto-400-normal': '2f9021e3bc48246c3dfb0871a533079fc1f493b9d789c6870da7769b6ac91247',
	'roboto-400-italic': '3a79336f312991dd3a9a35b9754fd798e30ef598f1f3f28549f77fa83bc88e7e',
	'roboto-700-normal': '15d4501f8ba066b90e06de55657a6366871af60172f4118ff7d364e7cd801984',
	'roboto-700-italic': '14cb5d40b808e0b29cf36ecf1cbb4678c150a00eba75734681c6d12a7dc6052b',
	'open-sans-400-normal': '50a278f84f6933449ad932a594d729e684743c70d400c2fa1042eefe2ac00b3b',
	'open-sans-400-italic': 'effaa2261d38e97ab4d57a7f9b8d5b945a4149e08be4a00c74f6ae8d5dc59ff8',
	'open-sans-700-normal': '90853941bf44eec015513a70bb26dfab0db36b21b69c11f65498c32b091ea72f',
	'open-sans-700-italic': 'e302bb7f760160e53bc4dacc8eadf0c669b21bf8fc2874c067970a8687b63aa3',
	'lato-400-normal': 'd636e4683231f931eda222d588e944d082bfd3bdba02f928bee461c0f185b251',
	'lato-400-italic': 'e399c44efe1387100531d26c7e4800c5d12251b890d6654a3098c7c679cb1786',
	'lato-700-normal': '8a0aace75d33794eece4b28187bfc1df0bbd2888b5d8a56e01788c8d65d16be1',
	'lato-700-italic': '62c1b7f0d2e74b45960154c3520efc337b553db0961bfdc950d5618334596cc8',
	'montserrat-400-normal': 'efb80df8bc301bd036a0c13b06bd9e590d85b7a85b5f91561fc85ac79f7316fe',
	'montserrat-400-italic': '7d40309cc331b393640eba826308c3158f5ba7dc65359f1f1ba5cc0b267b5c58',
	'montserrat-700-normal': '24a50f801e7c09d521347e5ac47d9e5b5684510d08f8ad444b9444461abbba64',
	'montserrat-700-italic': 'b960e2f625285a2ac23ba55eb5b15d9aa3da324f58f0eeda06fb61a6f5b14562',
	'poppins-400-normal': '7e65201e9b79159e2300267cc885e16c8dcef2424cdfa09a29bfb0980a94a7ba',
	'poppins-400-italic': '4fa76ae75b40f926420514044722cb97f32186cafd3b38263cc34dad7174d46d',
	'poppins-700-normal': '983676516167748b74de6f4771fb384c664fd913acb8b471122ecacf5da5ea6c',
	'poppins-700-italic': '3572ac8116a0ac7317d342262b29937bcbaf94d8f03f90df6fe666fa7e2fb43a',
	'inter-400-normal': INTER_REGULAR_SHA256,
	'inter-400-italic': '4b378a6132ea73b55291c19bdabe226efdfb13a955a041560ae21e503f688e72',
	'inter-700-normal': INTER_BOLD_SHA256,
	'inter-700-italic': 'dcfee116153dab3f3c558f307d2b69d18ef5647fb092f93d14e9f84732a841b5',
	'noto-sans-400-normal': '10317603223d4912b6ddafdd609f814e1837c859686088455ba2b2b8d976795d',
	'noto-sans-400-italic': '8a7515e8e9d42a32733e73b2690c6a3f31e56b357dbbbf4a65257cf4da245cdd',
	'noto-sans-700-normal': '4872f4e651d33acfc0f11387048e1ae512fb4ce01253d3993b5bbb4900d2d344',
	'noto-sans-700-italic': '80b32ab50f6f3485863783f592d6e133755cc8caff5ccaad87ebd360e65d6884',
	'raleway-400-normal': 'acaa2c48982d50245f22fc88345ee82911ccd457e2eb31ee9242b2c218447d2f',
	'raleway-400-italic': '516ef06d903aec29ababd5f093c458cc0332a0e8b6f5a8527cbccdd432897e32',
	'raleway-700-normal': '9a9e541bf8df4b7d032648aba2bcd1a390c214943603af6a207941f0393df1e8',
	'raleway-700-italic': '322f55292bfac7d6fb5a1e4cadc085e4c21e67e4f7e8299aa0c4958859adc3af',
	'source-sans-3-400-normal': '94937f7923a936cf09967c04d28e80fae849a4aa9c0f5172ec0a5cd440b81890',
	'source-sans-3-400-italic': '9a86fc82a5cca218daef87e6ae461c7601c7881b4a197bc404d92e89f75c794c',
	'source-sans-3-700-normal': 'c16b160fc096bfe414001b7f3c55a9e26fa431480e1de44e6268757245bf9556',
	'source-sans-3-700-italic': '27240ccb776b29572485a7a44afe3658906136ea1f8aff171005dbe115fe0dc7',
	'nunito-sans-400-normal': 'b5252129c1be96fe0104836f5c9d4daa812e0d4bcc95320470be74c22e890d3f',
	'nunito-sans-400-italic': 'a9f27e20f3b9f69b919e5e35fad453b9e873214c56b76b3aabf49c0a7d4685d3',
	'nunito-sans-700-normal': '9bcd658e759572a4b8d14f126216062201dc8bdfbcb23d679ec71e11cab333d7',
	'nunito-sans-700-italic': 'd15da2d5b71029f865bb1d9f355c3efa3964803d01eec728d6ace64465fc7065',
	'ibm-plex-sans-400-normal': 'd13fbeb94e75039ee3d1b03330cbc804ede03b2159b190e6d63eb9917a56e5ab',
	'ibm-plex-sans-400-italic': 'b0bc0d69e8f606ea6f10fea966fa40143a0ca1ea496237a91a53510be517c888',
	'ibm-plex-sans-700-normal': 'bcbdbae090f998de768a059409d8a72b28eccb91532e2c50fb3274de55876afe',
	'ibm-plex-sans-700-italic': '3cac646a8bb97c36a59a3ebdd0a339cb7800473011490ea2a4f5aa6c634233e7',
	'merriweather-400-normal': '2bd17773fe55c81e056d0303ceca785ce812e3c565b0eb3c29f2514aa531d7cf',
	'merriweather-400-italic': '5ef47db47daff6f941fface6d1f4168d8960865f694d18c8321b24898b27dbb7',
	'merriweather-700-normal': '7bb0ca60a1a6854397b958b3793d16aee527ac822e8e87bdba4a468b88a62ba8',
	'merriweather-700-italic': '26120a91862000e9364893d7dce6e66238f45b3d1176f2de60fc686cc2828590'
});

export interface PackagedFontAssets {
	fontFiles: Readonly<Record<string, string>>;
	captionsFontFile: string;
	captionsFontFamily: string;
}

function statPackagedFont(fileName: string, lexicalPath: string): Stats {
	try {
		return lstatSync(lexicalPath);
	} catch {
		throw new Error(`packaged_font_invalid:${fileName}`);
	}
}

function verifiedFont(root: string, fileName: string, expectedSha256: string): string {
	const lexicalPath = resolve(root, fileName);
	const info = statPackagedFont(fileName, lexicalPath);
	if (!info.isFile() || info.isSymbolicLink()) throw new Error(`packaged_font_invalid:${fileName}`);
	const path = realpathSync(lexicalPath);
	const sha256 = createHash('sha256').update(readFileSync(path)).digest('hex');
	if (sha256 !== expectedSha256) throw new Error(`packaged_font_digest_mismatch:${fileName}`);
	return path;
}

function packagedFontDigest(styleId: string): string {
	const sha256 = PACKAGED_FONT_SHA256[styleId];
	if (sha256 === undefined) throw new Error(`packaged_font_invalid:${styleId}.ttf`);
	return sha256;
}

/**
 * Load every packaged editor face, digest-pinned, keyed by the catalog label so
 * the renderer can resolve `Label`, `Label:400`, `Label:700`, `Label:400:italic`
 * and `Label:700:italic`. A missing file or a digest drift refuses by name; there
 * is no readdir sweep and no machine-font fallback. `Noto Sans Thai` stays out
 * of `fontFiles` — it is the multilingual fallback, not a 13th editor family.
 */
export function loadPackagedFontAssets(fontRoot: string): PackagedFontAssets {
	const fontFiles: Record<string, string> = {};
	for (const family of FONT_FAMILIES) {
		const regular = verifiedFont(
			fontRoot,
			`${family.id}-400-normal.ttf`,
			packagedFontDigest(`${family.id}-400-normal`)
		);
		const bold = verifiedFont(
			fontRoot,
			`${family.id}-700-normal.ttf`,
			packagedFontDigest(`${family.id}-700-normal`)
		);
		const regularItalic = verifiedFont(
			fontRoot,
			`${family.id}-400-italic.ttf`,
			packagedFontDigest(`${family.id}-400-italic`)
		);
		const boldItalic = verifiedFont(
			fontRoot,
			`${family.id}-700-italic.ttf`,
			packagedFontDigest(`${family.id}-700-italic`)
		);
		fontFiles[family.label] = regular;
		fontFiles[`${family.label}:400`] = regular;
		fontFiles[`${family.label}:700`] = bold;
		fontFiles[`${family.label}:400:italic`] = regularItalic;
		fontFiles[`${family.label}:700:italic`] = boldItalic;
	}

	const captionsFontFile = fontFiles['Inter:400'];
	if (captionsFontFile === undefined) throw new Error('packaged_font_invalid:inter-400-normal.ttf');

	return {
		fontFiles: Object.freeze(fontFiles),
		captionsFontFile,
		captionsFontFamily: 'Inter'
	};
}

/**
 * Verify an Inter bold label face (the same pinned bytes the finishing path
 * loads) against the shared digest before any consumer binds it. Refuses a
 * swapped, symlinked, or non-file font so a replaced font can never silently
 * change a labelled artifact.
 */
export function verifyPackagedBoldFont(filePath: string): string {
	const absolute = resolve(filePath);
	return verifiedFont(dirname(absolute), basename(absolute), INTER_BOLD_SHA256);
}
