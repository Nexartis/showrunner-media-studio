// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Shared Svelte context connecting the app shell's global Co-Drive rail state
// into every station's unified single-row <WorkspaceHeader> without prop drilling.

import { getContext, setContext } from 'svelte';

export interface StudioShellHeaderContext {
	readonly codriveAvailable: boolean;
	readonly codriveOpen: boolean;
	readonly codriveAgentConnected: boolean;
	readonly codrivePendingPrompts: number;
	onToggleCodrive: () => void;
}

const STUDIO_SHELL_HEADER_KEY = Symbol('aimvs.studio.shell-header');

export function setStudioShellHeaderContext(ctx: StudioShellHeaderContext): void {
	setContext(STUDIO_SHELL_HEADER_KEY, ctx);
}

export function getStudioShellHeaderContext(): StudioShellHeaderContext | undefined {
	return getContext<StudioShellHeaderContext | undefined>(STUDIO_SHELL_HEADER_KEY);
}
