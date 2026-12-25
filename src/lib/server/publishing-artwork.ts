// SPDX-License-Identifier: MIT
import { execFile } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { z } from 'zod';

sharp.cache({ memory: 64, items: 50 });

const invoke = promisify(execFile);
const model = 'seedream-5-5';
const mediaHost = 'pub-9df24522a6c64f2595deebb0e3dd72a6.r2.dev';
const maxImageBytes = 24 * 1024 * 1024;
const token = z.string().min(1).max(250);
const quoteResult = z.object({
	quote_id: token,
	expires_at: z.string().refine((value) => Number.isFinite(Date.parse(value))),
	model: z.literal(model),
	name: token,
	credits: z.number().int().nonnegative(),
	kind: z.literal('image')
});
const jobResult = z.object({
	id: token,
	kind: z.literal('image'),
	status: token,
	outputs: z.array(z.object({ url: z.string().url(), type: z.string().optional() })).default([])
});

export class PublishingArtworkProviderError extends Error {}

export interface PublishingArtworkProvider {
	quote(
		handle: string,
		prompt: string
	): Promise<{
		quoteId: string;
		expiresAt: string;
		model: string;
		credits: number;
	}>;
	start(quoteId: string): Promise<string>;
	status(
		jobId: string,
		size: number
	): Promise<{ state: 'processing' | 'failed' } | { state: 'ready'; bytes: Buffer }>;
}

async function download(url: string, size: number): Promise<Buffer> {
	const address = new URL(url);
	if (address.origin !== 'https://' + mediaHost || address.username || address.password)
		throw new PublishingArtworkProviderError(
			'The completed artwork is outside the approved Aethr media host.'
		);
	const response = await fetch(address, { redirect: 'error', signal: AbortSignal.timeout(30000) });
	if (
		!response.ok ||
		!response.body ||
		Number(response.headers.get('content-length')) > maxImageBytes
	)
		throw new PublishingArtworkProviderError('Could not retrieve the completed artwork.');
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let bytes = 0;
	try {
		for (;;) {
			const part = await reader.read();
			if (part.done) break;
			bytes += part.value.byteLength;
			if (bytes > maxImageBytes)
				throw new PublishingArtworkProviderError(
					'The completed artwork exceeds the local size limit.'
				);
			chunks.push(part.value);
		}
	} finally {
		await reader.cancel().catch(() => {});
		reader.releaseLock();
	}
	return sharp(Buffer.concat(chunks), { limitInputPixels: 36_000_000, failOn: 'error' })
		.rotate()
		.resize(size, size, { fit: 'cover' })
		.jpeg({ quality: 91, mozjpeg: true })
		.toBuffer();
}

export function createPublishingArtworkProvider(
	client: unknown
): PublishingArtworkProvider | undefined {
	if (typeof client !== 'string' || !isAbsolute(client)) return undefined;
	const clientPath = client;
	async function call(tool: string, args: Record<string, unknown>) {
		try {
			const { stdout } = await invoke(
				'python3',
				[clientPath, 'call', tool, '--args', JSON.stringify(args)],
				{
					timeout: 35000,
					maxBuffer: 1024 * 1024
				}
			);
			const result = JSON.parse(stdout);
			if (result?.isError || result?.error) throw Error('classified provider failure');
			return result;
		} catch {
			throw new PublishingArtworkProviderError(
				'AethrMusik did not confirm this request. Check the connection or retry the same take.'
			);
		}
	}
	return {
		async quote(handle, prompt) {
			const profile = await call('aethr_get_profile', {});
			if (profile?.display_name?.toLowerCase() !== handle.toLowerCase())
				throw new PublishingArtworkProviderError(
					'The connected AethrMusik artist does not match this release.'
				);
			const result = quoteResult.parse(
				await call('aethr_quote', { model, prompt, options: { aspect: '1:1', size: 'mid' } })
			);
			return {
				quoteId: result.quote_id,
				expiresAt: result.expires_at,
				model: result.name,
				credits: result.credits
			};
		},
		async start(quoteId) {
			const result = await call('aethr_generate', { quote_id: quoteId, approved: true });
			return token.parse(result.job_id ?? result.job?.id ?? result.id);
		},
		async status(jobId, size) {
			const result = jobResult.parse((await call('aethr_get_creation', { job_id: jobId })).job);
			if (result.id !== jobId)
				throw new PublishingArtworkProviderError('AethrMusik returned a different artwork job.');
			if (['failed', 'error', 'canceled', 'cancelled', 'refunded'].includes(result.status))
				return { state: 'failed' };
			if (result.status !== 'succeeded') return { state: 'processing' };
			const output = result.outputs[0];
			if (!output)
				throw new PublishingArtworkProviderError(
					'AethrMusik has no artwork file for this job yet.'
				);
			return { state: 'ready', bytes: await download(output.url, size) };
		}
	};
}
