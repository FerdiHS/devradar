import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const RELEASE_PLEASE_MARKER =
	'This PR was generated with [Release Please](https://github.com/googleapis/release-please).';
const SHA_PATTERN = /^[0-9a-f]{40}$/i;

function isObject(value) {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isSha(value) {
	return typeof value === 'string' && SHA_PATTERN.test(value);
}

function hasValidLabels(pullRequest) {
	return (
		Array.isArray(pullRequest.labels) &&
		pullRequest.labels.every(
			(label) => isObject(label) && typeof label.name === 'string',
		)
	);
}

function matchesExpectedPullRequest(pullRequest, expected) {
	return (
		isObject(pullRequest) &&
		Number.isSafeInteger(pullRequest.number) &&
		pullRequest.number > 0 &&
		pullRequest.state === 'open' &&
		pullRequest.draft === false &&
		pullRequest.base?.ref === expected.baseRef &&
		pullRequest.base?.repo?.full_name?.toLowerCase() ===
			expected.repository.toLowerCase() &&
		pullRequest.head?.ref === expected.headRef &&
		pullRequest.head?.repo?.full_name?.toLowerCase() ===
			expected.repository.toLowerCase() &&
		pullRequest.user?.login === expected.authorLogin &&
		isSha(pullRequest.base?.sha) &&
		isSha(pullRequest.head?.sha) &&
		typeof pullRequest.body === 'string' &&
		pullRequest.body.includes(expected.marker) &&
		hasValidLabels(pullRequest)
	);
}

function flattenPullRequests(pulls) {
	if (!Array.isArray(pulls)) {
		return undefined;
	}

	let flattened;
	if (pulls.every(Array.isArray)) {
		flattened = pulls.flat();
	} else if (pulls.some(Array.isArray)) {
		return undefined;
	} else {
		flattened = pulls;
	}

	if (
		!flattened.every(
			(pullRequest) =>
				isObject(pullRequest) &&
				isObject(pullRequest.head) &&
				typeof pullRequest.head.ref === 'string',
		)
	) {
		return undefined;
	}

	return flattened;
}

function validComparison(comparison, baseSha, headSha) {
	if (
		!isObject(comparison) ||
		comparison.base_commit?.sha !== baseSha ||
		comparison.head_commit?.sha !== headSha ||
		!Number.isSafeInteger(comparison.ahead_by) ||
		comparison.ahead_by < 0 ||
		!Number.isSafeInteger(comparison.behind_by) ||
		comparison.behind_by < 0
	) {
		return false;
	}

	if (comparison.status === 'identical') {
		return comparison.ahead_by === 0 && comparison.behind_by === 0;
	}
	if (comparison.status === 'ahead') {
		return comparison.ahead_by > 0 && comparison.behind_by === 0;
	}
	if (comparison.status === 'behind') {
		return comparison.ahead_by === 0 && comparison.behind_by > 0;
	}
	if (comparison.status === 'diverged') {
		return comparison.ahead_by > 0 && comparison.behind_by > 0;
	}

	return false;
}

export function findReleasePleaseCandidate(pulls, expected) {
	const flattenedPulls = flattenPullRequests(pulls);
	if (
		!flattenedPulls ||
		!isObject(expected) ||
		typeof expected.repository !== 'string' ||
		typeof expected.baseRef !== 'string' ||
		typeof expected.headRef !== 'string' ||
		typeof expected.authorLogin !== 'string' ||
		typeof expected.marker !== 'string'
	) {
		return { status: 'invalid' };
	}

	const candidates = flattenedPulls.filter(
		(pullRequest) => pullRequest?.head?.ref === expected.headRef,
	);
	if (candidates.length === 0) {
		return { status: 'missing' };
	}
	if (candidates.length > 1) {
		return { status: 'ambiguous' };
	}
	if (!matchesExpectedPullRequest(candidates[0], expected)) {
		return { status: 'invalid' };
	}

	return { status: 'candidate', pullRequest: candidates[0] };
}

export function decideBranchUpdate(
	pullRequest,
	{ observedBaseSha, comparison },
) {
	if (
		!isObject(pullRequest) ||
		!isSha(observedBaseSha) ||
		pullRequest.base?.sha !== observedBaseSha ||
		!isSha(pullRequest.head?.sha) ||
		!validComparison(comparison, observedBaseSha, pullRequest.head.sha)
	) {
		return { status: 'invalid' };
	}
	if (comparison.behind_by === 0) {
		return { status: 'current' };
	}
	if (
		!hasValidLabels(pullRequest) ||
		pullRequest.labels.some((label) => label.name === 'release: ready')
	) {
		return { status: 'refuse-approved' };
	}

	return {
		status: 'update',
		pullNumber: pullRequest.number,
		expectedHeadSha: pullRequest.head.sha,
		observedBaseSha,
	};
}

function hasSameReleaseIdentity(original, updated) {
	return (
		isObject(original) &&
		isObject(updated) &&
		original.number === updated.number &&
		original.state === 'open' &&
		updated.state === 'open' &&
		original.draft === false &&
		updated.draft === false &&
		original.base?.ref === updated.base?.ref &&
		original.base?.repo?.full_name?.toLowerCase() ===
			updated.base?.repo?.full_name?.toLowerCase() &&
		original.head?.ref === updated.head?.ref &&
		original.head?.repo?.full_name?.toLowerCase() ===
			updated.head?.repo?.full_name?.toLowerCase() &&
		original.user?.login === updated.user?.login &&
		typeof updated.body === 'string' &&
		updated.body.includes(RELEASE_PLEASE_MARKER) &&
		hasValidLabels(updated)
	);
}

export function verifyBranchUpdate({
	originalPullRequest,
	updatedPullRequest,
	observedBaseSha,
	currentBaseSha,
	comparison,
}) {
	if (
		!hasSameReleaseIdentity(originalPullRequest, updatedPullRequest) ||
		!isSha(observedBaseSha) ||
		!isSha(currentBaseSha) ||
		!isSha(originalPullRequest.head?.sha) ||
		!isSha(updatedPullRequest.head?.sha)
	) {
		return { status: 'invalid' };
	}
	if (currentBaseSha !== observedBaseSha) {
		return { status: 'base-moved' };
	}
	if (
		updatedPullRequest.labels.some(
			(label) => label.name === 'release: ready',
		)
	) {
		return { status: 'approval-present' };
	}
	if (updatedPullRequest.head.sha === originalPullRequest.head.sha) {
		return { status: 'pending' };
	}
	if (
		updatedPullRequest.base?.sha !== observedBaseSha ||
		!validComparison(
			comparison,
			observedBaseSha,
			updatedPullRequest.head.sha,
		)
	) {
		return { status: 'invalid' };
	}
	if (comparison.behind_by > 0) {
		return { status: 'pending' };
	}

	return { status: 'complete' };
}

function runCli() {
	const operation = process.argv[2];
	const input = JSON.parse(readFileSync(0, 'utf8'));
	let result;

	if (operation === 'candidate') {
		result = findReleasePleaseCandidate(input.pulls, input.expected);
	} else if (operation === 'decide') {
		result = decideBranchUpdate(input.pullRequest, input);
	} else if (operation === 'verify') {
		result = verifyBranchUpdate(input);
	} else {
		result = { status: 'invalid' };
	}

	process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	try {
		runCli();
	} catch {
		process.stdout.write('{"status":"invalid"}\n');
		process.exitCode = 1;
	}
}
