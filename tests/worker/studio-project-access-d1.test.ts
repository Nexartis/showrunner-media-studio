// SPDX-License-Identifier: MIT
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';

import {
	acceptStudioProjectInvite,
	authorizeStudioProject,
	createLinkedStudioProject,
	createStudioProject,
	createStudioProjectInvite
} from '../../src/lib/server/studio-project-access';

const migrations = Reflect.get(env, 'TEST_MIGRATIONS') as Array<{
	name: string;
	queries: string[];
}>;

beforeAll(async () => {
	for (const migration of migrations) {
		await env.STUDIO_DB.batch(migration.queries.map((query) => env.STUDIO_DB.prepare(query)));
	}
});

describe('D1 studio project membership', () => {
	it('issues cloud project IDs on the server and never claims a caller-chosen ID', async () => {
		const tenantRef = `tenant-${crypto.randomUUID()}`;
		const actorId = 'owner-server-issued';
		const guessedProjectId = `project-${crypto.randomUUID()}`;

		await expect(
			authorizeStudioProject({
				db: env.STUDIO_DB,
				tenantRef,
				projectId: guessedProjectId,
				actorId
			})
		).rejects.toMatchObject({ errorClass: 'studio_project_not_found', status: 404 });

		const created = await createStudioProject({ db: env.STUDIO_DB, tenantRef, actorId });
		expect(created.projectId).toMatch(
			/^project-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
		);
		expect(created.projectId).not.toBe(guessedProjectId);
		await expect(
			authorizeStudioProject({
				db: env.STUDIO_DB,
				tenantRef,
				projectId: created.projectId,
				actorId
			})
		).resolves.toMatchObject({ role: 'owner', canEdit: true, canShare: true });
		await expect(
			env.STUDIO_DB.prepare(
				'SELECT project_id FROM studio_projects WHERE tenant_ref = ? AND project_id = ?'
			)
				.bind(tenantRef, guessedProjectId)
				.first()
		).resolves.toBeNull();
	});

	it('enforces membership, consumes an invite once, and carries members into a linked clip', async () => {
		const tenantRef = `tenant-${crypto.randomUUID()}`;
		const episodeId = `episode-${crypto.randomUUID()}`;
		const { projectId: sourceProjectId } = await createStudioProject({
			db: env.STUDIO_DB,
			tenantRef,
			actorId: 'owner-1',
			idPrefix: 'clip'
		});
		await expect(
			authorizeStudioProject({
				db: env.STUDIO_DB,
				tenantRef,
				projectId: sourceProjectId,
				actorId: 'stranger'
			})
		).rejects.toMatchObject({ status: 404 });

		const invite = await createStudioProjectInvite({
			db: env.STUDIO_DB,
			tenantRef,
			projectId: sourceProjectId,
			actorId: 'owner-1',
			role: 'editor'
		});
		await expect(
			acceptStudioProjectInvite({
				db: env.STUDIO_DB,
				tenantRef,
				projectId: sourceProjectId,
				actorId: 'editor-1',
				token: invite.token
			})
		).resolves.toMatchObject({ role: 'editor', canEdit: true });
		await expect(
			acceptStudioProjectInvite({
				db: env.STUDIO_DB,
				tenantRef,
				projectId: sourceProjectId,
				actorId: 'editor-2',
				token: invite.token
			})
		).rejects.toMatchObject({ status: 404 });

		const linkedProjectId = await createLinkedStudioProject({
			db: env.STUDIO_DB,
			tenantRef,
			sourceProjectId,
			episodeId,
			clipNumber: 2,
			actorId: 'editor-1'
		});
		await expect(
			authorizeStudioProject({
				db: env.STUDIO_DB,
				tenantRef,
				projectId: linkedProjectId,
				actorId: 'owner-1'
			})
		).resolves.toMatchObject({ role: 'owner' });
		await expect(
			authorizeStudioProject({
				db: env.STUDIO_DB,
				tenantRef,
				projectId: linkedProjectId,
				actorId: 'editor-1'
			})
		).resolves.toMatchObject({ role: 'editor' });

		const laterInvite = await createStudioProjectInvite({
			db: env.STUDIO_DB,
			tenantRef,
			projectId: sourceProjectId,
			actorId: 'owner-1',
			role: 'viewer'
		});
		await acceptStudioProjectInvite({
			db: env.STUDIO_DB,
			tenantRef,
			projectId: sourceProjectId,
			actorId: 'viewer-late',
			token: laterInvite.token
		});
		await expect(
			authorizeStudioProject({
				db: env.STUDIO_DB,
				tenantRef,
				projectId: linkedProjectId,
				actorId: 'viewer-late'
			})
		).resolves.toMatchObject({ role: 'viewer', canEdit: false });
	});

	it('links clip 1 without a predecessor and refuses a taken clip slot with a classified conflict', async () => {
		const tenantRef = `tenant-${crypto.randomUUID()}`;
		const episodeId = `episode-${crypto.randomUUID()}`;
		const { projectId: sourceProjectId } = await createStudioProject({
			db: env.STUDIO_DB,
			tenantRef,
			actorId: 'owner-1',
			idPrefix: 'clip'
		});

		const firstClip = await createLinkedStudioProject({
			db: env.STUDIO_DB,
			tenantRef,
			sourceProjectId,
			episodeId,
			clipNumber: 1,
			actorId: 'owner-1'
		});
		const afterFirst = await env.STUDIO_DB.prepare(
			'SELECT project_id, clip_number FROM studio_project_links WHERE tenant_ref = ? AND episode_id = ? ORDER BY clip_number'
		)
			.bind(tenantRef, episodeId)
			.all<{ project_id: string; clip_number: number }>();
		expect(afterFirst.results).toEqual([{ project_id: firstClip, clip_number: 1 }]);

		const projectsBeforeConflict = await env.STUDIO_DB.prepare(
			'SELECT COUNT(*) AS count FROM studio_projects WHERE tenant_ref = ?'
		)
			.bind(tenantRef)
			.first<{ count: number }>();
		await expect(
			createLinkedStudioProject({
				db: env.STUDIO_DB,
				tenantRef,
				sourceProjectId,
				episodeId,
				clipNumber: 1,
				actorId: 'owner-1'
			})
		).rejects.toMatchObject({ errorClass: 'studio_project_link_conflict', status: 409 });
		const projectsAfterConflict = await env.STUDIO_DB.prepare(
			'SELECT COUNT(*) AS count FROM studio_projects WHERE tenant_ref = ?'
		)
			.bind(tenantRef)
			.first<{ count: number }>();
		expect(projectsAfterConflict?.count).toBe(projectsBeforeConflict?.count);

		const secondClip = await createLinkedStudioProject({
			db: env.STUDIO_DB,
			tenantRef,
			sourceProjectId,
			episodeId,
			clipNumber: 2,
			actorId: 'owner-1'
		});
		const afterSecond = await env.STUDIO_DB.prepare(
			'SELECT project_id, clip_number FROM studio_project_links WHERE tenant_ref = ? AND episode_id = ? ORDER BY clip_number'
		)
			.bind(tenantRef, episodeId)
			.all<{ project_id: string; clip_number: number }>();
		expect(afterSecond.results).toEqual([
			{ project_id: firstClip, clip_number: 1 },
			{ project_id: secondClip, clip_number: 2 }
		]);
	});
});
