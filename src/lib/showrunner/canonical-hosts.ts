// SPDX-License-Identifier: MIT
/**
 * Canonical OCME Broadcast Network Showrunner & Broadcaster host registry.
 *
 * Single source of truth shared between server SSRF/pairing allowlists and the
 * client pairing confirmation modal so the 10-channel network never drifts
 * between server and UI.
 */

export const SOUNDROOM_SHOWRUNNER_HOST = 'upload.thesoundroom.link';

/** Canonical 10-channel OCME Broadcaster apex hostnames (live 2026-12-14). */
export const CANONICAL_BROADCASTER_HOSTS: readonly string[] = [
	'musicvideochannel.ai', // CH 01 · The AI Music and Video Channel
	'dirtsurfsnow.com', // CH 02 · Action! Dirt, Surf, Snow
	'livewellchannel.com', // CH 03 · The Live Well Channel
	'thesoundroom.link', // CH 04 · The Sound Room
	'solunaria.link', // CH 05 · The Deep Archive
	'desertshack.link', // CH 06 · Desert Shack
	'eacc.tv', // CH 07 · E/ACC TV
	'ensenadabeach.link', // CH 08 · Ensenada Beach
	'broadcastcubi.link', // CH 09 · Broadcast Cubi Showcase
	'eacctv.com' // CH 10 · Channel 10
] as const;

const CANONICAL_BROADCASTER_HOST_SET = new Set<string>(CANONICAL_BROADCASTER_HOSTS);

/** Authoritative production OCME Showrunner v2 fleet hostnames. */
export const CANONICAL_PROD_SHOWRUNNER_HOSTS: readonly string[] = [
	// CH 01 · The AI Music and Video Channel
	'musicvideoshow.ai',
	'www.musicvideoshow.ai',
	'musicvideoshow.link',
	// CH 02 · Action! Dirt, Surf, Snow
	'surfingvideos.link',
	'redrocksrule.link',
	'popfilms.link',
	'mythosengine.link',
	'boutscout.link',
	// CH 04 · The Sound Room (Topology Pattern B)
	SOUNDROOM_SHOWRUNNER_HOST,
	// CH 05 · The Deep Archive
	'spacetimeengine.link',
	// CH 06 · Desert Shack
	'captainbrak.link',
	// CH 07 · E/ACC TV
	'futureshow.link',
	// CH 09 · Broadcast Cubi Showcase flagship template
	'showrunner.link',
	// Active OCME Showrunner v2 network tenants
	'1900creaturesofthenight.link',
	'aimvsthedrop.link',
	'alchemystream.link',
	'centerstageai.link',
	'cybermetalmondays.link',
	'djmixtapes.link',
	'dropasignal.link',
	'jonpowers.link',
	'maimgarnier-show.link',
	'nimentrix-show.link',
	'stoopidpresents.link',
	'therobo42.link'
] as const;

const CANONICAL_PROD_SHOWRUNNER_HOST_SET = new Set<string>(CANONICAL_PROD_SHOWRUNNER_HOSTS);

/** Exact HTTPS origins for server-side SSRF plane allowlists (`PLANE_ORIGINS.prod`). */
export const CANONICAL_PROD_SHOWRUNNER_ORIGINS: readonly string[] =
	CANONICAL_PROD_SHOWRUNNER_HOSTS.map((host) => `https://${host}`);

/**
 * Companion broadcaster origin per known OCME Showrunner host.
 * Topology Pattern B hosts (`upload.<broadcaster-apex>`) also map automatically
 * to `https://<broadcaster-apex>`.
 */
const COMPANION_CHANNEL_BY_SHOWRUNNER_HOST: Readonly<Record<string, string>> = {
	'musicvideoshow.ai': 'https://musicvideochannel.ai',
	'www.musicvideoshow.ai': 'https://musicvideochannel.ai',
	'musicvideoshow.link': 'https://musicvideochannel.ai',
	'surfingvideos.link': 'https://dirtsurfsnow.com',
	'redrocksrule.link': 'https://dirtsurfsnow.com',
	'popfilms.link': 'https://dirtsurfsnow.com',
	'mythosengine.link': 'https://dirtsurfsnow.com',
	'boutscout.link': 'https://dirtsurfsnow.com',
	[SOUNDROOM_SHOWRUNNER_HOST]: 'https://thesoundroom.link',
	'spacetimeengine.link': 'https://solunaria.link',
	'captainbrak.link': 'https://desertshack.link',
	'futureshow.link': 'https://eacc.tv',
	'showrunner.link': 'https://broadcastcubi.link'
};

/**
 * True when `rawUrl` points to a canonical OCME Showrunner origin (loopback dev,
 * flagship domains, official 10-channel Showrunner fleet hosts, or Topology
 * Pattern B `upload.<broadcaster-apex>` hosts).
 */
export function isCanonicalShowrunnerHost(rawUrl: string): boolean {
	try {
		const parsed = new URL(rawUrl);
		const host = parsed.hostname.toLowerCase();
		if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') {
			return parsed.protocol === 'http:' || parsed.protocol === 'https:';
		}
		if (parsed.protocol !== 'https:') return false;
		if (CANONICAL_PROD_SHOWRUNNER_HOST_SET.has(host)) return true;
		if (
			host.endsWith('.musicvideoshow.ai') ||
			host.endsWith('.showrunner.link') ||
			host.endsWith('.theric.link')
		) {
			return true;
		}
		if (host.startsWith('upload.')) {
			const apex = host.slice('upload.'.length);
			if (CANONICAL_BROADCASTER_HOST_SET.has(apex)) return true;
		}
		return false;
	} catch {
		return false;
	}
}

/**
 * Resolve the default companion Broadcaster channel origin for a known OCME
 * Showrunner URL, returning `''` for unknown or invalid hosts.
 */
export function resolveCompanionChannelOrigin(showrunnerBaseUrl: string): string {
	const trimmed = showrunnerBaseUrl.trim();
	if (!trimmed) return '';
	try {
		const host = new URL(trimmed).hostname.toLowerCase();
		if (host === 'dev.musicvideoshow.ai' || (host.startsWith('dev.') && host.endsWith('.musicvideoshow.ai'))) {
			return 'https://dev.musicvideochannel.ai';
		}
		if (host === 'musicvideoshow.ai' || host.endsWith('.musicvideoshow.ai')) {
			return 'https://musicvideochannel.ai';
		}
		const mapped = COMPANION_CHANNEL_BY_SHOWRUNNER_HOST[host];
		if (mapped) return mapped;
		if (host.startsWith('upload.')) {
			const apex = host.slice('upload.'.length);
			if (CANONICAL_BROADCASTER_HOST_SET.has(apex)) {
				return `https://${apex}`;
			}
		}
	} catch {
		return '';
	}
	return '';
}
