// SPDX-License-Identifier: MIT
import {
	generateCallbackToken,
	triggerTranscode,
	type EncoderConfig,
	type TranscodeJobPayload,
	type TriggerResult
} from '$lib/server/platform/hls-encoder-client';

const SAFE_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/u;
const SAFE_KEY = /^[a-zA-Z0-9][a-zA-Z0-9_./=-]{0,1023}$/u;

export interface HlsCanaryEnvironment {
	HLS_CANARY_ENABLED?: string;
	ENCODER_GITHUB_TOKEN?: string;
	ENCODER_CALLBACK_SECRET?: string;
	ENCODER_REPO_OWNER?: string;
	ENCODER_REPO_NAME?: string;
	HLS_SOURCE_BUCKET?: string;
	HLS_DEST_BUCKET?: string;
	HLS_CALLBACK_URL?: string;
}

export interface HlsCanaryStatus {
	enabled: boolean;
	ready: boolean;
	missing: string[];
	transport: 'github-repository-dispatch';
}

export interface HlsCanaryCommand {
	jobId: string;
	sourceKey: string;
	destinationPrefix: string;
	profile: string;
}

export class HlsCanaryError extends Error {
	constructor(
		readonly code: 'hls_canary_disabled' | 'hls_canary_misconfigured' | 'hls_canary_invalid',
		message: string
	) {
		super(message);
		this.name = 'HlsCanaryError';
	}
}

const REQUIRED = [
	'ENCODER_GITHUB_TOKEN',
	'ENCODER_CALLBACK_SECRET',
	'ENCODER_REPO_OWNER',
	'ENCODER_REPO_NAME',
	'HLS_SOURCE_BUCKET',
	'HLS_DEST_BUCKET',
	'HLS_CALLBACK_URL'
] as const;

export function hlsCanaryStatus(env: HlsCanaryEnvironment): HlsCanaryStatus {
	const enabled = env.HLS_CANARY_ENABLED === 'true';
	const missing: string[] = REQUIRED.filter((key) => !env[key]?.trim());
	if (env.HLS_CALLBACK_URL) {
		try {
			const callback = new URL(env.HLS_CALLBACK_URL);
			if (callback.protocol !== 'https:') missing.push('HLS_CALLBACK_URL:https');
		} catch {
			missing.push('HLS_CALLBACK_URL:valid');
		}
	}
	return {
		enabled,
		ready: enabled && missing.length === 0,
		missing,
		transport: 'github-repository-dispatch'
	};
}

export async function dispatchHlsCanary(input: {
	env: HlsCanaryEnvironment;
	command: HlsCanaryCommand;
	trigger?: (config: EncoderConfig, payload: TranscodeJobPayload) => Promise<TriggerResult>;
	callbackToken?: (secret: string, jobId: string) => Promise<string>;
}): Promise<TriggerResult> {
	const status = hlsCanaryStatus(input.env);
	if (!status.enabled) {
		throw new HlsCanaryError('hls_canary_disabled', 'The downstream HLS canary is disabled');
	}
	if (!status.ready) {
		throw new HlsCanaryError(
			'hls_canary_misconfigured',
			`The downstream HLS canary is missing configuration: ${status.missing.join(', ')}`
		);
	}
	if (
		!SAFE_ID.test(input.command.jobId) ||
		!SAFE_KEY.test(input.command.sourceKey) ||
		!SAFE_KEY.test(input.command.destinationPrefix) ||
		!SAFE_ID.test(input.command.profile)
	) {
		throw new HlsCanaryError('hls_canary_invalid', 'The downstream HLS command is malformed');
	}
	const config: EncoderConfig = {
		githubToken: input.env.ENCODER_GITHUB_TOKEN as string,
		callbackSecret: input.env.ENCODER_CALLBACK_SECRET as string,
		repoOwner: input.env.ENCODER_REPO_OWNER as string,
		repoName: input.env.ENCODER_REPO_NAME as string
	};
	const token = await (input.callbackToken ?? generateCallbackToken)(
		config.callbackSecret,
		input.command.jobId
	);
	return (input.trigger ?? triggerTranscode)(config, {
		contractVersion: 1,
		source_key: input.command.sourceKey,
		source_bucket: input.env.HLS_SOURCE_BUCKET as string,
		dest_bucket: input.env.HLS_DEST_BUCKET as string,
		dest_prefix: input.command.destinationPrefix,
		profile: input.command.profile,
		callback_url: input.env.HLS_CALLBACK_URL as string,
		callback_token: token,
		job_id: input.command.jobId
	});
}
