// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { existsSync, readFileSync } from 'node:fs';
import type { ShowrunnerContentItem } from '$lib/showrunner/contracts';

export interface LiveCommandResult {
	source: 'live' | 'preview';
	items: ShowrunnerContentItem[];
	code?:
		| 'showrunner_auth_required'
		| 'showrunner_state_unreadable'
		| 'showrunner_unreachable'
		| 'showrunner_response_invalid';
	message?: string;
	checkedAt: string;
	teamPreview: boolean;
}

interface LiveContent {
	did?: string;
	title?: string;
	creatorName?: string;
	creatorEmail?: string;
	creatorDid?: string;
	durationSeconds?: number | null;
	genre?: string | null;
	thumbnailUrl?: string | null;
	mediaIds?: string | null;
	createdAt?: string | number | null;
	assignedTo?: string | null;
}

interface LiveAssignment {
	contentDid?: string;
	assignedTo?: string | null;
	status?: string;
}

function baseUrl(): string {
	return (process.env.SHOWRUNNER_BASE_URL ?? 'https://musicvideoshow.ai').replace(/\/$/, '');
}

type CookieResolution =
	{ state: 'ok'; header: string } | { state: 'unset' } | { state: 'unreadable'; message: string };

function resolveCookieHeader(): CookieResolution {
	const direct = process.env.SHOWRUNNER_COOKIE_HEADER?.trim();
	if (direct) return { state: 'ok', header: direct };
	const state = process.env.SHOWRUNNER_STORAGE_STATE?.trim();
	if (!state) return { state: 'unset' };
	try {
		if (!state.startsWith('{') && !existsSync(state)) {
			return {
				state: 'unreadable',
				message: `SHOWRUNNER_STORAGE_STATE points at a file that does not exist: ${state}`
			};
		}
		const parsed = JSON.parse(state.startsWith('{') ? state : readFileSync(state, 'utf8')) as {
			cookies?: Array<{ name?: string; value?: string }>;
		};
		const cookies = (parsed.cookies ?? [])
			.filter(
				(cookie): cookie is { name: string; value: string } =>
					typeof cookie.name === 'string' && typeof cookie.value === 'string'
			)
			.map((cookie) => `${cookie.name}=${cookie.value}`);
		if (!cookies.length) {
			return {
				state: 'unreadable',
				message: 'SHOWRUNNER_STORAGE_STATE contains no usable cookies.'
			};
		}
		return { state: 'ok', header: cookies.join('; ') };
	} catch (error) {
		return {
			state: 'unreadable',
			message: `SHOWRUNNER_STORAGE_STATE could not be read: ${
				error instanceof Error ? error.message : String(error)
			}`
		};
	}
}

function preview(code: LiveCommandResult['code'], message: string): LiveCommandResult {
	return {
		source: 'preview',
		items: [],
		code,
		message,
		checkedAt: new Date().toISOString(),
		teamPreview: true
	};
}

function statusFor(assignment: LiveAssignment | undefined): ShowrunnerContentItem['status'] {
	switch (assignment?.status) {
		case 'branded_approved':
		case 'completed':
			return 'approved';
		case 'branded_pending_approval':
		case 'assigned':
		case 'in-progress':
			return 'pending_review';
		case 'branded_rejected':
			return 'rejected';
		case 'archived':
			return 'published';
		default:
			return 'draft';
	}
}

function mediaDid(content: LiveContent): string {
	try {
		const parsed = JSON.parse(content.mediaIds ?? '[]');
		if (Array.isArray(parsed) && typeof parsed[0] === 'string') return parsed[0];
	} catch {
		// A malformed mediaIds value falls back to the content DID derivation.
	}
	return String(content.did ?? '').replace(':content:', ':media:');
}

function createdAt(value: LiveContent['createdAt']): string {
	if (typeof value === 'number') return new Date(value * 1000).toISOString();
	if (typeof value === 'string' && value.trim()) return value;
	return new Date().toISOString();
}

export function mapLiveCommand(
	contents: LiveContent[],
	assignments: LiveAssignment[]
): ShowrunnerContentItem[] {
	const byContent = new Map(assignments.map((assignment) => [assignment.contentDid, assignment]));
	return contents
		.filter((content): content is LiveContent & { did: string } => Boolean(content.did))
		.map((content) => {
			const assignment = byContent.get(content.did);
			return {
				contentDid: content.did,
				mediaDid: mediaDid(content),
				title: content.title ?? 'Untitled',
				creatorName: content.creatorName ?? 'Unknown creator',
				creatorEmail: content.creatorEmail ?? '',
				creatorDid: content.creatorDid ?? '',
				durationSeconds: Number(content.durationSeconds ?? 0),
				genre: content.genre ?? 'AI Music Video',
				format: content.genre === 'music_video' ? 'music_video' : (content.genre ?? 'music_video'),
				status: statusFor(assignment),
				assignedTo: assignment?.assignedTo ?? content.assignedTo ?? null,
				thumbnailUrl: content.thumbnailUrl ?? '/static/assets/ai-logo-coral.png',
				createdAt: createdAt(content.createdAt)
			} satisfies ShowrunnerContentItem;
		});
}

export async function fetchLiveShowrunnerCommand(): Promise<LiveCommandResult> {
	const resolution = resolveCookieHeader();
	if (resolution.state === 'unset') {
		return preview(
			'showrunner_auth_required',
			'Connect a Showrunner session (SHOWRUNNER_STORAGE_STATE or SHOWRUNNER_COOKIE_HEADER) to load live submissions.'
		);
	}
	if (resolution.state === 'unreadable') {
		return preview('showrunner_state_unreadable', resolution.message);
	}
	const headers = { accept: 'application/json', cookie: resolution.header };
	try {
		const [contentResponse, assignmentResponse] = await Promise.all([
			fetch(`${baseUrl()}/api/showrunner/content/list?limit=200`, {
				headers,
				signal: AbortSignal.timeout(8000)
			}),
			fetch(`${baseUrl()}/api/showrunner/assignments?limit=200`, {
				headers,
				signal: AbortSignal.timeout(8000)
			})
		]);
		if (
			[401, 403].includes(contentResponse.status) ||
			[401, 403].includes(assignmentResponse.status)
		) {
			return preview(
				'showrunner_auth_required',
				'The Showrunner session is no longer authorized. Sign in again to load live submissions.'
			);
		}
		if (!contentResponse.ok) {
			return preview(
				'showrunner_unreachable',
				`Showrunner content returned HTTP ${contentResponse.status}.`
			);
		}
		const contentBody = (await contentResponse.json()) as {
			success?: boolean;
			data?: LiveContent[];
		};
		const assignmentBody = assignmentResponse.ok
			? ((await assignmentResponse.json()) as { success?: boolean; data?: LiveAssignment[] })
			: { success: false, data: [] };
		if (!contentBody.success || !Array.isArray(contentBody.data)) {
			return preview(
				'showrunner_response_invalid',
				'Showrunner content returned an unusable response.'
			);
		}
		return {
			source: 'live',
			items: mapLiveCommand(contentBody.data, assignmentBody.data ?? []),
			checkedAt: new Date().toISOString(),
			teamPreview: true
		};
	} catch (error) {
		return preview(
			'showrunner_unreachable',
			error instanceof Error ? error.message : 'Showrunner request failed.'
		);
	}
}
