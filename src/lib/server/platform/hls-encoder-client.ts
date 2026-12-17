// SPDX-FileCopyrightText: 2026 Nexartis, LLC
// SPDX-License-Identifier: MIT

export interface EncoderConfig {
	githubToken: string;
	repoOwner: string;
	repoName: string;
	callbackSecret: string;
}

export interface TranscodeJobPayload {
	contractVersion?: number;
	source_key: string;
	source_bucket: string;
	dest_bucket: string;
	dest_prefix: string;
	profile: string;
	callback_url: string;
	callback_token: string;
	job_id: string;
}

export interface TriggerResult {
	success: boolean;
	jobId: string;
	statusCode: number;
	error?: string;
}

const ALGORITHM = { name: 'HMAC', hash: 'SHA-256' } as const;
const GITHUB_API = 'https://api.github.com';
const EVENT_TYPE = 'transcode-hls';

export async function signHmac(secret: string, payload: string): Promise<string> {
	const key = await crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(secret),
		ALGORITHM,
		false,
		['sign']
	);
	const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
	return Array.from(new Uint8Array(signature))
		.map((b) => b.toString(16).padStart(2, '0'))
		.join('');
}

export async function generateCallbackToken(secret: string, jobId: string): Promise<string> {
	const sig = await signHmac(secret, jobId);
	return `Bearer sha256=${sig}`;
}

export async function triggerTranscode(
	config: EncoderConfig,
	payload: TranscodeJobPayload
): Promise<TriggerResult> {
	const url = `${GITHUB_API}/repos/${config.repoOwner}/${config.repoName}/dispatches`;
	try {
		const response = await fetch(url, {
			method: 'POST',
			headers: {
				Accept: 'application/vnd.github+json',
				Authorization: `Bearer ${config.githubToken}`,
				'X-GitHub-Api-Version': '2022-11-28',
				'Content-Type': 'application/json',
				'User-Agent': 'showrunner-media-studio/1.0'
			},
			body: JSON.stringify({
				event_type: EVENT_TYPE,
				client_payload: payload
			})
		});
		if (response.status === 204) {
			return {
				success: true,
				jobId: payload.job_id,
				statusCode: 204
			};
		}
		const errorBody = await response.text().catch(() => 'Failed to read response body');
		return {
			success: false,
			jobId: payload.job_id,
			statusCode: response.status,
			error: `GitHub API error: ${response.status} ${response.statusText} — ${errorBody}`
		};
	} catch (err) {
		return {
			success: false,
			jobId: payload.job_id,
			statusCode: 0,
			error: `Network error: ${err instanceof Error ? err.message : String(err)}`
		};
	}
}
