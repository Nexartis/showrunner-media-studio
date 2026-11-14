import { json, type RequestHandler } from '@sveltejs/kit';

import { isResponse, localApiError, requireLocalControlPlane } from '../_control-plane';
import { SAFE_SEGMENT_PATTERN } from '$lib/server/safe-segment';
import { COMPILATION_DRAFT_SCHEMA, compilationDraftSchema } from '$lib/compilation/draft';

export const GET: RequestHandler = (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	const projectId = event.url.searchParams.get('projectId') ?? '';
	if (!SAFE_SEGMENT_PATTERN.test(projectId))
		return localApiError('local_draft_project_invalid', 400, 'Project ID is invalid');
	const project = context.store.getProject(projectId);
	if (!project) return json({ ok: true, project: null, spec: null });
	if (project.tenantRef !== context.tenantRef) {
		return localApiError('local_draft_tenant_mismatch', 403, 'Project belongs to another tenant');
	}
	return json({ ok: true, project, spec: context.store.getLatestSpec(projectId) ?? null });
};

export const PUT: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	let body: Record<string, unknown>;
	try {
		body = (await event.request.json()) as Record<string, unknown>;
	} catch {
		return localApiError('local_draft_request_invalid', 400, 'Draft request must be JSON');
	}
	const projectId = typeof body.projectId === 'string' ? body.projectId : '';
	const name = typeof body.name === 'string' ? body.name.trim() : '';
	const schema = typeof body.schema === 'string' ? body.schema.trim() : '';
	if (!SAFE_SEGMENT_PATTERN.test(projectId) || !name || !schema || !Object.hasOwn(body, 'spec')) {
		return localApiError(
			'local_draft_request_invalid',
			400,
			'Project, name, schema, and spec are required'
		);
	}
	let project = context.store.getProject(projectId);
	if (project && project.tenantRef !== context.tenantRef) {
		return localApiError('local_draft_tenant_mismatch', 403, 'Project belongs to another tenant');
	}
	const previous = context.store.getLatestSpec(projectId);
	if (previous?.schema === COMPILATION_DRAFT_SCHEMA)
		return localApiError(
			'compilation_draft_revision_required',
			409,
			'Use the typed compilation endpoint with an expected revision; generic draft writes cannot replace an existing compilation'
		);
	if (schema === COMPILATION_DRAFT_SCHEMA && !compilationDraftSchema.safeParse(body.spec).success)
		return localApiError('compilation_draft_invalid', 400, 'Invalid compilation draft');
	project ??= context.store.createProject({ id: projectId, tenantRef: context.tenantRef, name });
	const spec = context.store.appendImmutableSpec({ projectId, schema, spec: body.spec });
	return json({ ok: true, project, spec }, { status: 201 });
};
