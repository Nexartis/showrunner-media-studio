// SPDX-License-Identifier: MIT
import { json, type RequestHandler } from '@sveltejs/kit';

import { isResponse, localApiError, requireLocalControlPlane } from '../_control-plane';
import {
	MAX_LOCAL_JSON_BYTES,
	RequestBodyError,
	readBoundedJson
} from '$lib/server/local-request-guard';
import { SAFE_SEGMENT_PATTERN } from '$lib/server/safe-segment';
import { ControlPlaneConflictError } from '$lib/server/local-sqlite/errors';
import { COMPILATION_DRAFT_SCHEMA } from '$lib/compilation/draft';
import { DJ_MIX_DRAFT_SCHEMA } from '$lib/dj-mix/contracts';
import { PUBLISHING_DRAFT_SCHEMA } from '$lib/publishing/release';

const COMPILATION_DRAFT_SCHEMA_PREFIX = COMPILATION_DRAFT_SCHEMA.slice(
	0,
	COMPILATION_DRAFT_SCHEMA.lastIndexOf('/') + 1
);

/**
 * Schema identity is compared on a normalized value so an alias
 * (`AIMVS-compilation-draft/v1`, a zero-width suffix, …) cannot append an
 * unmanaged "latest" revision that bricks the project for the typed endpoint.
 */
function normalizeSchema(value: string): string {
	return value
		.replace(/[\u200b-\u200d\u2060\ufeff]/g, '')
		.trim()
		.toLowerCase();
}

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
		body = (await readBoundedJson(event.request, MAX_LOCAL_JSON_BYTES)) as Record<string, unknown>;
	} catch (error) {
		if (error instanceof RequestBodyError)
			return localApiError(error.errorClass, error.status, error.message);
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
	const expectedRevision = body.expectedRevision;
	if (
		expectedRevision !== undefined &&
		(typeof expectedRevision !== 'number' ||
			!Number.isSafeInteger(expectedRevision) ||
			expectedRevision < 0)
	)
		return localApiError(
			'local_draft_revision_invalid',
			400,
			'Expected revision must be a non-negative integer'
		);
	const replayIfUnchanged = body.replayIfUnchanged === true;
	let project = context.store.getProject(projectId);
	if (project && project.tenantRef !== context.tenantRef) {
		return localApiError('local_draft_tenant_mismatch', 403, 'Project belongs to another tenant');
	}
	const previous = context.store.getLatestSpec(projectId);
	if (
		previous &&
		[COMPILATION_DRAFT_SCHEMA, DJ_MIX_DRAFT_SCHEMA, PUBLISHING_DRAFT_SCHEMA].includes(
			previous.schema
		) &&
		normalizeSchema(schema) !== normalizeSchema(previous.schema)
	)
		return localApiError(
			'project_draft_kind_conflict',
			409,
			`Project ${projectId} holds a ${previous.schema} draft and cannot be saved as ${schema}`
		);
	if (normalizeSchema(schema).startsWith(COMPILATION_DRAFT_SCHEMA_PREFIX))
		return localApiError(
			'compilation_draft_revision_required',
			409,
			'Use the typed compilation endpoint with an expected revision; generic draft writes cannot create or replace a compilation draft'
		);
	const djMixSchemaPrefix = DJ_MIX_DRAFT_SCHEMA.slice(0, DJ_MIX_DRAFT_SCHEMA.lastIndexOf('/') + 1);
	if (normalizeSchema(schema).startsWith(djMixSchemaPrefix))
		return localApiError(
			'dj_mix_draft_revision_required',
			409,
			'Use the typed DJ mix endpoint with an expected revision; generic draft writes cannot create or replace a DJ mix draft'
		);
	const publishingPrefix = PUBLISHING_DRAFT_SCHEMA.slice(
		0,
		PUBLISHING_DRAFT_SCHEMA.lastIndexOf('/') + 1
	);
	if (normalizeSchema(schema).startsWith(publishingPrefix))
		return localApiError(
			'publishing_revision_required',
			409,
			'Use the typed Publishing endpoint with a verified package and expected revision.'
		);
	project ??= context.store.createProject({ id: projectId, tenantRef: context.tenantRef, name });
	try {
		const spec = context.store.appendImmutableSpec({
			projectId,
			schema,
			spec: body.spec,
			...(expectedRevision === undefined ? {} : { expectedRevision }),
			...(replayIfUnchanged ? { replayIfUnchanged: true } : {})
		});
		return json({ ok: true, project, spec }, { status: 201 });
	} catch (error) {
		// A caller-side revision race is a 409, not an internal failure. The
		// class name is route-specific so clients can distinguish it from the
		// typed compilation endpoint's `expected_project_revision_mismatch`.
		if (error instanceof ControlPlaneConflictError)
			return localApiError(
				'studio_draft_revision_conflict',
				409,
				'Draft changed elsewhere. Reload before saving; your edits have not been overwritten.'
			);
		throw error;
	}
};
