const SOURCE_SHA_PATTERN = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/u;

interface CloudflareVersionMetadata {
	id?: unknown;
	tag?: unknown;
}

function normalizedString(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function resolveSourceVersion(input: {
	configuredSourceSha?: unknown;
	cloudflareVersion?: CloudflareVersionMetadata;
}): {
	deploymentId: string;
	sourceSha: string | null;
	sourceStatus: 'verified' | 'unavailable';
} {
	const configured = normalizedString(input.configuredSourceSha)?.toLowerCase();
	const tag = normalizedString(input.cloudflareVersion?.tag)?.toLowerCase();
	const sourceSha = [configured, tag].find((candidate) =>
		candidate ? SOURCE_SHA_PATTERN.test(candidate) : false
	);
	return {
		deploymentId: normalizedString(input.cloudflareVersion?.id) ?? 'local',
		sourceSha: sourceSha ?? null,
		sourceStatus: sourceSha ? 'verified' : 'unavailable'
	};
}

export function requireSourceSha(value: unknown): string {
	const sourceSha = normalizedString(value)?.toLowerCase();
	if (!sourceSha || !SOURCE_SHA_PATTERN.test(sourceSha)) {
		throw new Error('source_sha_unavailable');
	}
	return sourceSha;
}
