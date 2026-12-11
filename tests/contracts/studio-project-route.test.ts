// SPDX-License-Identifier: MIT
import type { D1Database, D1PreparedStatement, D1Result } from '@cloudflare/workers-types';
import { describe, expect, it } from 'vitest';

import { GET, POST } from '../../src/routes/api/projects/+server';

describe('cloud project identity route', () => {
	it('rejects a caller-chosen ID without creating or claiming it', async () => {
		const db = new ProjectDbFixture();
		const guessedProjectId = `project-${crypto.randomUUID()}`;
		const response = await POST(
			projectEvent({
				method: 'POST',
				db,
				body: { projectId: guessedProjectId }
			})
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			ok: false,
			error_class: 'studio_project_id_server_issued'
		});
		expect(db.projectIds).not.toContain(guessedProjectId);
	});

	it('creates an unguessable server ID and authorizes it through a read-only GET', async () => {
		const db = new ProjectDbFixture();
		const createResponse = await POST(projectEvent({ method: 'POST', db }));

		expect(createResponse.status).toBe(201);
		const created = (await createResponse.json()) as { projectId: string; role: string };
		expect(created).toMatchObject({ role: 'owner' });
		expect(created.projectId).toMatch(
			/^project-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
		);
		expect(db.projectIds).toEqual([created.projectId]);

		const authorizeResponse = await GET(
			projectEvent({ method: 'GET', db, projectId: created.projectId })
		);
		expect(authorizeResponse.status).toBe(200);
		expect(await authorizeResponse.json()).toMatchObject({
			ok: true,
			projectId: created.projectId,
			role: 'owner'
		});
		expect(db.projectIds).toEqual([created.projectId]);

		const missingResponse = await GET(
			projectEvent({ method: 'GET', db, projectId: `project-${crypto.randomUUID()}` })
		);
		expect(missingResponse.status).toBe(404);
		expect(db.projectIds).toEqual([created.projectId]);
	});
});

function projectEvent(input: {
	method: 'GET' | 'POST';
	db: ProjectDbFixture;
	projectId?: string;
	body?: Record<string, unknown>;
}) {
	const url = new URL('http://127.0.0.1/api/projects');
	if (input.projectId) url.searchParams.set('projectId', input.projectId);
	const request = new Request(url, {
		method: input.method,
		...(input.body
			? {
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(input.body)
				}
			: {})
	});
	return {
		url,
		request,
		platform: { env: { STUDIO_DB: input.db as unknown as D1Database } },
		locals: {
			user: {
				isAuthenticated: true,
				id: 'route-owner',
				email: 'owner@example.test',
				roles: ['showrunner']
			},
			tenantRef: 'tenant-route'
		}
	} as unknown as Parameters<typeof POST>[0];
}

class ProjectDbFixture {
	readonly #projects = new Set<string>();
	readonly #members = new Map<string, string>();

	get projectIds(): string[] {
		return [...this.#projects].map((key) => key.slice(key.indexOf('\u0000') + 1));
	}

	prepare(sql: string): D1PreparedStatement {
		return new ProjectStatementFixture(this, sql) as unknown as D1PreparedStatement;
	}

	async batch(statements: D1PreparedStatement[]): Promise<D1Result[]> {
		return Promise.all(
			statements.map(
				(statement) => (statement as unknown as ProjectStatementFixture).run() as Promise<D1Result>
			)
		);
	}

	insertProject(tenantRef: string, projectId: string): void {
		const key = `${tenantRef}\u0000${projectId}`;
		if (this.#projects.has(key)) throw new Error('duplicate project');
		this.#projects.add(key);
	}

	insertMember(tenantRef: string, projectId: string, actorId: string, role: string): void {
		this.#members.set(`${tenantRef}\u0000${projectId}\u0000${actorId}`, role);
	}

	role(tenantRef: string, projectId: string, actorId: string): string | null {
		return this.#members.get(`${tenantRef}\u0000${projectId}\u0000${actorId}`) ?? null;
	}
}

class ProjectStatementFixture {
	#values: unknown[] = [];

	constructor(
		private readonly db: ProjectDbFixture,
		private readonly sql: string
	) {}

	bind(...values: unknown[]): this {
		this.#values = values;
		return this;
	}

	async first<T>(): Promise<T | null> {
		if (!this.sql.startsWith('SELECT role FROM studio_project_members')) {
			throw new Error(`Unexpected fixture query: ${this.sql}`);
		}
		const role = this.db.role(
			String(this.#values[0]),
			String(this.#values[1]),
			String(this.#values[2])
		);
		return (role ? { role } : null) as T | null;
	}

	async run(): Promise<D1Result> {
		if (this.sql.startsWith('INSERT INTO studio_projects')) {
			this.db.insertProject(String(this.#values[0]), String(this.#values[1]));
		} else if (this.sql.startsWith('INSERT INTO studio_project_members')) {
			this.db.insertMember(
				String(this.#values[0]),
				String(this.#values[1]),
				String(this.#values[2]),
				String(this.#values[3])
			);
		} else {
			throw new Error(`Unexpected fixture statement: ${this.sql}`);
		}
		return { success: true, meta: { changes: 1 }, results: [] } as unknown as D1Result;
	}
}
