// SPDX-License-Identifier: MIT
import { redirect } from '@sveltejs/kit';
import type { ShowrunnerStation } from '$lib/components/studio/ShowrunnerMediaStudio.svelte';
export function stationRedirect(station: ShowrunnerStation, tab?: string) {
	return ({ url }: { url: URL }): never => {
		const params = new URLSearchParams(url.searchParams);
		params.set('station', station);
		if (tab) params.set('tab', tab);
		redirect(307, '/?' + params.toString());
	};
}
