// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	PROVIDER_CATALOG,
	isProviderId,
	type ProviderId,
	type ProviderSettingsView
} from '../providers/catalog';

export interface ProviderSecretPort {
	read(id: ProviderId): Promise<string | undefined>;
	write(id: ProviderId, value: string): Promise<void>;
	remove(id: ProviderId): Promise<void>;
}
const ENV_NAMES: Record<ProviderId, string> = {
	fal: 'FAL_KEY',
	comfy: 'COMFY_API_KEY',
	runway: 'RUNWAY_API_KEY',
	kling: 'KLING_API_KEY',
	replicate: 'REPLICATE_API_TOKEN',
	openrouter: 'OPENROUTER_API_KEY',
	anthropic: 'ANTHROPIC_API_KEY',
	openai: 'OPENAI_API_KEY',
	exa: 'EXA_API_KEY',
	jina: 'JINA_API_KEY',
	voyage: 'VOYAGE_API_KEY'
};
const SERVICE = 'com.nexartis.aimvs.media-studio.providers';
export class ProviderSettingsError extends Error {
	constructor(
		readonly code: string,
		readonly status: number,
		message: string
	) {
		super(message);
	}
}
function spawnCredentialTool(
	command: string,
	args: string[],
	input?: string
): Promise<{ code: number; stdout: string; stderr: string }> {
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, {
			stdio: ['pipe', 'pipe', 'pipe']
		});
		let stdout = '',
			stderr = '';
		child.stdout.on('data', (chunk) => {
			stdout += chunk;
		});
		child.stderr.on('data', (chunk) => {
			stderr += chunk;
		});
		child.on('error', () =>
			reject(
				new ProviderSettingsError(
					'credential_store_unavailable',
					503,
					'OS credential store is unavailable'
				)
			)
		);
		const timeout = setTimeout(() => child.kill('SIGTERM'), 15000);
		child.on('close', (code) => {
			clearTimeout(timeout);
			resolve({ code: code ?? 1, stdout, stderr });
		});
		child.stdin.end(input);
	});
}
function security(args: string[], input?: string) {
	return spawnCredentialTool('/usr/bin/security', args, input);
}
function secretTool(args: string[], input?: string) {
	const bin = existsSync('/usr/bin/secret-tool') ? '/usr/bin/secret-tool' : 'secret-tool';
	return spawnCredentialTool(bin, args, input);
}
function quoted(value: string) {
	return '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}
export const keychainProviderSecrets: ProviderSecretPort = {
	async read(id) {
		if (process.platform === 'darwin') {
			const result = await security(['find-generic-password', '-s', SERVICE, '-a', id, '-w']);
			if (result.code === 44) return undefined;
			if (result.code !== 0)
				throw new ProviderSettingsError(
					'credential_store_unavailable',
					503,
					'OS credential store could not be read'
				);
			return result.stdout.trim() || undefined;
		}
		if (process.platform === 'linux') {
			try {
				const result = await secretTool(['lookup', 'service', SERVICE, 'account', id]);
				if (result.code !== 0) return undefined;
				return result.stdout.trim() || undefined;
			} catch {
				return undefined;
			}
		}
		return undefined;
	},
	async write(id, value) {
		if (process.platform === 'darwin') {
			// Interactive stdin keeps the secret out of process arguments and command logs. No shell.
			const result = await security(
				['-i'],
				`add-generic-password -U -s ${quoted(SERVICE)} -a ${quoted(id)} -w ${quoted(value)}\n`
			);
			if (result.code !== 0 || /SecKeychain|error:|failed/i.test(result.stderr))
				throw new ProviderSettingsError(
					'credential_save_failed',
					503,
					'OS credential store refused the credential'
				);
			if ((await this.read(id)) !== value)
				throw new ProviderSettingsError(
					'credential_save_failed',
					503,
					'OS credential store verification failed'
				);
			return;
		}
		if (process.platform === 'linux') {
			const result = await secretTool(
				['store', `--label=Showrunner Media Studio (${id})`, 'service', SERVICE, 'account', id],
				value
			);
			if (result.code !== 0)
				throw new ProviderSettingsError(
					'credential_save_failed',
					503,
					'Linux secret service (secret-tool) refused the credential'
				);
			if ((await this.read(id)) !== value)
				throw new ProviderSettingsError(
					'credential_save_failed',
					503,
					'Linux secret service verification failed'
				);
			return;
		}
		throw new ProviderSettingsError(
			'credential_store_unavailable',
			503,
			'Secure credential saving requires macOS Keychain or Linux secret-tool on this host'
		);
	},
	async remove(id) {
		if (process.platform === 'darwin') {
			const result = await security(['delete-generic-password', '-s', SERVICE, '-a', id]);
			if (result.code !== 0 && result.code !== 44)
				throw new ProviderSettingsError(
					'credential_remove_failed',
					503,
					'OS credential store refused removal'
				);
			return;
		}
		if (process.platform === 'linux') {
			const result = await secretTool(['clear', 'service', SERVICE, 'account', id]);
			if (result.code !== 0)
				throw new ProviderSettingsError(
					'credential_remove_failed',
					503,
					'Linux secret service refused removal'
				);
		}
	}
};
export async function readProviderCredential(
	id: ProviderId,
	environment: Record<string, unknown> = process.env,
	secretPort = keychainProviderSecrets
): Promise<string | undefined> {
	const value = environment[ENV_NAMES[id]];
	if (typeof value === 'string' && value.trim()) return value.trim();
	return secretPort.read(id);
}
interface SavedProvider {
	enabled?: boolean;
	defaultModelId?: string;
	test?: {
		status: 'connected' | 'error' | 'unavailable';
		message: string;
		lastTestedAt: string;
		fingerprint: string;
	};
}
interface Settings {
	revision: number;
	providers: Partial<Record<ProviderId, SavedProvider>>;
}
export interface ProviderSettingsOptions {
	root: string;
	environment?: Record<string, unknown>;
	secrets?: ProviderSecretPort;
	fetcher?: typeof fetch;
	now?: () => Date;
}
export interface ProviderSettingsUpdate {
	expectedRevision: number;
	providerId: ProviderId;
	credential?: string;
	clearCredential?: boolean;
	defaultModelId?: string;
	enabled?: boolean;
}
const pending = new Map<string, Promise<unknown>>();
async function exclusive<T>(key: string, run: () => Promise<T>): Promise<T> {
	const prior = pending.get(key) ?? Promise.resolve();
	const next = prior.catch(() => undefined).then(run);
	pending.set(key, next);
	try {
		return await next;
	} finally {
		if (pending.get(key) === next) pending.delete(key);
	}
}
export function createProviderSettingsService(options: ProviderSettingsOptions) {
	const file = join(options.root, 'providers.json');
	const environment = options.environment ?? process.env,
		secrets = options.secrets ?? keychainProviderSecrets;
	const fetcher = options.fetcher ?? fetch,
		now = options.now ?? (() => new Date());
	function read(): Settings {
		if (!existsSync(file)) return { revision: 0, providers: {} };
		try {
			const data = JSON.parse(readFileSync(file, 'utf8'));
			if (!Number.isSafeInteger(data.revision) || !data.providers) throw Error();
			return data;
		} catch {
			throw new ProviderSettingsError(
				'provider_settings_invalid',
				503,
				'Provider settings could not be read'
			);
		}
	}
	function save(settings: Settings) {
		mkdirSync(options.root, { recursive: true, mode: 0o700 });
		const temp = join(options.root, `.providers-${randomUUID()}.tmp`);
		writeFileSync(temp, JSON.stringify(settings, null, 2), {
			mode: 0o600,
			flag: 'wx'
		});
		renameSync(temp, file);
	}
	async function credential(id: ProviderId) {
		return readProviderCredential(id, environment, secrets);
	}
	const fingerprint = (value: string) => createHash('sha256').update(value).digest('hex');
	async function view(): Promise<ProviderSettingsView> {
		const saved = read();
		const providers = await Promise.all(
			PROVIDER_CATALOG.map(async (provider) => {
				const state = saved.providers[provider.id] ?? {};
				let key: string | undefined,
					unavailable = false;
				try {
					key = await credential(provider.id);
				} catch {
					unavailable = true;
				}
				const source = key
					? typeof environment[ENV_NAMES[provider.id]] === 'string' &&
						String(environment[ENV_NAMES[provider.id]]).trim()
						? 'env'
						: 'credential-store'
					: 'none';
				const test = key && state.test?.fingerprint === fingerprint(key) ? state.test : undefined;
				return {
					...provider,
					configured: !!key,
					source: source as 'env' | 'credential-store' | 'none',
					...(key ? { credentialHint: 'Configured' } : {}),
					status: unavailable
						? ('unavailable' as const)
						: !key
							? ('unconfigured' as const)
							: (test?.status ?? ('untested' as const)),
					message: unavailable
						? 'OS credential store unavailable'
						: (test?.message ??
							(key
								? 'Credential configured; connection not yet tested'
								: 'No credential configured')),
					...(test ? { lastTestedAt: test.lastTestedAt } : {}),
					defaultModelId: state.defaultModelId ?? provider.models[0]?.id ?? '',
					enabled: state.enabled ?? true,
					generationSupported: provider.id === 'fal' || provider.id === 'comfy'
				};
			})
		);
		return {
			ok: true,
			revision: saved.revision,
			providers,
			defaultProviderId: 'fal',
			defaultModelId: providers[0].defaultModelId
		};
	}
	async function update(input: ProviderSettingsUpdate) {
		return exclusive(file, async () => {
			if (!isProviderId(input.providerId) || !Number.isSafeInteger(input.expectedRevision))
				throw new ProviderSettingsError(
					'provider_settings_request_invalid',
					400,
					'Provider and expected revision are required'
				);
			const saved = read();
			if (saved.revision !== input.expectedRevision)
				throw new ProviderSettingsError(
					'provider_settings_revision_mismatch',
					409,
					'Reload provider settings before saving'
				);
			const catalog = PROVIDER_CATALOG.find((p) => p.id === input.providerId)!;
			if (
				input.defaultModelId !== undefined &&
				!(catalog.models.length === 0 && input.defaultModelId === '') &&
				!catalog.models.some((m) => m.id === input.defaultModelId)
			)
				throw new ProviderSettingsError('provider_model_invalid', 400, 'Select a listed model');
			if (
				(input.enabled !== undefined && typeof input.enabled !== 'boolean') ||
				(input.clearCredential !== undefined && typeof input.clearCredential !== 'boolean')
			)
				throw new ProviderSettingsError(
					'provider_settings_request_invalid',
					400,
					'Enabled must be boolean'
				);
			if (
				input.credential !== undefined &&
				(typeof input.credential !== 'string' ||
					input.credential.length < 8 ||
					input.credential.length > 4096 ||
					/[\r\n\0]/.test(input.credential))
			)
				throw new ProviderSettingsError(
					'provider_credential_invalid',
					400,
					'Credential format is invalid'
				);
			if (input.credential !== undefined && input.clearCredential)
				throw new ProviderSettingsError(
					'provider_settings_request_invalid',
					400,
					'Choose credential save or removal'
				);
			if (
				(input.credential !== undefined || input.clearCredential) &&
				environment[ENV_NAMES[input.providerId]]
			)
				throw new ProviderSettingsError(
					'provider_credential_environment_managed',
					409,
					'This credential is managed by server environment settings'
				);
			const state = { ...saved.providers[input.providerId] };
			if (input.credential !== undefined) {
				await secrets.write(input.providerId, input.credential.trim());
				delete state.test;
			}
			if (input.clearCredential) {
				await secrets.remove(input.providerId);
				delete state.test;
			}
			if (input.defaultModelId !== undefined) state.defaultModelId = input.defaultModelId;
			if (input.enabled !== undefined) state.enabled = input.enabled;
			saved.providers[input.providerId] = state;
			saved.revision++;
			save(saved);
			return view();
		});
	}
	async function test(id: ProviderId) {
		return exclusive(file, async () => {
			if (!isProviderId(id))
				throw new ProviderSettingsError('provider_invalid', 400, 'Select a listed provider');
			const key = await credential(id);
			if (!key)
				throw new ProviderSettingsError(
					'provider_credential_missing',
					400,
					'Configure a credential before testing'
				);
			const request = probeRequest(id, key);
			let status: 'connected' | 'error' | 'unavailable' = 'error';
			let message: string;
			try {
				const response = await fetcher(request.url, {
					...request.init,
					redirect: 'error',
					signal: AbortSignal.timeout(15000)
				});
				// Never return provider response bodies: they can contain account data or signed URLs.
				if (response.ok) {
					status = 'connected';
					message =
						id === 'fal'
							? 'Authenticated pricing endpoint accessible; balance and generation not tested'
							: 'Read-only provider endpoint accepted credential; generation not tested';
				} else {
					message =
						response.status === 401 || response.status === 403
							? 'Provider rejected credential or account permission'
							: `Provider check returned HTTP ${response.status}`;
				}
				await response.body?.cancel();
			} catch {
				status = 'unavailable';
				message = 'Provider endpoint could not be reached securely';
			}
			const saved = read(),
				state = saved.providers[id] ?? {};
			saved.providers[id] = {
				...state,
				test: {
					status,
					message,
					lastTestedAt: now().toISOString(),
					fingerprint: fingerprint(key)
				}
			};
			saved.revision++;
			save(saved);
			return view();
		});
	}
	function selection(id: ProviderId) {
		const catalog = PROVIDER_CATALOG.find((provider) => provider.id === id);
		if (!catalog)
			throw new ProviderSettingsError('provider_invalid', 400, 'Select a listed provider');
		const state = read().providers[id];
		return {
			enabled: state?.enabled ?? true,
			defaultModelId: state?.defaultModelId ?? catalog.models[0]?.id ?? ''
		};
	}
	return { view, update, test, selection };
}
export function probeRequest(id: ProviderId, key: string): { url: string; init: RequestInit } {
	switch (id) {
		case 'comfy':
			return { url: 'https://cloud.comfy.org/api/user', init: { headers: { 'X-API-Key': key } } };
		case 'fal':
			return {
				url: 'https://api.fal.ai/v1/models/pricing?endpoint_id=fal-ai%2Fkling-video%2Fv3%2Fpro%2Fimage-to-video',
				init: { headers: { Authorization: `Key ${key}` } }
			};
		case 'runway':
			return {
				url: 'https://api.dev.runwayml.com/v1/organization',
				init: {
					headers: {
						Authorization: `Bearer ${key}`,
						'X-Runway-Version': '2024-11-06'
					}
				}
			};
		case 'replicate':
			return {
				url: 'https://api.replicate.com/v1/account',
				init: { headers: { Authorization: `Bearer ${key}` } }
			};
		case 'kling':
			return {
				url: 'https://api-singapore.klingai.com/tasks',
				init: {
					method: 'POST',
					headers: {
						Authorization: `Bearer ${key}`,
						'Content-Type': 'application/json'
					},
					body: JSON.stringify({ limit: 1 })
				}
			};
		case 'openrouter':
			return {
				url: 'https://openrouter.ai/api/v1/auth/key',
				init: { headers: { Authorization: `Bearer ${key}` } }
			};
		case 'anthropic':
			return {
				url: 'https://api.anthropic.com/v1/models',
				init: {
					headers: {
						'x-api-key': key,
						'anthropic-version': '2023-06-01'
					}
				}
			};
		case 'openai':
			return {
				url: 'https://api.openai.com/v1/models',
				init: { headers: { Authorization: `Bearer ${key}` } }
			};
		case 'exa':
			return {
				url: 'https://api.exa.ai/search',
				init: {
					method: 'POST',
					headers: {
						'x-api-key': key,
						'Content-Type': 'application/json'
					},
					body: JSON.stringify({ query: 'music video', numResults: 1 })
				}
			};
		case 'jina':
			return {
				url: 'https://r.jina.ai/https://example.com',
				init: { headers: { Authorization: `Bearer ${key}` } }
			};
		case 'voyage':
			return {
				url: 'https://api.voyageai.com/v1/embeddings',
				init: {
					method: 'POST',
					headers: {
						Authorization: `Bearer ${key}`,
						'Content-Type': 'application/json'
					},
					body: JSON.stringify({ input: ['ping'], model: 'voyage-3-lite' })
				}
			};
	}
}
