// SPDX-License-Identifier: MIT
import { env } from 'cloudflare:workers';

/** Selected only for a Cloudflare build; bindings never come from request input. */
export function readPlatformBindings(): App.Env {
	return env as App.Env;
}
