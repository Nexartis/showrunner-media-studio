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
	if (Array.isArray(value)) return value.filter((tag) => typeof tag === 'string').map((tag) => tag.trim()).filter(Boolean);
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
		description: pick(item, 'description') ?? pick(showrunner, 'description') ?? pick(item, 'analysis.summary'),
		tags: [...new Set([item.tags, showrunner.tags, pick(item, 'analysis.tags'), pick(item, 'analysis.audio.tags'),
			pick(item, 'analysis.visual.tags'), pick(item, 'metadata.tags')].flatMap(readTags))],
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

const normalizeSearch = (value) => String(value ?? '').normalize('NFKD').toLowerCase()
	.replace(/\p{M}/gu, '').replace(/[_-]+/gu, ' ');
function catalogTags(meta) {
	const values = [...meta.tags, meta.genre?.replace(/_/gu, ' '),
		meta.height ? meta.height + 'p' : null, meta.videoCodec?.toUpperCase(),
		meta.fps ? meta.fps + ' fps' : null, meta.hasAudio === true ? 'Has audio' : null];
	return [...new Map(values.filter(Boolean).map((value) => [normalizeSearch(value), value])).values()];
}
const searches = new WeakMap();
function searchText(item, meta) {
  if (!searches.has(meta)) searches.set(meta, [
    item.name, meta.title, meta.artist, meta.label, meta.brandingLabel,
    meta.brandingStation, meta.genre, ...catalogTags(meta), meta.creatorDid,
    meta.creatorName, meta.contentDid, meta.safetyStatus, meta.sha256, meta.description, meta.bpm, meta.key
  ].filter(Boolean).map(normalizeSearch).join(' '));
  return searches.get(meta);
}
function matchesMediaSearch(item, meta, query) {
	const searchable = searchText(item, meta);
	return normalizeSearch(query).trim().split(/\s+/u).every((term) => searchable.includes(term));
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
    const tabs = [...root.querySelectorAll('[role="tab"]:not([hidden]):not(:disabled)')];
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
function createReplacementPicker({ el, fmt, searchReplacementChoices }) {
	const pickerSearch = el('input', { type: 'search', autocomplete: 'off', 'aria-controls': 'replacement-results' });
	const pickerSource = el('select', { class: 'replacement-source', 'aria-label': 'Picker media library', hidden: true },
		el('option', { value: 'local' }, 'Local media'),
		el('option', { value: 'published' }, 'Published Showrunner'),
		el('option', { value: 'showrunner' }, 'Private Showrunner'),
		el('option', { value: 'cached' }, 'Cached Showrunner library'));
	const pickerKind = el('select', { class: 'replacement-kind', 'aria-label': 'Cue kind', hidden: true },
		el('option', { value: 'clip' }, 'Music video'),
		el('option', { value: 'bumper' }, 'Interlude bumper'),
		el('option', { value: 'opening' }, 'Opening'),
		el('option', { value: 'premiere' }, 'Premiere ident'),
		el('option', { value: 'signoff' }, 'Show sign-off'));
	const pickerResults = el('div', { id: 'replacement-results', class: 'replacement-results' });
	const pickerAnnounce = el('span', { class: 'replacement-announcement', role: 'status' });
	const pickerMenu = el('div', { id: 'replacement-menu', class: 'replacement-menu', popover: 'auto', role: 'dialog' },
		pickerSource, pickerKind, pickerSearch, pickerAnnounce, pickerResults);
	let picker = null;
	document.body.append(pickerMenu);
	const findPicker = (key) => key && document.querySelector(`[data-replacement-picker="${CSS.escape(key)}"]`);

	function positionPicker() {
		const anchor = picker.trigger.getBoundingClientRect();
		const width = pickerMenu.offsetWidth;
		const frame = window.frameElement?.getBoundingClientRect();
		const viewport = (frame ? window.parent : window).visualViewport;
		const viewportTop = viewport?.offsetTop ?? 0;
		const viewportBottom = viewportTop + (viewport?.height ?? (frame ? window.parent.innerHeight : innerHeight));
		const top = Math.max(12, viewportTop - (frame?.top ?? 0) + 12);
		const bottom = Math.min(innerHeight - 12, viewportBottom - (frame?.top ?? 0) - 12);
		const controls = 64 + (pickerKind.hidden ? 0 : 38) + (pickerSource.hidden ? 0 : 38);
		const above = anchor.top - top - 6;
		const below = bottom - anchor.bottom - 6;
		const flip = below < controls + 160 && above > below;
		const space = flip ? above : below;
		const useAvailableViewport = space < controls + 60;
		pickerMenu.style.left = `${Math.max(12, Math.min(anchor.right - width, innerWidth - width - 12))}px`;
		pickerMenu.style.setProperty('--results-height', `${Math.max(60, Math.min(320, (useAvailableViewport ? bottom - top : space) - controls))}px`);
		pickerMenu.style.top = useAvailableViewport ? `${top}px` : flip ? 'auto' : `${Math.max(top, anchor.bottom + 6)}px`;
		pickerMenu.style.bottom = flip && !useAvailableViewport ? `${Math.max(12, innerHeight - anchor.top + 6)}px` : 'auto';
	}

	function closePicker(restore = false) {
		if (!picker) return false;
		const trigger = picker.trigger;
		picker = null;
		trigger.setAttribute('aria-expanded', 'false');
		if (pickerMenu.matches(':popover-open')) pickerMenu.hidePopover();
		if (restore) trigger.focus({ preventScroll: true });
		return true;
	}

	function paintPickerResults(matches, notice = '') {
		pickerAnnounce.textContent = notice || `${matches.length} ${matches.length === 1 ? 'result' : 'results'}`;
		pickerResults.replaceChildren(...matches.map((choice) => el('button', {
			type: 'button', class: 'replacement-option', onclick: () => {
				const { select, kind } = picker;
				closePicker(true);
				select(choice, kind);
			}
		}, el('span', { class: 'replacement-name' }, choice.name,
			choice.artist ? el('span', { class: 'replacement-artist' }, choice.artist) : null),
		el('span', { class: 'replacement-detail' }, choice.durationSeconds ? fmt(choice.durationSeconds) : ''))));
		if (!matches.length && !notice) pickerResults.append(el('div', { class: 'replacement-empty' },
			pickerSearch.value.trim() ? 'No matching media' : 'No other media available'));
		pickerResults.scrollTop = 0;
	}

	const refreshCloud = debounce((active, version, q, source) => {
		const kind = active.kind ?? active.cloudKind;
		active.cloudSearch({ q, kind: kind === 'opening' || kind === 'signoff' ? 'bumper' : kind,
			cacheOnly: source === 'cached', published: source === 'published' }).then((result) => {
			if (picker !== active || active.version !== version) return;
			const caption = { cached: 'Cached Showrunner', published: 'Published Showrunner', live: 'Private Showrunner' }[result.source];
			paintPickerResults(result.items, result.notice ?? `${caption} · ${result.total} matches${result.nextOffset ? ' · Narrow your search for more specific results' : ''}`);
		}, (error) => {
			if (picker === active && active.version === version) paintPickerResults([], error.message);
		});
	}, 250);

	function renderPickerResults() {
		if (!picker) return;
		const version = ++picker.version;
		const source = pickerSource.value;
		if (source === 'local') {
			paintPickerResults(searchReplacementChoices(picker.choices, pickerSearch.value));
			return;
		}
		pickerResults.replaceChildren();
		pickerAnnounce.textContent = 'Searching Showrunner…';
		refreshCloud(picker, version, pickerSearch.value.trim(), source);
	}

	pickerMenu.addEventListener('beforetoggle', (event) => {
		if (event.newState === 'closed' && picker) {
			picker.trigger.setAttribute('aria-expanded', 'false');
			picker = null;
		}
	});
	pickerSearch.addEventListener('input', renderPickerResults);
	pickerSource.addEventListener('change', renderPickerResults);
	pickerKind.addEventListener('change', () => {
		if (!picker) return;
		picker.kind = pickerKind.value;
		pickerSource.hidden = !picker.cloudSearch || picker.kind === 'premiere';
		if (pickerSource.hidden) pickerSource.value = 'local';
		picker.choices = picker.getChoices(picker.kind) ?? [];
		renderPickerResults();
		positionPicker();
	});
	pickerMenu.addEventListener('keydown', (event) => {
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			closePicker(true);
			return;
		}
		if (event.target === pickerKind || event.target === pickerSource) return;
		const inSearch = event.target === pickerSearch;
		if (!(inSearch ? ['ArrowDown', 'ArrowUp'] : ['ArrowDown', 'ArrowUp', 'Home', 'End']).includes(event.key)) return;
		const results = [...pickerResults.querySelectorAll('button')];
		if (!results.length) return;
		event.preventDefault();
		const index = results.indexOf(event.target);
		const next = event.key === 'Home' ? results[0] : event.key === 'End' ? results.at(-1) :
			event.key === 'ArrowDown' ? results[Math.min(index + 1, results.length - 1)] :
			inSearch ? results.at(-1) : results[index - 1] ?? pickerSearch;
		next.focus();
	});
	const reposition = () => { if (picker) positionPicker(); };
	window.addEventListener('resize', reposition);
	if (window.frameElement) {
		window.parent.addEventListener('scroll', reposition, true);
		window.parent.visualViewport?.addEventListener('resize', reposition);
	}
	document.addEventListener('scroll', (event) => {
		if (picker && !pickerMenu.contains(event.target)) positionPicker();
	}, true);

	function pickerButton({ key, label, text, placeholder, initialKind, cloudSearch, cloudKind, getChoices, select }) {
		return el('button', {
			type: 'button', class: 'btn small replacement-trigger', 'data-replacement-picker': key,
			'aria-label': label, title: label, 'aria-haspopup': 'dialog', 'aria-expanded': 'false',
			'aria-controls': pickerMenu.id, popovertarget: pickerMenu.id, onclick: (event) => {
				event.preventDefault();
				event.stopPropagation();
				const trigger = event.currentTarget;
				const wasOpen = picker?.trigger === trigger;
				closePicker();
				if (wasOpen) return;
				const choices = getChoices(initialKind);
				if (!choices) return;
				(trigger.closest('#modal') ?? document.body).append(pickerMenu);
				picker = { trigger, choices, select, getChoices, kind: initialKind, cloudSearch, cloudKind, version: 0 };
				pickerSource.hidden = !cloudSearch || initialKind === 'premiere';
				pickerSource.value = 'local';
				pickerKind.hidden = !initialKind;
				if (initialKind) pickerKind.value = initialKind;
				trigger.setAttribute('aria-expanded', 'true');
				pickerMenu.setAttribute('aria-label', label);
				pickerSearch.setAttribute('aria-label', placeholder);
				pickerSearch.placeholder = placeholder;
				pickerSearch.value = '';
				renderPickerResults();
				pickerMenu.showPopover();
				positionPicker();
				pickerSearch.focus({ preventScroll: true });
			}
		}, `${text} ▾`);
	}
	function reanchorPicker() {
		if (!picker || picker.trigger.isConnected) return;
		const trigger = findPicker(picker.trigger.dataset.replacementPicker);
		if (!trigger) {
			closePicker();
			return;
		}
		picker.trigger = trigger;
		trigger.setAttribute('aria-expanded', 'true');
		positionPicker();
	}

	function releasePicker(container) {
		if (!container.contains(pickerMenu)) return;
		closePicker();
		document.body.append(pickerMenu);
	}

	return { pickerButton, findPicker, closePicker, reanchorPicker, releasePicker };
}
function programmingAuditContent({ el, title, revision, draft, info, issues }) {
	const rows = [
		...(info?.refusal ? [el('li', {}, info.refusal.message)] : []),
		...issues.map(({ message, code, severity }) => el('li', severity === 'warning' ? { class: 'sub warn' } : {}, message || code))
	];
	const deliveryRows = (info?.deliveryReadiness?.issues ?? [])
		.map(({ message, code }) => el('li', {}, message || code));
	return [
		el('p', { class: 'hint' }, `${title} · ${draft ? 'Draft against saved' : 'Saved'} revision ${revision}`),
		rows.length ? el('ul', { 'aria-label': 'Programming findings' }, ...rows) : el('p', {}, 'Programming checks passed for this compilation.'),
		deliveryRows.length ? el('section', {}, el('h3', {}, 'Before broadcaster delivery'),
			el('ul', { 'aria-label': 'Delivery findings' }, ...deliveryRows)) :
			info?.deliveryReadiness?.ok ? el('p', {}, 'Creator and content identity checks passed.') : null,
		el('p', {}, el('a', { href: '/api/programming-audit', target: '_blank', rel: 'noopener' }, 'Saved lineup source cuts and audit data'),
			' · ', el('a', { href: '/api/operator-actions', target: '_blank', rel: 'noopener' }, 'Agent action catalog'))
	];
}
window.DjSetsUI = { readMeta, pick, readTags, catalogTags, matchesMediaSearch, needsReview, safetyTone, searchText, debounce, storage,
  keyboardActivate, PAGE_SIZE, pager, openDialog, closeDialog, createReplacementPicker, programmingAuditContent };
})();
