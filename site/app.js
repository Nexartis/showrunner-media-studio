// SPDX-License-Identifier: MIT
(() => {
	const STATIONS = {
		compiler: {
			src: './assets/screenshots/station-compiler.png',
			alt: 'Showrunner Media Studio Show Compiler and AI Bumper workspace with channel brief, candidate monitor, and $0 fixture mode',
			title: 'Show Compiler & AI Bumper Studio (Alt+3)',
			caption:
				'Unified media library, broadcast running-order timeline with 28 xfade visual transitions, and AI Bumper generator at 1080p.'
		},
		inbox: {
			src: './assets/screenshots/station-inbox.png',
			alt: 'Showrunner Media Studio Inbox & Sync workstation showing SHA-256 verified downloads, DID provenance, and Auto-Pilot status',
			title: 'Inbox & Sync (Alt+1)',
			caption:
				'Auto-Pilot intake monitor with resumable SHA-256 verified downloads, content provenance URIs, and local ingest controls.'
		},
		branding: {
			src: './assets/screenshots/station-branding.png',
			alt: 'Showrunner Media Studio Brand & Label station showing Channel 2 live preview transport and creator attribution fields',
			title: 'Brand & Label (Alt+2)',
			caption:
				'Frame-accurate FFmpeg overlay branding, social handle verification, premiere tagging, and EBU R128 loudness prep.'
		},
		master: {
			src: './assets/screenshots/station-master.png',
			alt: 'Showrunner Media Studio Master & Deliver station showing compilation split allocation locked until authoritative DID bindings resolve',
			title: 'Master & Deliver (Alt+4)',
			caption:
				'Dual-check final QC, 24/7 HLS Show Wheel publishing via RIC Gateway, and fail-closed 10,000-bps split sheet allocation.'
		},
		settings: {
			src: './assets/screenshots/station-settings.png',
			alt: 'Showrunner Media Studio Agent OS & Live MCP Control Plane panel showing 96 registered studio tools and Co-Drive status',
			title: 'Agent OS & Live MCP (Alt+6)',
			caption:
				'Streamable HTTP MCP server exposing 96 Agent OS tools (plus 76 stdio tools) with OAuth 2.1 scopes and instant human Take-the-Wheel abort.'
		}
	};

	const stationTabs = Array.from(document.querySelectorAll('[data-station]'));
	const explorerImg = document.getElementById('explorer-img');
	const explorerDesc = document.getElementById('explorer-desc');
	const explorerZoomBtn = document.getElementById('explorer-zoom-btn');

	function selectStation(id, focusTab) {
		const meta = STATIONS[id];
		if (!meta || !explorerImg || !explorerDesc || !explorerZoomBtn) return;

		stationTabs.forEach((btn) => {
			const active = btn.dataset.station === id;
			btn.setAttribute('aria-selected', active ? 'true' : 'false');
			btn.setAttribute('tabindex', active ? '0' : '-1');
			if (active && focusTab) btn.focus();
		});

		explorerImg.src = meta.src;
		explorerImg.alt = meta.alt;
		explorerDesc.textContent = meta.caption;
		explorerZoomBtn.dataset.lightboxStation = id;
	}

	function bindTabKeyboardNav(tabs, onSelect) {
		tabs.forEach((tab, index) => {
			tab.addEventListener('keydown', (e) => {
				let next = -1;
				if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
					next = (index + 1) % tabs.length;
				} else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
					next = (index - 1 + tabs.length) % tabs.length;
				} else if (e.key === 'Home') {
					next = 0;
				} else if (e.key === 'End') {
					next = tabs.length - 1;
				}
				if (next >= 0) {
					e.preventDefault();
					onSelect(tabs[next], true);
				}
			});
		});
	}

	stationTabs.forEach((tab) => {
		tab.addEventListener('click', () => {
			if (tab.dataset.station) selectStation(tab.dataset.station, false);
		});
	});
	bindTabKeyboardNav(stationTabs, (tab, focusTab) => {
		if (tab.dataset.station) selectStation(tab.dataset.station, focusTab);
	});

	function bindPanelTabs(tabAttr, panelAttr) {
		const tabs = Array.from(document.querySelectorAll(`[${tabAttr}]`));
		const panels = Array.from(document.querySelectorAll(`[${panelAttr}]`));
		if (!tabs.length) return;

		function activate(tab, focusTab) {
			const key = tab.getAttribute(tabAttr);
			tabs.forEach((t) => {
				const selected = t.getAttribute(tabAttr) === key;
				t.setAttribute('aria-selected', selected ? 'true' : 'false');
				t.setAttribute('tabindex', selected ? '0' : '-1');
				if (selected && focusTab) t.focus();
			});
			panels.forEach((p) => {
				const match = p.getAttribute(panelAttr) === key;
				if (match) {
					p.removeAttribute('hidden');
				} else {
					p.setAttribute('hidden', '');
				}
			});
		}

		tabs.forEach((tab) => tab.addEventListener('click', () => activate(tab, false)));
		bindTabKeyboardNav(tabs, activate);
	}

	bindPanelTabs('data-os', 'data-os-panel');
	bindPanelTabs('data-wb', 'data-wb-panel');

	document.querySelectorAll('[data-copy]').forEach((btn) => {
		btn.addEventListener('click', async () => {
			const targetId = btn.getAttribute('data-copy');
			const codeEl = targetId ? document.getElementById(targetId) : null;
			if (!codeEl) return;
			const orig = btn.textContent;
			try {
				await navigator.clipboard.writeText(codeEl.textContent || '');
				btn.textContent = 'Copied';
			} catch {
				btn.textContent = 'Copy manually';
			}
			window.setTimeout(() => {
				btn.textContent = orig;
			}, 1600);
		});
	});

	// Accessible Lightbox (supports screenshots and hero reel modal)
	const lightbox = document.getElementById('lightbox');
	const lightboxTitle = document.getElementById('lightbox-title');
	const lightboxBody = document.getElementById('lightbox-body');
	const lightboxCaption = document.getElementById('lightbox-caption');
	const lightboxClose = document.querySelector('.lightbox-close');
	let lastFocus = null;

	function closeLightbox() {
		if (!lightbox || !lightboxBody) return;
		lightbox.setAttribute('hidden', '');
		lightboxBody.replaceChildren();
		document.body.style.overflow = '';
		if (lastFocus && typeof lastFocus.focus === 'function') {
			lastFocus.focus();
		}
		lastFocus = null;
	}

	function openStationLightbox(stationId) {
		const meta = STATIONS[stationId];
		if (!meta || !lightbox || !lightboxTitle || !lightboxBody || !lightboxCaption) return;
		lastFocus = document.activeElement;
		lightboxTitle.textContent = meta.title;
		const img = document.createElement('img');
		img.src = meta.src;
		img.alt = meta.alt;
		lightboxBody.replaceChildren(img);
		lightboxCaption.textContent = meta.caption;
		lightbox.removeAttribute('hidden');
		document.body.style.overflow = 'hidden';
		if (lightboxClose) lightboxClose.focus();
	}

	function openReelModal() {
		if (!lightbox || !lightboxTitle || !lightboxBody || !lightboxCaption) return;
		lastFocus = document.activeElement;
		lightboxTitle.textContent = 'Showrunner Cubi v2: Midnight Curator (48s)';
		const vid = document.createElement('video');
		vid.src = './assets/media/showrunner-overview.mp4';
		vid.poster = './assets/media/showrunner-overview-poster.webp';
		vid.controls = true;
		vid.autoplay = true;
		vid.playsInline = true;
		lightboxBody.replaceChildren(vid);
		lightboxCaption.textContent =
			'Full-audio walkthrough from verified creator intake and branding overlays to 24/7 broadcast show-wheel assembly.';
		lightbox.removeAttribute('hidden');
		document.body.style.overflow = 'hidden';
		if (lightboxClose) lightboxClose.focus();
	}

	if (explorerZoomBtn) {
		explorerZoomBtn.addEventListener('click', () => {
			openStationLightbox(explorerZoomBtn.dataset.lightboxStation || 'compiler');
		});
	}

	document.querySelectorAll('[data-open-reel]').forEach((btn) => {
		btn.addEventListener('click', openReelModal);
	});

	document.querySelectorAll('[data-close-lightbox]').forEach((el) => {
		el.addEventListener('click', closeLightbox);
	});

	document.addEventListener('keydown', (e) => {
		if (!lightbox || lightbox.hasAttribute('hidden')) return;
		if (e.key === 'Escape') {
			e.preventDefault();
			closeLightbox();
			return;
		}
		if (e.key === 'Tab') {
			const focusable = lightbox.querySelectorAll('button, a, [tabindex]:not([tabindex="-1"])');
			if (!focusable.length) return;
			const first = focusable[0];
			const last = focusable[focusable.length - 1];
			if (e.shiftKey && document.activeElement === first) {
				e.preventDefault();
				last.focus();
			} else if (!e.shiftKey && document.activeElement === last) {
				e.preventDefault();
				first.focus();
			}
		}
	});
})();
