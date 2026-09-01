export interface AssetCapabilityClaims {
	v: 1;
	jobId: string;
	tenantRef: string;
	objectKey: string;
	markerKey: string;
	sha256: string;
	expiresAt: number;
}

export interface ReferenceAssetCapabilityClaims {
	v: 2;
	tenantRef: string;
	projectId: string;
	assetId: string;
	objectKey: string;
	sha256: string;
	expiresAt: number;
}

export type MediaAssetCapabilityClaims = AssetCapabilityClaims | ReferenceAssetCapabilityClaims;

const SHA256 = /^[a-f0-9]{64}$/u;

function base64UrlEncode(bytes: Uint8Array): string {
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');
}

function base64UrlDecode(value: string): Uint8Array {
	const normalized = value.replaceAll('-', '+').replaceAll('_', '/');
	const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
	const binary = atob(padded);
	return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function canonicalClaims(claims: MediaAssetCapabilityClaims): string {
	return claims.v === 1
		? JSON.stringify({
				v: claims.v,
				jobId: claims.jobId,
				tenantRef: claims.tenantRef,
				objectKey: claims.objectKey,
				markerKey: claims.markerKey,
				sha256: claims.sha256,
				expiresAt: claims.expiresAt
			})
		: JSON.stringify({
				v: claims.v,
				tenantRef: claims.tenantRef,
				projectId: claims.projectId,
				assetId: claims.assetId,
				objectKey: claims.objectKey,
				sha256: claims.sha256,
				expiresAt: claims.expiresAt
			});
}

function validateClaims(value: unknown, nowSeconds: number): MediaAssetCapabilityClaims {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new Error('asset_capability_invalid');
	}
	const claims = value as Partial<MediaAssetCapabilityClaims> & Record<string, unknown>;
	if (
		(claims.v !== 1 && claims.v !== 2) ||
		typeof claims.tenantRef !== 'string' ||
		!claims.tenantRef ||
		typeof claims.objectKey !== 'string' ||
		!claims.objectKey ||
		typeof claims.sha256 !== 'string' ||
		!SHA256.test(claims.sha256) ||
		!Number.isSafeInteger(claims.expiresAt) ||
		(claims.expiresAt as number) <= nowSeconds
	) {
		throw new Error('asset_capability_invalid');
	}
	if (
		claims.v === 1 &&
		(typeof claims.jobId !== 'string' ||
			!claims.jobId ||
			typeof claims.markerKey !== 'string' ||
			!claims.markerKey)
	) {
		throw new Error('asset_capability_invalid');
	}
	if (
		claims.v === 2 &&
		(typeof claims.projectId !== 'string' ||
			!claims.projectId ||
			typeof claims.assetId !== 'string' ||
			!claims.assetId)
	) {
		throw new Error('asset_capability_invalid');
	}
	return claims as MediaAssetCapabilityClaims;
}

async function signingKey(secret: string, usage: KeyUsage[]): Promise<CryptoKey> {
	if (secret.length < 32) throw new Error('asset_broker_secret_invalid');
	return crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		usage
	);
}

export async function signAssetCapability(
	claims: MediaAssetCapabilityClaims,
	secret: string
): Promise<string> {
	validateClaims(claims, 0);
	const payload = base64UrlEncode(new TextEncoder().encode(canonicalClaims(claims)));
	const signature = await crypto.subtle.sign(
		'HMAC',
		await signingKey(secret, ['sign']),
		new TextEncoder().encode(payload)
	);
	return `${payload}.${base64UrlEncode(new Uint8Array(signature))}`;
}

export async function verifyAssetCapability(
	token: string,
	secret: string,
	nowSeconds = Math.floor(Date.now() / 1000)
): Promise<MediaAssetCapabilityClaims> {
	const [payload, encodedSignature, extra] = token.split('.');
	if (!payload || !encodedSignature || extra) throw new Error('asset_capability_invalid');
	const signatureBytes = base64UrlDecode(encodedSignature);
	const signature = signatureBytes.buffer.slice(
		signatureBytes.byteOffset,
		signatureBytes.byteOffset + signatureBytes.byteLength
	) as ArrayBuffer;
	const verified = await crypto.subtle.verify(
		'HMAC',
		await signingKey(secret, ['verify']),
		signature,
		new TextEncoder().encode(payload)
	);
	if (!verified) throw new Error('asset_capability_invalid');
	let decoded: unknown;
	try {
		decoded = JSON.parse(new TextDecoder().decode(base64UrlDecode(payload))) as unknown;
	} catch {
		throw new Error('asset_capability_invalid');
	}
	return validateClaims(decoded, nowSeconds);
}
