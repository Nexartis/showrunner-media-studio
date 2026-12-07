// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import * as env from '$app/env/private';

/** The explicitly selected Node/Vite runtime owns its process environment. */
export function readPlatformBindings(): App.Env {
	return env as App.Env;
}
