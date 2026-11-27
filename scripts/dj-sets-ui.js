// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Shared browser contract for the DJ Sets editor and player.
(() => {
'use strict';
function pick(source, keyPath) {
	let cursor = source;
	for (const part of keyPath.split('.')) {
		if (cursor == null) return undefined;
		cursor = cursor[part];
	}
	return cursor === null || cursor === '' ? undefined : cursor;
}
function readTags(value) {
	if (Array.isArray(value)) return value.map(String).filter(Boolean);
	if (typeof value === 'string')
		return value
			.split(',')
			.map((tag) => tag.trim())
			.filter(Boolean);
	return [];
}
function readMeta(item) {
	const technical =
		item.technical ||
		pick(item, 'analysis.technical') ||
		pick(item, 'metadata.technical') ||
		{};
	const safetyRaw =
		item.safety ?? pick(item, 'analysis.safety') ?? pick(item, 'metadata.safety');
	const safety = typeof safetyRaw === 'string' ? { status: safetyRaw } : safetyRaw || {};
	const showrunner =
		item.showrunner || pick(item, 'metadata.showrunner') || pick(item, 'metadata') || {};
	const did = item.did || item.identity || pick(item, 'metadata.did') || {};
	const brandingRaw = item.branding ?? showrunner.branding;
	const branding =
		typeof brandingRaw === 'string' ? { labelName: brandingRaw } : brandingRaw || {};
	const loudnessRaw = item.loudness ?? technical.loudness ?? pick(item, 'analysis.loudness');
	const loudness =
		typeof loudnessRaw === 'number' ? { integratedLufs: loudnessRaw } : loudnessRaw || {};
	const audioObj = item.audio && typeof item.audio === 'object' ? item.audio : {};
	return {
		sha256: pick(item, 'sha256') ?? pick(technical, 'sha256'),
		width: pick(item, 'width') ?? pick(technical, 'width'),
		height: pick(item, 'height') ?? pick(technical, 'height'),
		fps: pick(item, 'fps') ?? pick(technical, 'fps'),
		hasAudio: pick(item, 'hasAudio') ?? pick(technical, 'hasAudio'),
		durationSeconds: Number(
			pick(technical, 'durationSeconds') ?? pick(item, 'durationSeconds') ?? 0
		),
		videoCodec: pick(item, 'videoCodec') ?? pick(technical, 'videoCodec'),
		audioCodec:
			pick(item, 'audioCodec') ??
			pick(technical, 'audioCodec') ??
			(typeof item.audio === 'string' ? item.audio : undefined) ??
			pick(audioObj, 'codec'),
		audioChannels:
			pick(item, 'audioChannels') ??
			pick(technical, 'audioChannels') ??
			pick(audioObj, 'channels'),
		sampleRate:
			pick(item, 'sampleRate') ??
			pick(technical, 'sampleRate') ??
			pick(audioObj, 'sampleRate'),
		loudnessIntegrated:
			pick(item, 'loudnessLufs') ??
			pick(loudness, 'integratedLufs') ??
			pick(loudness, 'lufs'),
		loudnessTruePeak: pick(loudness, 'truePeakDb') ?? pick(loudness, 'truePeak'),
		safetyStatus: safety.status ?? item.safetyStatus,
		safetyConfidence: safety.confidence,
		safetyProvider: safety.provider,
		safetyReasons: Array.isArray(safety.reasons)
			? safety.reasons
			: Array.isArray(item.reasons)
				? item.reasons
				: [],
		artist: pick(item, 'artist') ?? pick(showrunner, 'artist'),
		label:
			pick(item, 'label') ??
			pick(showrunner, 'label') ??
			branding.labelName ??
			pick(item, 'brandingLabel'),
		genre: pick(item, 'genre') ?? pick(showrunner, 'genre'),
		tags: readTags(pick(item, 'tags') ?? showrunner.tags),
		creatorDid:
			pick(item, 'creatorDid') ?? pick(did, 'creatorDid') ?? pick(showrunner, 'creatorDid'),
		contentDid: pick(item, 'contentDid') ?? pick(did, 'contentDid'),
		creatorName:
			pick(item, 'creatorName') ??
			pick(did, 'creatorName') ??
			pick(showrunner, 'creatorName'),
		title: pick(item, 'title') ?? pick(showrunner, 'title'),
		isrc: pick(item, 'isrc'),
		bpm: pick(item, 'bpm'),
		key: pick(item, 'key'),
		brandingLabel: branding.labelName ?? pick(item, 'brandingLabel'),
		brandingCatalog: branding.catalogNumber ?? pick(item, 'brandingCatalog'),
		brandingCredits: branding.creditsLine ?? pick(item, 'brandingCredits'),
		brandingStation: branding.stationName ?? pick(item, 'brandingStation')
	};
}
function needsReview(meta) {
	const missing = [];
	if (!meta.label) missing.push('label');
	if (!meta.brandingLabel) missing.push('branding');
	if (!meta.creatorDid) missing.push('creator DID');
	if (!meta.creatorName) missing.push('creator');
	return missing;
}
function safetyTone(value) {
	if (value === 'clear' || value === 'safe' || value === 'ok') return 'good';
	if (value === 'blocked' || value === 'unsafe') return 'bad';
	if (!value) return '';
	return 'warn';
}

const searches = new WeakMap();
function searchText(item, meta) {
  if (!searches.has(meta)) searches.set(meta, [
    item.name, meta.title, meta.artist, meta.label, meta.brandingLabel,
    meta.brandingStation, meta.genre, ...meta.tags, meta.creatorDid,
    meta.creatorName, meta.contentDid, meta.safetyStatus, meta.sha256
  ].filter(Boolean).join(' ').toLowerCase());
  return searches.get(meta);
}
function debounce(callback, delay = 120) {
  let timer;
  return (...args) => { clearTimeout(timer); timer = setTimeout(() => callback(...args), delay); };
}
function storage(kind, action, key, value) {
  try { return window[kind][action](key, value); }
  catch (error) {
    console.warn('Player preference storage unavailable', error);
    const status = document.getElementById('status');
    if (status) status.textContent = 'Preferences unavailable · changes stay in this tab';
    return null;
  }
}
function keyboardActivate(event) {
  if (event.target !== event.currentTarget || !['Enter', ' '].includes(event.key)) return;
  event.preventDefault();
  event.stopPropagation();
  event.currentTarget.click();
}
const PAGE_SIZE = 100;
function pager(root, count, page, onPage) {
  const pages = Math.max(1, Math.ceil(count / PAGE_SIZE));
  page = Math.min(Math.max(0, page), pages - 1);
  root.replaceChildren();
  root.hidden = count <= PAGE_SIZE;
  const label = document.createElement('span');
  label.textContent = `${count ? page * PAGE_SIZE + 1 : 0}–${Math.min(count, (page + 1) * PAGE_SIZE)} of ${count}`;
  root.append(label);
  for (const [text, delta] of [['Previous', -1], ['Next', 1]]) {
    const button = document.createElement('button');
    button.className = 'btn small';
    button.textContent = text;
    button.disabled = page + delta < 0 || page + delta >= pages;
    button.addEventListener('click', () => onPage(page + delta));
    root.append(button);
  }
  return page;
}
let dialogState = null;
function openDialog(root, initialFocus) {
  if (dialogState?.root !== root) {
    closeDialog();
    dialogState = { root, previous: document.activeElement };
  }
  root.inert = false;
  for (const node of document.querySelectorAll('body > .topbar, body > main')) node.inert = true;
  (initialFocus ?? root.querySelector('button, input, select, textarea, [tabindex]'))?.focus();
}
function closeDialog(root) {
  if (!dialogState || (root && dialogState.root !== root)) return;
  const { previous } = dialogState;
  dialogState = null;
  for (const node of document.querySelectorAll('body > .topbar, body > main')) node.inert = false;
  if (previous?.isConnected) previous.focus();
}
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Tab' || !dialogState) return;
  const focusable = [...dialogState.root.querySelectorAll('button, input, select, textarea, a[href], [tabindex="0"]')]
    .filter((node) => !node.disabled && !node.hidden && node.getClientRects().length);
  const first = focusable[0], last = focusable.at(-1);
  if (!first) return;
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
});
function syncTabs(root) {
  const tabs = [...root.querySelectorAll('[role="tab"]')];
  for (const tab of tabs) {
    tab.setAttribute('aria-selected', String(tab.classList.contains('on')));
    tab.tabIndex = tab.classList.contains('on') ? 0 : -1;
  }
}
document.querySelectorAll('[role="tablist"]').forEach((root) => {
  new MutationObserver(() => syncTabs(root)).observe(root, { subtree: true, attributes: true, attributeFilter: ['class'] });
  root.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const tabs = [...root.querySelectorAll('[role="tab"]')];
    const current = tabs.indexOf(document.activeElement);
    if (current < 0) return;
    event.preventDefault();
    event.stopPropagation();
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
      : (current + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    tabs[index].focus(); tabs[index].click();
  });
  syncTabs(root);
});
window.DjSetsUI = { readMeta, pick, readTags, needsReview, safetyTone, searchText, debounce, storage,
  keyboardActivate, PAGE_SIZE, pager, openDialog, closeDialog };
})();
