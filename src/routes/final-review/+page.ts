// SPDX-License-Identifier: MIT
import { stationRedirect } from '$lib/studio/legacy-route';
import type { PageLoad } from './$types';
export const load: PageLoad = stationRedirect('master', 'final-review');
