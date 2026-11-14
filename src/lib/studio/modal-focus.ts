// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
export function openModal(node: HTMLDialogElement): { destroy: () => void } {
	const previousFocus = document.activeElement;
	node.showModal();
	const containFocus = (event: KeyboardEvent): void => {
		if (event.key !== 'Tab') return;
		const controls = Array.from(
			node.querySelectorAll<HTMLElement>(
				'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]'
			)
		).filter((el) => el.getClientRects().length);
		const first = controls[0];
		const last = controls.at(-1);
		if (event.shiftKey && document.activeElement === first) {
			event.preventDefault();
			last?.focus();
		} else if (!event.shiftKey && document.activeElement === last) {
			event.preventDefault();
			first?.focus();
		}
	};
	node.addEventListener('keydown', containFocus);
	return {
		destroy: () => {
			node.removeEventListener('keydown', containFocus);
			node.close();
			if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
		}
	};
}
