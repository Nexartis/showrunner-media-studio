// SPDX-License-Identifier: MIT
export type StudioProjectRole = 'owner' | 'editor' | 'viewer';

export interface StudioProjectAccess {
	role: StudioProjectRole;
	canEdit: boolean;
	canShare: boolean;
}

export interface StudioProjectAccessResolver {
	authorize(input: {
		tenantRef: string;
		projectId: string;
		actorId: string;
	}): Promise<StudioProjectAccess>;
}

export function resolveStudioProjectAccess(input: {
	resolver?: StudioProjectAccessResolver;
	db?: D1Database;
	tenantRef: string;
	projectId: string;
	actorId: string;
}): Promise<StudioProjectAccess> {
	if (input.resolver)
		return input.resolver.authorize({
			tenantRef: input.tenantRef,
			projectId: input.projectId,
			actorId: input.actorId
		});
	if (!input.db)
		throw new StudioProjectAccessError(
			'studio_project_access_unavailable',
			503,
			'Project access is unavailable'
		);
	return authorizeStudioProject({
		db: input.db,
		tenantRef: input.tenantRef,
		projectId: input.projectId,
		actorId: input.actorId
	});
}

import { SAFE_SEGMENT_PATTERN } from './safe-segment.ts';

export class StudioProjectAccessError extends Error {
	constructor(
		readonly errorClass: string,
		readonly status: number,
		message: string
	) {
		super(message);
		this.name = 'StudioProjectAccessError';
	}
}

function access(role: StudioProjectRole): StudioProjectAccess {
	return { role, canEdit: role === 'owner' || role === 'editor', canShare: role === 'owner' };
}

export async function authorizeStudioProject(input: {
	db: D1Database;
	tenantRef: string;
	projectId: string;
	actorId: string;
	allowCreate?: false;
}): Promise<StudioProjectAccess> {
	if (!SAFE_SEGMENT_PATTERN.test(input.projectId)) {
		throw new StudioProjectAccessError('studio_project_invalid', 400, 'Project ID is invalid');
	}
	const member = await input.db
		.prepare(
			'SELECT role FROM studio_project_members WHERE tenant_ref = ? AND project_id = ? AND actor_id = ?'
		)
		.bind(input.tenantRef, input.projectId, input.actorId)
		.first<{ role: StudioProjectRole }>();
	if (member) return access(member.role);
	throw new StudioProjectAccessError('studio_project_not_found', 404, 'Project not found');
}

export async function createStudioProject(input: {
	db: D1Database;
	tenantRef: string;
	actorId: string;
	idPrefix?: 'project' | 'clip';
}): Promise<{ projectId: string; access: StudioProjectAccess }> {
	const projectId = `${input.idPrefix ?? 'project'}-${crypto.randomUUID()}`;
	const now = new Date().toISOString();
	await input.db.batch([
		input.db
			.prepare(
				'INSERT INTO studio_projects(tenant_ref, project_id, created_by, created_at) VALUES (?, ?, ?, ?)'
			)
			.bind(input.tenantRef, projectId, input.actorId, now),
		input.db
			.prepare(
				'INSERT INTO studio_project_members(tenant_ref, project_id, actor_id, role, created_at) VALUES (?, ?, ?, ?, ?)'
			)
			.bind(input.tenantRef, projectId, input.actorId, 'owner', now)
	]);
	return { projectId, access: access('owner') };
}

export async function createStudioProjectInvite(input: {
	db: D1Database;
	tenantRef: string;
	projectId: string;
	actorId: string;
	role: Exclude<StudioProjectRole, 'owner'>;
	ttlSeconds?: number;
}): Promise<{ token: string; expiresAt: string; role: 'editor' | 'viewer' }> {
	const actor = await authorizeStudioProject(input);
	if (!actor.canShare) {
		throw new StudioProjectAccessError(
			'studio_project_share_forbidden',
			403,
			'Only a project owner can invite collaborators'
		);
	}
	const bytes = crypto.getRandomValues(new Uint8Array(32));
	const token = toBase64Url(bytes);
	const digest = await sha256Hex(new TextEncoder().encode(token));
	const now = new Date();
	const expiresAt = new Date(
		now.getTime() + Math.min(Math.max(input.ttlSeconds ?? 86_400, 300), 604_800) * 1000
	).toISOString();
	await input.db
		.prepare(
			'INSERT INTO studio_project_invites(invite_sha256, tenant_ref, project_id, role, created_by, expires_at, max_uses, used_count, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, 0, ?)'
		)
		.bind(
			digest,
			input.tenantRef,
			input.projectId,
			input.role,
			input.actorId,
			expiresAt,
			now.toISOString()
		)
		.run();
	return { token, expiresAt, role: input.role };
}

export async function createLinkedStudioProject(input: {
	db: D1Database;
	tenantRef: string;
	sourceProjectId: string;
	episodeId: string;
	clipNumber: number;
	actorId: string;
}): Promise<string> {
	const sourceAccess = await authorizeStudioProject({
		db: input.db,
		tenantRef: input.tenantRef,
		projectId: input.sourceProjectId,
		actorId: input.actorId
	});
	if (!sourceAccess.canEdit) {
		throw new StudioProjectAccessError(
			'studio_project_link_forbidden',
			403,
			'Editor access is required to add an episode clip'
		);
	}
	if (
		!SAFE_SEGMENT_PATTERN.test(input.episodeId) ||
		!Number.isSafeInteger(input.clipNumber) ||
		input.clipNumber < 1 ||
		input.clipNumber > 10_000
	) {
		throw new StudioProjectAccessError(
			'studio_project_link_invalid',
			400,
			'Linked clip identity is invalid'
		);
	}
	const projectId = `clip-${crypto.randomUUID()}`;
	const now = new Date().toISOString();
	const statements = [
		input.db
			.prepare(
				'INSERT INTO studio_projects(tenant_ref, project_id, created_by, created_at) VALUES (?, ?, ?, ?)'
			)
			.bind(input.tenantRef, projectId, input.actorId, now),
		input.db
			.prepare(
				'INSERT INTO studio_project_members(tenant_ref, project_id, actor_id, role, created_at) SELECT tenant_ref, ?, actor_id, role, ? FROM studio_project_members WHERE tenant_ref = ? AND project_id = ?'
			)
			.bind(projectId, now, input.tenantRef, input.sourceProjectId)
	];
	// Clip 1 has no predecessor slot. Linking clip 1 to clip 0 would clamp to
	// slot 1 and collide with the clip itself on UNIQUE(tenant_ref, episode_id,
	// clip_number), rolling back the whole batch as an unclassified 500.
	if (input.clipNumber > 1) {
		statements.push(
			input.db
				.prepare(
					'INSERT OR IGNORE INTO studio_project_links(tenant_ref, episode_id, project_id, clip_number, created_at) VALUES (?, ?, ?, ?, ?)'
				)
				.bind(input.tenantRef, input.episodeId, input.sourceProjectId, input.clipNumber - 1, now)
		);
	}
	// Plain INSERT so a taken clip slot fails the whole atomic batch (D1 batch =
	// one transaction) instead of silently writing an orphan project.
	statements.push(
		input.db
			.prepare(
				'INSERT INTO studio_project_links(tenant_ref, episode_id, project_id, clip_number, created_at) VALUES (?, ?, ?, ?, ?)'
			)
			.bind(input.tenantRef, input.episodeId, projectId, input.clipNumber, now)
	);
	try {
		await input.db.batch(statements);
	} catch (error) {
		if (isStudioProjectLinkUniqueViolation(error)) {
			throw new StudioProjectAccessError(
				'studio_project_link_conflict',
				409,
				'That episode position is already linked to another clip'
			);
		}
		throw error;
	}
	return projectId;
}

/**
 * Only the clip-slot UNIQUE constraint is a caller-resolvable conflict. A
 * NOT NULL, CHECK or foreign-key failure is a schema/code defect and must stay
 * a 500, so the generic `SQLITE_CONSTRAINT` marker alone must never match.
 */
function isStudioProjectLinkUniqueViolation(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error);
	return /unique constraint failed/i.test(message) && /studio_project_links/i.test(message);
}

export async function acceptStudioProjectInvite(input: {
	db: D1Database;
	tenantRef: string;
	projectId: string;
	actorId: string;
	token: string;
}): Promise<StudioProjectAccess> {
	if (!input.token || input.token.length > 256) {
		throw new StudioProjectAccessError('studio_invite_invalid', 404, 'Invite not found');
	}
	const digest = await sha256Hex(new TextEncoder().encode(input.token));
	const now = new Date().toISOString();
	const invite = await input.db
		.prepare(
			'SELECT role FROM studio_project_invites WHERE invite_sha256 = ? AND tenant_ref = ? AND project_id = ? AND expires_at > ? AND used_count < max_uses'
		)
		.bind(digest, input.tenantRef, input.projectId, now)
		.first<{ role: 'editor' | 'viewer' }>();
	if (!invite) {
		throw new StudioProjectAccessError('studio_invite_invalid', 404, 'Invite not found');
	}
	const consumed = await input.db
		.prepare(
			'UPDATE studio_project_invites SET used_count = used_count + 1 WHERE invite_sha256 = ? AND expires_at > ? AND used_count < max_uses'
		)
		.bind(digest, now)
		.run();
	if ((consumed.meta.changes ?? 0) !== 1) {
		throw new StudioProjectAccessError('studio_invite_invalid', 404, 'Invite not found');
	}
	await input.db.batch([
		input.db
			.prepare(
				'INSERT OR IGNORE INTO studio_project_members(tenant_ref, project_id, actor_id, role, created_at) VALUES (?, ?, ?, ?, ?)'
			)
			.bind(input.tenantRef, input.projectId, input.actorId, invite.role, now),
		input.db
			.prepare(
				`INSERT OR IGNORE INTO studio_project_members(tenant_ref, project_id, actor_id, role, created_at)
				 SELECT links.tenant_ref, episode_project.project_id, ?, ?, ?
				 FROM studio_project_links AS links
				 JOIN studio_project_links AS episode_project
				   ON episode_project.tenant_ref = links.tenant_ref
				  AND episode_project.episode_id = links.episode_id
				 WHERE links.tenant_ref = ? AND links.project_id = ?`
			)
			.bind(input.actorId, invite.role, now, input.tenantRef, input.projectId)
	]);
	return access(invite.role);
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', Uint8Array.from(bytes).buffer);
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function toBase64Url(bytes: Uint8Array): string {
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');
}
import type { D1Database } from '@cloudflare/workers-types';
