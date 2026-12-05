// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

export const load: PageLoad = ({ url }) => {
	const params = new URLSearchParams(url.searchParams);
	params.set('station', 'master');
	params.set('tab', 'final-review');
	redirect(307, `/?${params.toString()}`);
};
