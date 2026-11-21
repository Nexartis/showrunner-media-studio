// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// The app is checked without Worker DOM globals because it also builds for Node.
// Its build-selected Cloudflare seam reads only the existing app binding contract.
declare module 'cloudflare:workers' {
	export const env: App.Env;
}
