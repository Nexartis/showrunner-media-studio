<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { Badge } from '$lib/components/ui';
	import type { GenerationState } from '$lib/server/generation';

	interface Props {
		state: GenerationState;
	}

	let { state }: Props = $props();

	const labels: Record<GenerationState, string> = {
		draft: 'Draft',
		validating: 'Checking brief',
		admitted: 'Ready to submit',
		refused: 'Needs attention',
		submission_started: 'Submitting once',
		submitted: 'Submitted',
		submission_unknown: 'Response unknown',
		queued: 'Queued',
		running: 'Generating',
		succeeded_pending_ingest: 'Output received',
		ingesting: 'Securing output',
		ready_for_review: 'Ready for review',
		approved: 'Approved',
		rejected: 'Rejected',
		cancel_requested: 'Cancelling',
		cancelled: 'Cancelled',
		cancellation_unknown: 'Cancellation unknown',
		failed: 'Failed',
		expired: 'Expired',
		ingest_failed: 'Ingest failed',
		quarantined: 'Quarantined'
	};

	function tone(
		value: GenerationState
	): 'default' | 'success' | 'warning' | 'error' | 'info' | 'pending' {
		if (value === 'ready_for_review' || value === 'approved') return 'success';
		if (value === 'submission_unknown' || value === 'cancellation_unknown') return 'warning';
		if (['failed', 'expired', 'ingest_failed', 'quarantined', 'refused'].includes(value))
			return 'error';
		if (['queued', 'running', 'ingesting', 'succeeded_pending_ingest'].includes(value))
			return 'pending';
		if (value === 'submitted' || value === 'admitted') return 'info';
		return 'default';
	}
</script>

<Badge status={tone(state)} size="md">{labels[state]}</Badge>
