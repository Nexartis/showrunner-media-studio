// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
/**
 * The one `<dialog>` open/close action for the environment surface.
 *
 * Keeps the imperative `showModal()`/`close()` pair in sync with a reactive
 * `open` prop. On mount the dialog is closed and inert in SSR; the action only
 * runs in the browser. Focus restoration is the browser's own `close()`
 * behaviour, so no manual focus stack is kept.
 */
export function openModal(dialog: HTMLDialogElement, open: boolean) {
	let lastOpen = false;

	function apply(next: boolean): void {
		if (next === lastOpen) return;
		lastOpen = next;
		if (next) {
			if (!dialog.open) dialog.showModal();
			return;
		}
		if (dialog.open) dialog.close();
	}

	apply(open);

	return {
		update(next: boolean): void {
			apply(next);
		},
		destroy(): void {
			if (dialog.open) dialog.close();
		}
	};
}
