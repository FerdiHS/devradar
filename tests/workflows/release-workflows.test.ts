import { execFileSync } from 'node:child_process';
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
// @ts-expect-error The trusted workflow helper intentionally has no TypeScript declaration.
import { evaluateReleaseApproval as importedEvaluateReleaseApproval } from '../../.github/scripts/release-please-approval.mjs';

type CheckRun = {
	name: string;
	status: string;
	conclusion: string | null;
	check_suite?: { id?: unknown } | null;
	app?: { id?: number | null; slug?: string | null } | null;
	completed_at?: string;
	started_at?: string;
};

type WorkflowRun = {
	id?: unknown;
	workflow_id?: unknown;
	path?: unknown;
	name?: unknown;
	event?: unknown;
	head_sha?: unknown;
	check_suite_id?: unknown;
	repository?: { full_name?: unknown } | null;
};

type CommitStatus = {
	context: string;
	state: string;
	created_at?: string;
	updated_at?: string;
};

type ApprovalInput = {
	action: string;
	labelName: string;
	actorLogin: string;
	repository: string;
	baseRef: string;
	headRepository: string;
	headRef: string;
	headSha: string;
	authorLogin: string;
	draft: boolean;
	body?: string | null;
	releasePleaseAppSlug: string;
	checkRuns: CheckRun[];
	statuses: CommitStatus[];
	currentWorkflowRun?: WorkflowRun | null;
	workflowRuns?: WorkflowRun[];
};

type ApprovalDecision = {
	decision: string;
	reason?: string;
};

type ReleasePleaseWorkflow = {
	permissions?: Record<string, string>;
	jobs?: Record<
		string,
		| {
				steps?: Array<{
					uses?: string;
					with?: Record<string, unknown>;
					if?: string;
					name?: string;
					run?: string;
				}>;
		  }
		| undefined
	>;
};

type EvaluateReleaseApproval = (input: ApprovalInput) => ApprovalDecision;

type ApprovalShellFixture = {
	callsPath: string;
	directory: string;
	eventPath: string;
	outputPath: string;
	path: string;
	scenario: string;
};

type BranchSyncShellFixture = {
	callsPath: string;
	curlCallsPath: string;
	directory: string;
	outputPath: string;
	summaryPath: string;
};

type BranchSyncPullRequest = {
	number: number;
	state: string;
	draft: boolean;
	body: string;
	base: { ref: string; sha: string; repo: { full_name: string } };
	head: { ref: string; sha: string; repo: { full_name: string } };
	user: { login: string };
	labels: Array<{ name: string }>;
};

type BranchSyncExpected = {
	repository: string;
	baseRef: string;
	headRef: string;
	authorLogin: string;
	marker: string;
};

type BranchComparison = {
	status: string;
	ahead_by: number;
	behind_by: number;
	base_commit: { sha: string };
	merge_base_commit: { sha: string };
	total_commits: number;
	commits: Array<{ sha: string }>;
};

type BranchSyncPolicy = {
	findReleasePleaseCandidate: (
		pulls: unknown,
		expected: BranchSyncExpected,
	) => { status: string; pullRequest?: BranchSyncPullRequest };
	decideBranchUpdate: (
		pullRequest: BranchSyncPullRequest,
		input: { observedBaseSha: string; comparison: BranchComparison },
	) => { status: string; [key: string]: unknown };
	verifyBranchUpdate: (input: {
		originalPullRequest: BranchSyncPullRequest;
		updatedPullRequest: BranchSyncPullRequest;
		observedBaseSha: string;
		currentBaseSha: string;
		comparison: BranchComparison;
	}) => { status: string };
};

const evaluateReleaseApproval =
	importedEvaluateReleaseApproval as EvaluateReleaseApproval;
const importedBranchSyncPolicy: unknown =
	// @ts-expect-error The trusted workflow helper intentionally has no TypeScript declaration.
	await import('../../.github/scripts/release-please-branch-sync.mjs');
const { decideBranchUpdate, findReleasePleaseCandidate, verifyBranchUpdate } =
	importedBranchSyncPolicy as BranchSyncPolicy;

const repositoryRoot = process.cwd();
const releasePleaseWorkflow = parse(
	readFileSync(
		join(repositoryRoot, '.github/workflows/release-please.yml'),
		'utf8',
	),
) as ReleasePleaseWorkflow;
const versionSyncWorkflow = readFileSync(
	join(repositoryRoot, '.github/workflows/release-please-version-sync.yml'),
	'utf8',
);
const approvalWorkflow = readFileSync(
	join(repositoryRoot, '.github/workflows/release-please-approval.yml'),
	'utf8',
);
const approvalWorkflowConfig = parse(approvalWorkflow) as ReleasePleaseWorkflow;
const versionSyncWorkflowConfig = parse(
	versionSyncWorkflow,
) as ReleasePleaseWorkflow;
const branchSyncWorkflow = readFileSync(
	join(repositoryRoot, '.github/workflows/release-please-branch-sync.yml'),
	'utf8',
);
const branchSyncWorkflowConfig = parse(
	branchSyncWorkflow,
) as ReleasePleaseWorkflow & {
	name?: string;
	on?: Record<string, unknown>;
	concurrency?: { group?: string; 'cancel-in-progress'?: boolean };
};
const approvalPolicy = readFileSync(
	join(repositoryRoot, '.github/scripts/release-please-approval.mjs'),
	'utf8',
);
const RELEASE_PLEASE_MARKER =
	'This PR was generated with [Release Please](https://github.com/googleapis/release-please).';
const RELEASE_PLEASE_BODY = `${RELEASE_PLEASE_MARKER} See [documentation](https://github.com/googleapis/release-please).`;
const APPROVAL_WORKFLOW_PATH = '.github/workflows/release-please-approval.yml';
const APPROVAL_WORKFLOW_NAME = 'Release Please approval';
const APPROVAL_WORKFLOW_EVENT = 'pull_request_target';

function appTokenSteps(workflow: ReleasePleaseWorkflow) {
	return Object.values(workflow.jobs ?? {})
		.flatMap((job) => job?.steps ?? [])
		.filter((step) =>
			step.uses?.startsWith('actions/create-github-app-token@'),
		);
}

function validWorkflowRun(override: Partial<WorkflowRun> = {}): WorkflowRun {
	return {
		id: 100,
		workflow_id: 200,
		path: APPROVAL_WORKFLOW_PATH,
		name: APPROVAL_WORKFLOW_NAME,
		event: APPROVAL_WORKFLOW_EVENT,
		head_sha: '0123456789abcdef',
		check_suite_id: 123,
		repository: { full_name: 'FerdiHS/devradar' },
		...override,
	};
}

function extractRunStep(workflow: string, stepName: string) {
	const lines = workflow.split('\n');
	const nameIndex = lines.findIndex(
		(line) => line.trim() === `- name: ${stepName}`,
	);

	if (nameIndex === -1) {
		throw new Error(`Workflow step not found: ${stepName}`);
	}

	let runIndex = nameIndex + 1;
	while (runIndex < lines.length) {
		const line = lines[runIndex];
		if (line !== undefined && /^\s*run: \|$/.test(line)) {
			break;
		}
		runIndex += 1;
	}

	const runLine = lines[runIndex];
	if (runLine === undefined) {
		throw new Error(`Run block not found for: ${stepName}`);
	}

	const runIndent = runLine.match(/^\s*/)?.[0].length ?? 0;
	const indentedBody: string[] = [];

	for (let index = runIndex + 1; index < lines.length; index += 1) {
		const line = lines[index];
		if (line === undefined) {
			continue;
		}
		const indent = line.match(/^\s*/)?.[0].length ?? 0;

		if (line.length > 0 && indent <= runIndent) {
			break;
		}

		indentedBody.push(line);
	}

	const bodyIndent =
		indentedBody.find((line) => line.trim().length > 0)?.match(/^\s*/)?.[0]
			.length ?? 0;

	return indentedBody
		.map((line) => line.slice(Math.min(bodyIndent, line.length)))
		.join('\n')
		.trimEnd();
}

function runBash(
	script: string,
	cwd: string,
	env: Record<string, string | undefined> = {},
) {
	return execFileSync('/bin/bash', ['-euo', 'pipefail', '-c', script], {
		cwd,
		env: testEnvironment(env),
		encoding: 'utf8',
		stdio: 'pipe',
	});
}

function testEnvironment(overrides: Record<string, string | undefined> = {}) {
	return {
		...Object.fromEntries(
			Object.entries(process.env).filter(
				([key]) => !key.startsWith('GIT_'),
			),
		),
		...overrides,
	};
}

function git(cwd: string, args: string[]) {
	return execFileSync('git', args, {
		cwd,
		env: testEnvironment(),
		encoding: 'utf8',
		stdio: 'pipe',
	}).trim();
}

function readWorkflowOutputs(path: string) {
	const outputs = Object.fromEntries(
		readFileSync(path, 'utf8')
			.trim()
			.split('\n')
			.filter(Boolean)
			.map((line) => {
				const separator = line.indexOf('=');
				return [line.slice(0, separator), line.slice(separator + 1)];
			}),
	);

	return {
		decision: outputs.decision ?? '',
		operational_failure: outputs.operational_failure ?? '',
		reason: outputs.reason ?? '',
	};
}

function readWorkflowOutputMap(path: string) {
	return Object.fromEntries(
		readFileSync(path, 'utf8')
			.trim()
			.split('\n')
			.filter(Boolean)
			.map((line) => {
				const separator = line.indexOf('=');
				return [line.slice(0, separator), line.slice(separator + 1)];
			}),
	);
}

function createApprovalShellFixture(scenario: string) {
	const directory = mkdtempSync(
		join(tmpdir(), 'devradar-approval-workflow-'),
	);
	const binDirectory = join(directory, 'bin');
	const callsPath = join(directory, 'gh-calls.log');
	const eventPath = join(directory, 'event.json');
	const outputPath = join(directory, 'output.txt');
	const ghPath = join(binDirectory, 'gh');

	mkdirSync(binDirectory);
	writeFileSync(
		ghPath,
		`#!/bin/bash
set -euo pipefail

printf '%s\\n' "$*" >> "$GH_CALLS"

case "$*" in
  *actions/workflows/*/runs*)
    if [ "$GH_SCENARIO" = 'workflow-runs-api-failure' ]; then
      echo 'HTTP 503' >&2
      exit 1
    fi
    if [ "$GH_SCENARIO" = 'malformed-workflow-runs-page' ]; then
      printf '%s\n' '[{"total_count":3}]'
      exit 0
    fi
    printf '%s\n' '[{"total_count":3,"workflow_runs":[{"id":123456,"workflow_id":789,"path":".github/workflows/release-please-approval.yml","name":"Release Please approval","event":"pull_request_target","head_sha":"head-sha","check_suite_id":123,"repository":{"full_name":"FerdiHS/devradar"}},{"id":123457,"workflow_id":789,"path":".github/workflows/release-please-approval.yml","name":"Release Please approval","event":"pull_request_target","head_sha":"head-sha","check_suite_id":124,"repository":{"full_name":"FerdiHS/devradar"}}]},{"total_count":3,"workflow_runs":[{"id":123458,"workflow_id":789,"path":".github/workflows/release-please-approval.yml","name":"Release Please approval","event":"pull_request_target","head_sha":"head-sha","check_suite_id":125,"repository":{"full_name":"FerdiHS/devradar"}}]}]'
    exit 0
    ;;
  *actions/runs*)
    if [ "$GH_SCENARIO" = 'missing-workflow-run' ]; then
      echo 'HTTP 404' >&2
      exit 1
    fi
    if [ "$GH_SCENARIO" = 'malformed-workflow-run' ]; then
      printf '%s\n' '{"check_suite_id":null}'
      exit 0
    fi
    if [ "$GH_SCENARIO" = 'malformed-workflow-id' ]; then
      printf '%s\n' '{"id":123456,"workflow_id":"bad","path":".github/workflows/release-please-approval.yml","name":"Release Please approval","event":"pull_request_target","head_sha":"head-sha","check_suite_id":123,"repository":{"full_name":"FerdiHS/devradar"}}'
      exit 0
    fi
    if [ "$GH_SCENARIO" = 'unsafe-workflow-id' ]; then
      printf '%s\n' '{"id":123456,"workflow_id":9007199254740992,"path":".github/workflows/release-please-approval.yml","name":"Release Please approval","event":"pull_request_target","head_sha":"head-sha","check_suite_id":123,"repository":{"full_name":"FerdiHS/devradar"}}'
      exit 0
    fi
    if [ "$GH_SCENARIO" = 'malformed-workflow-suite' ]; then
      printf '%s\n' '{"id":123456,"workflow_id":789,"path":".github/workflows/release-please-approval.yml","name":"Release Please approval","event":"pull_request_target","head_sha":"head-sha","check_suite_id":"bad","repository":{"full_name":"FerdiHS/devradar"}}'
      exit 0
    fi
    printf '%s\n' '{"id":123456,"workflow_id":789,"path":".github/workflows/release-please-approval.yml","name":"Release Please approval","event":"pull_request_target","head_sha":"head-sha","check_suite_id":123,"repository":{"full_name":"FerdiHS/devradar"}}'
    exit 0
    ;;
  *check-runs*)
    if [ "$GH_SCENARIO" = 'check-api-failure' ]; then
      echo 'HTTP 503' >&2
      exit 1
    fi
    if [ "$GH_SCENARIO" = 'current-check-failure' ]; then
      printf '%s\\n' '[{"check_runs":[{"name":"Quality checks - Node.js 22.13.0","status":"completed","conclusion":"failure","check_suite":{"id":900},"completed_at":"2026-07-31T01:00:00Z"},{"name":"Quality checks - Node.js 24.x","status":"completed","conclusion":"success","check_suite":{"id":900},"completed_at":"2026-07-31T01:00:00Z"}]}]'
      exit 0
    fi
    if [ "$GH_SCENARIO" = 'external-check-failure' ]; then
      printf '%s\\n' '[{"check_runs":[{"name":"Quality checks - Node.js 22.13.0","status":"completed","conclusion":"success","check_suite":{"id":900},"completed_at":"2026-07-31T00:00:00Z"},{"name":"Quality checks - Node.js 24.x","status":"completed","conclusion":"success","check_suite":{"id":900},"completed_at":"2026-07-31T00:00:00Z"},{"name":"Security scan","status":"completed","conclusion":"failure","check_suite":{"id":456},"completed_at":"2026-07-31T01:00:00Z"}]}]'
      exit 0
    fi
    if [ "$GH_SCENARIO" = 'external-check-pending' ]; then
      printf '%s\\n' '[{"check_runs":[{"name":"Quality checks - Node.js 22.13.0","status":"completed","conclusion":"success","check_suite":{"id":900},"completed_at":"2026-07-31T00:00:00Z"},{"name":"Quality checks - Node.js 24.x","status":"completed","conclusion":"success","check_suite":{"id":900},"completed_at":"2026-07-31T00:00:00Z"},{"name":"Security scan","status":"in_progress","conclusion":null,"check_suite":{"id":456},"started_at":"2026-07-31T01:00:00Z"}]}]'
      exit 0
    fi
    if [ "$GH_SCENARIO" = 'mutation-self-check' ]; then
      printf '%s\\n' '[{"check_runs":[{"name":"Quality checks - Node.js 22.13.0","status":"completed","conclusion":"success","check_suite":{"id":900},"completed_at":"2026-07-31T00:00:00Z"},{"name":"Quality checks - Node.js 24.x","status":"completed","conclusion":"success","check_suite":{"id":900},"completed_at":"2026-07-31T00:00:00Z"},{"name":"Approve Release Please","status":"in_progress","conclusion":null,"check_suite":{"id":123},"started_at":"2026-07-31T01:00:00Z"},{"name":"Apply Release Please approval decision","status":"in_progress","conclusion":null,"check_suite":{"id":123},"started_at":"2026-07-31T01:00:00Z"}]}]'
      exit 0
    fi
    if [ "$GH_SCENARIO" = 'mutation-historical-self-check' ]; then
      printf '%s\\n' '[{"check_runs":[{"name":"Quality checks - Node.js 22.13.0","status":"completed","conclusion":"success","check_suite":{"id":900},"completed_at":"2026-07-31T00:00:00Z"},{"name":"Quality checks - Node.js 24.x","status":"completed","conclusion":"success","check_suite":{"id":900},"completed_at":"2026-07-31T00:00:00Z"},{"name":"Apply Release Please approval decision","status":"in_progress","conclusion":null,"check_suite":{"id":124},"started_at":"2026-07-31T01:00:00Z"}]}]'
      exit 0
    fi
    if [ "$GH_SCENARIO" = 'same-name-collision' ]; then
      printf '%s\\n' '[{"check_runs":[{"name":"Quality checks - Node.js 22.13.0","status":"completed","conclusion":"success","check_suite":{"id":900},"completed_at":"2026-07-31T00:00:00Z"},{"name":"Quality checks - Node.js 24.x","status":"completed","conclusion":"success","check_suite":{"id":900},"completed_at":"2026-07-31T00:00:00Z"},{"name":"Approve Release Please","status":"completed","conclusion":"failure","check_suite":{"id":456},"completed_at":"2026-07-31T01:00:00Z"},{"name":"Approve Release Please","status":"in_progress","conclusion":null,"check_suite":{"id":123},"started_at":"2026-07-31T02:00:00Z"},{"name":"Apply Release Please approval decision","status":"completed","conclusion":"failure","check_suite":{"id":456},"completed_at":"2026-07-31T01:00:00Z"},{"name":"Apply Release Please approval decision","status":"in_progress","conclusion":null,"check_suite":{"id":123},"started_at":"2026-07-31T02:00:00Z"}]}]'
      exit 0
    fi
    printf '%s\\n' '[{"check_runs":[{"name":"Quality checks - Node.js 22.13.0","status":"completed","conclusion":"success","check_suite":{"id":900},"completed_at":"2026-07-31T00:00:00Z"},{"name":"Quality checks - Node.js 24.x","status":"completed","conclusion":"success","check_suite":{"id":900},"completed_at":"2026-07-31T00:00:00Z"}]}]'
    ;;
  *statuses*)
    if [ "$GH_SCENARIO" = 'status-api-failure' ]; then
      echo 'HTTP 503' >&2
      exit 1
    fi
    if [ "$GH_SCENARIO" = 'current-status-failure' ]; then
      printf '%s\\n' '[[{"context":"external-check","state":"failure","updated_at":"2026-07-31T01:00:00Z"}]]'
      exit 0
    fi
	    printf '%s\\n' '[[{"context":"external-check","state":"success","updated_at":"2026-07-31T00:00:00Z"}]]'
    ;;
  *'/merge'*)
    case "$GH_SCENARIO" in
      stale-head)
        echo 'HTTP 409' >&2
        exit 1
        ;;
      merge-api-failure)
        echo 'HTTP 500' >&2
        exit 1
        ;;
    esac
    printf '%s\\n' '{"merged":true}'
    ;;
  *'/pulls/'*)
    state='open'
    draft='false'
    base_ref='main'
    head_sha='head-sha'
    updated_at='2026-07-31T00:00:00Z'
    labels='[{"name":"release: ready"}]'
    body='This PR was generated with [Release Please](https://github.com/googleapis/release-please). See [documentation](https://github.com/googleapis/release-please).'
    body_field='"body":"'"$body"'",'
    case "$GH_SCENARIO" in
      current-base-changed)
        base_ref='release'
        ;;
      current-label-removed)
        labels='[]'
        ;;
      current-reopened)
        updated_at='2026-07-31T01:00:00Z'
        ;;
      current-draft)
        draft='true'
        ;;
      current-head-changed)
        head_sha='new-head-sha'
        ;;
      case-variant-body)
        body='THIS PR WAS GENERATED WITH [RELEASE PLEASE](HTTPS://GITHUB.COM/GOOGLEAPIS/RELEASE-PLEASE). SEE [DOCUMENTATION](HTTPS://GITHUB.COM/GOOGLEAPIS/RELEASE-PLEASE).'
        body_field='"body":"'"$body"'",'
        ;;
      current-null-body)
        body_field='"body":null,'
        ;;
      current-omitted-body)
        body_field=''
        ;;
    esac
    printf '%s\\n' '{"state":"'"$state"'","draft":'"$draft"',"base":{"ref":"'"$base_ref"'"},"head":{"repo":{"full_name":"FerdiHS/devradar"},"ref":"release-please--branches--main--components--devradar","sha":"'"$head_sha"'"},"user":{"login":"release-please[bot]"},'"$body_field"'"updated_at":"'"$updated_at"'","labels":'"$labels"'}'
    ;;
  *'/labels/'*)
    if [ "$GH_SCENARIO" = 'missing-label' ]; then
      echo 'HTTP 404' >&2
      exit 1
    fi
    if [ "$GH_SCENARIO" = 'label-delete-failure' ]; then
      echo 'HTTP 500' >&2
      exit 1
    fi
    printf '%s\\n' '{}'
    ;;
  *'git/refs/heads/'*)
    if [ "$GH_SCENARIO" = 'branch-delete-failure' ]; then
      echo 'HTTP 500' >&2
      exit 1
    fi
	    if [ "$GH_SCENARIO" = 'branch-already-absent' ]; then
	      echo 'HTTP 404' >&2
	      exit 1
	    fi
	    printf '%s\\n' '{}'
	    ;;
	  *'git/ref/heads/'*)
	    if [ "$GH_SCENARIO" = 'branch-already-absent' ]; then
	      echo 'HTTP 404' >&2
	      exit 1
	    fi
	    printf '%s\\n' '{}'
	    ;;
  *'/comments'*)
    if [ "$GH_SCENARIO" = 'comment-failure' ]; then
      echo 'HTTP 500' >&2
      exit 1
    fi
    printf '%s\\n' '{}'
	    ;;
	  *)
	    echo "Unexpected gh call: $*" >&2
	    exit 1
	    ;;
esac
`,
	);
	chmodSync(ghPath, 0o755);
	writeFileSync(
		eventPath,
		JSON.stringify({
			pull_request: {
				base: { ref: 'main', sha: 'base-sha' },
				head: {
					repo: { full_name: 'FerdiHS/devradar' },
					ref: 'release-please--branches--main--components--devradar',
					sha: 'head-sha',
				},
				user: { login: 'release-please[bot]' },
				draft: false,
				body: RELEASE_PLEASE_BODY,
				updated_at: '2026-07-31T00:00:00Z',
			},
		}),
	);

	return {
		callsPath,
		directory,
		eventPath,
		outputPath,
		path: `${binDirectory}:${process.env.PATH ?? ''}`,
		scenario,
	};
}

function createBranchSyncShellFixture() {
	const directory = mkdtempSync(join(tmpdir(), 'devradar-branch-sync-'));
	const binDirectory = join(directory, 'bin');
	const callsPath = join(directory, 'gh-calls.log');
	const curlCallsPath = join(directory, 'curl-calls.log');
	const outputPath = join(directory, 'output.txt');
	const summaryPath = join(directory, 'summary.txt');

	mkdirSync(binDirectory);
	const ghScript = [
		'#!/bin/bash',
		'set -euo pipefail',
		'printf \'%s\\n\' "$*" >> "$GH_CALLS"',
		'print_pulls() { if [ -n "${FAKE_PRS_PATH:-}" ]; then cat "$FAKE_PRS_PATH"; else printf \'%s\\n\' "$FAKE_PRS_JSON"; fi; }',
		'case "$*" in',
		"  *'pulls?state=open&per_page=100'*)",
		'    if [ "$GH_SCENARIO" = \'missing\' ]; then',
		"      printf '%s\\n' '[[]]'",
		'    elif [ "$GH_SCENARIO" = \'changed-head\' ] || [ "$GH_SCENARIO" = \'poll-complete\' ] || [ "$GH_SCENARIO" = \'approval-present\' ]; then',
		'      printf \'%s\\n\' "$FAKE_UPDATED_PRS_JSON"',
		'    else',
		'      print_pulls',
		'    fi',
		'    ;;',
		"  *'git/ref/heads/main'*)",
		'    if [ "$GH_SCENARIO" = \'poll-base-moved\' ]; then',
		'      printf \'%s\\n\' "$FAKE_MOVED_BASE_JSON"',
		'    else',
		'      printf \'%s\\n\' "$FAKE_BASE_JSON"',
		'    fi',
		'    ;;',
		"  *'/compare/'*)",
		'    if [ "$GH_SCENARIO" = \'api-failure\' ]; then',
		"      echo 'HTTP 503' >&2",
		'      exit 1',
		'    fi',
		'    if [ "$GH_SCENARIO" = \'current\' ]; then',
		'      printf \'%s\\n\' "$FAKE_CURRENT_COMPARISON_JSON"',
		'    elif [ "$GH_SCENARIO" = \'poll-complete\' ]; then',
		'      printf \'%s\\n\' "$FAKE_UPDATED_COMPARISON_JSON"',
		'    else',
		'      printf \'%s\\n\' "$FAKE_COMPARISON_JSON"',
		'    fi',
		'    ;;',
		'  *)',
		'    echo "Unexpected gh call: $*" >&2',
		'    exit 2',
		'    ;;',
		'esac',
	].join('\n');
	writeFileSync(join(binDirectory, 'gh'), ghScript, { mode: 0o755 });
	const curlScript = [
		'#!/bin/bash',
		'set -euo pipefail',
		'printf \'%s\\n\' "$*" >> "$CURL_CALLS"',
		'while [ "$#" -gt 0 ]; do',
		'  if [ "$1" = \'--output\' ]; then',
		'    : > "$2"',
		'    shift 2',
		'  else',
		'    shift',
		'  fi',
		'done',
		'if [ "$CURL_TRANSPORT_FAIL" = \'true\' ]; then',
		'  exit 7',
		'fi',
		'printf \'%s\' "$CURL_STATUS"',
	].join('\n');
	writeFileSync(join(binDirectory, 'curl'), curlScript, { mode: 0o755 });
	writeFileSync(join(binDirectory, 'sleep'), '#!/bin/bash\nexit 0\n', {
		mode: 0o755,
	});
	writeFileSync(callsPath, '');
	writeFileSync(curlCallsPath, '');

	return { callsPath, curlCallsPath, directory, outputPath, summaryPath };
}

function branchSyncEnvironment(
	fixture: BranchSyncShellFixture,
	overrides: Record<string, string | undefined> = {},
) {
	const pullRequest = validBranchSyncPullRequest();
	const updatedPullRequest = validBranchSyncPullRequest({
		head: { ...pullRequest.head, sha: BRANCH_SYNC_UPDATED_SHA },
	});
	const comparison = branchComparison();
	const currentComparison = branchComparison({
		status: 'ahead',
		ahead_by: 4,
		behind_by: 0,
	});
	const updatedComparison = branchComparison({
		status: 'ahead',
		ahead_by: 5,
		behind_by: 0,
	});

	return testEnvironment({
		PATH: `${join(fixture.directory, 'bin')}:${process.env.PATH ?? ''}`,
		GH_CALLS: fixture.callsPath,
		CURL_CALLS: fixture.curlCallsPath,
		GH_TOKEN: 'fixture-app-token',
		GH_SCENARIO: 'behind',
		FAKE_PRS_PATH: '',
		FAKE_PRS_JSON: JSON.stringify([[pullRequest]]),
		FAKE_UPDATED_PRS_JSON: JSON.stringify([[updatedPullRequest]]),
		FAKE_BASE_JSON: JSON.stringify({
			object: { sha: BRANCH_SYNC_BASE_SHA },
		}),
		FAKE_MOVED_BASE_JSON: JSON.stringify({
			object: { sha: 'd'.repeat(40) },
		}),
		FAKE_COMPARISON_JSON: JSON.stringify(comparison),
		FAKE_CURRENT_COMPARISON_JSON: JSON.stringify(currentComparison),
		FAKE_UPDATED_COMPARISON_JSON: JSON.stringify(updatedComparison),
		CURL_STATUS: '202',
		CURL_TRANSPORT_FAIL: 'false',
		GITHUB_OUTPUT: fixture.outputPath,
		GITHUB_STEP_SUMMARY: fixture.summaryPath,
		RUNNER_TEMP: fixture.directory,
		REPOSITORY: BRANCH_SYNC_REPOSITORY,
		RELEASE_PLEASE_APP_SLUG: 'ferdihs-release-please',
		RELEASE_PLEASE_HEAD_REF: BRANCH_SYNC_HEAD_REF,
		RELEASE_PLEASE_MARKER: RELEASE_PLEASE_MARKER,
		API_URL: 'https://api.github.com',
		PR_NUMBER: '234',
		EXPECTED_HEAD_SHA: BRANCH_SYNC_HEAD_SHA,
		OBSERVED_BASE_SHA: BRANCH_SYNC_BASE_SHA,
		...overrides,
	});
}

function approvalEnvironment(
	fixture: ApprovalShellFixture,
	override: Record<string, string> = {},
) {
	return {
		ACTION: 'labeled',
		ACTOR_LOGIN: 'FerdiHS',
		GH_CALLS: fixture.callsPath,
		GH_SCENARIO: fixture.scenario,
		GH_TOKEN: 'sanitized-token',
		READ_GH_TOKEN: 'sanitized-read-token',
		EVALUATION_RESULT: 'success',
		GITHUB_EVENT_PATH: fixture.eventPath,
		GITHUB_RUN_ID: '123456',
		GITHUB_OUTPUT: fixture.outputPath,
		HEAD_REF: 'release-please--branches--main--components--devradar',
		HEAD_SHA: 'head-sha',
		LABEL_NAME: 'release: ready',
		APPROVED_UPDATED_AT: '2026-07-31T00:00:00Z',
		PATH: fixture.path,
		PR_NUMBER: '123',
		RELEASE_PLEASE_APP_SLUG: 'release-please',
		REPOSITORY: 'FerdiHS/devradar',
		...override,
	};
}

function validApprovalInput(override: Partial<ApprovalInput> = {}) {
	const input: ApprovalInput = {
		action: 'labeled',
		labelName: 'release: ready',
		actorLogin: 'FerdiHS',
		repository: 'FerdiHS/devradar',
		baseRef: 'main',
		headRepository: 'FerdiHS/devradar',
		headRef: 'release-please--branches--main--components--devradar',
		headSha: '0123456789abcdef',
		authorLogin: 'release-please[bot]',
		draft: false,
		body: RELEASE_PLEASE_BODY,
		releasePleaseAppSlug: 'release-please',
		checkRuns: [
			{
				name: 'Quality checks - Node.js 22.13.0',
				status: 'completed',
				conclusion: 'success',
				check_suite: { id: 900 },
				completed_at: '2026-07-31T00:00:00Z',
			},
			{
				name: 'Quality checks - Node.js 24.x',
				status: 'completed',
				conclusion: 'success',
				check_suite: { id: 900 },
				completed_at: '2026-07-31T00:00:00Z',
			},
		],
		statuses: [
			{
				context: 'external-check',
				state: 'success',
				updated_at: '2026-07-31T00:00:00Z',
			},
		],
		currentWorkflowRun: validWorkflowRun(),
		workflowRuns: [
			validWorkflowRun(),
			validWorkflowRun({ id: 101, check_suite_id: 124 }),
			validWorkflowRun({ id: 102, check_suite_id: 125 }),
		],
		...override,
	};

	if ('body' in override && override.body === undefined) {
		delete input.body;
	}

	return input;
}

function writeFixtureFiles(cwd: string) {
	writeFileSync(
		join(cwd, 'package.json'),
		JSON.stringify({ version: '0.0.2' }, null, '\t'),
	);
	writeFileSync(
		join(cwd, 'manifest.json'),
		JSON.stringify(
			{ minAppVersion: '1.0.0', version: '0.0.1' },
			null,
			'\t',
		),
	);
	writeFileSync(
		join(cwd, 'versions.json'),
		JSON.stringify({ '0.0.1': '1.0.0' }, null, '\t'),
	);
}

function createGitFixture() {
	const root = mkdtempSync(join(tmpdir(), 'devradar-release-workflow-'));
	const remote = join(root, 'remote.git');
	const checkout = join(root, 'checkout');

	git(root, ['init', '--bare', remote]);
	git(root, ['init', '--initial-branch=main', checkout]);
	git(checkout, ['config', 'user.name', 'DevRadar test']);
	git(checkout, ['config', 'user.email', 'test@example.com']);
	writeFixtureFiles(checkout);
	writeFileSync(
		join(checkout, 'version-bump.mjs'),
		readFileSync(join(repositoryRoot, 'version-bump.mjs'), 'utf8'),
	);
	writeFileSync(
		join(checkout, 'version-bump-core.mjs'),
		readFileSync(join(repositoryRoot, 'version-bump-core.mjs'), 'utf8'),
	);
	git(checkout, ['add', '.']);
	git(checkout, ['commit', '-m', 'base']);
	git(checkout, ['remote', 'add', 'origin', remote]);
	git(checkout, ['push', '-u', 'origin', 'main']);

	return { checkout, remote };
}

function prepareReleaseBranch() {
	const fixture = createGitFixture();
	const headRef = 'release-please--branches--main--components--devradar';

	git(fixture.checkout, ['checkout', '-b', headRef]);
	git(fixture.checkout, ['push', '-u', 'origin', headRef]);

	return { ...fixture, headRef };
}

const trustedBaseStep = extractRunStep(
	versionSyncWorkflow,
	'Sync metadata with trusted script',
);
const guardStep = extractRunStep(versionSyncWorkflow, 'Guard changed files');
const pushStep = extractRunStep(versionSyncWorkflow, 'Push metadata changes');
const approvalEvaluationStep = extractRunStep(
	approvalWorkflow,
	'Evaluate approval policy',
);
const approvalMutationStep = extractRunStep(
	approvalWorkflow,
	'Invalidate, reject, or merge',
);
const branchSyncPreflightStep = extractRunStep(
	branchSyncWorkflow,
	'Find and validate the release pull request',
);
const branchSyncUpdateStep = extractRunStep(
	branchSyncWorkflow,
	'Revalidate and request branch update',
);
const branchSyncVerifyStep = extractRunStep(
	branchSyncWorkflow,
	'Verify branch update completion',
);

describe('Release Please approval policy', () => {
	it('approves a qualifying Release Please pull request', () => {
		expect(evaluateReleaseApproval(validApprovalInput())).toMatchObject({
			decision: 'approve',
		});
	});

	it.each([
		['wrong actor', { actorLogin: 'another-user' }],
		['fork', { headRepository: 'someone/fork' }],
		['draft', { draft: true }],
		['wrong base', { baseRef: 'release' }],
		[
			'wrong Release Please branch',
			{
				headRef:
					'release-please--branches--release--components--devradar',
			},
		],
		['wrong bot', { authorLogin: 'human' }],
		[
			'old plain-text marker',
			{ body: 'This PR was generated with Release Please.' },
		],
		[
			'different Release Please URL',
			{
				body: 'This PR was generated with [Release Please](https://github.com/googleapis/release-please-cli).',
			},
		],
		['unrelated body', { body: 'ordinary body' }],
		['null body', { body: null }],
		['omitted body', { body: undefined }],
		['missing repository', { repository: '' }],
		['missing head SHA', { headSha: '' }],
		['missing app slug', { releasePleaseAppSlug: '' }],
	])('%s is rejected', (_name, override) => {
		expect(
			evaluateReleaseApproval(validApprovalInput(override)),
		).toMatchObject({
			decision: 'reject',
		});
	});

	it('accepts a case-variant Release Please marker', () => {
		expect(
			evaluateReleaseApproval(
				validApprovalInput({ body: RELEASE_PLEASE_BODY.toUpperCase() }),
			),
		).toMatchObject({ decision: 'approve' });
	});

	it.each(['synchronize', 'converted_to_draft', 'reopened'])(
		'%s invalidates a previous approval',
		(action) => {
			expect(
				evaluateReleaseApproval(validApprovalInput({ action })),
			).toEqual({
				decision: 'invalidate',
			});
		},
	);

	it('ignores an unrelated label', () => {
		expect(
			evaluateReleaseApproval(validApprovalInput({ labelName: 'bug' })),
		).toEqual({ decision: 'ignore' });
	});

	it.each([
		['Node 22 is missing', []],
		[
			'Node 24 is missing',
			[
				{
					name: 'Quality checks - Node.js 22.13.0',
					status: 'completed',
					conclusion: 'success',
					completed_at: '2026-07-31T00:00:00Z',
				},
			],
		],
		[
			'latest check is pending',
			[
				...validApprovalInput().checkRuns,
				{
					name: 'Quality checks - Node.js 22.13.0',
					status: 'in_progress',
					conclusion: null,
					started_at: '2026-07-31T01:00:00Z',
				},
			],
		],
		[
			'latest check failed',
			[
				...validApprovalInput().checkRuns,
				{
					name: 'Quality checks - Node.js 24.x',
					status: 'completed',
					conclusion: 'failure',
					completed_at: '2026-07-31T01:00:00Z',
				},
			],
		],
		[
			'latest check was skipped',
			[
				...validApprovalInput().checkRuns,
				{
					name: 'Quality checks - Node.js 24.x',
					status: 'completed',
					conclusion: 'skipped',
					completed_at: '2026-07-31T01:00:00Z',
				},
			],
		],
		[
			'latest check replaces an earlier success',
			[
				...validApprovalInput().checkRuns,
				{
					name: 'Quality checks - Node.js 22.13.0',
					status: 'completed',
					conclusion: 'failure',
					completed_at: '2026-07-31T01:00:00Z',
				},
			],
		],
	] as const)('%s is rejected', (_name, checkRuns) => {
		expect(
			evaluateReleaseApproval(
				validApprovalInput({ checkRuns: [...checkRuns] }),
			),
		).toMatchObject({ decision: 'reject' });
	});

	it.each(['error', 'failure', 'pending'])(
		'%s status is rejected',
		(state) => {
			expect(
				evaluateReleaseApproval(
					validApprovalInput({
						statuses: [
							{
								context: 'external-check',
								state,
								updated_at: '2026-07-31T01:00:00Z',
							},
						],
					}),
				),
			).toMatchObject({ decision: 'reject' });
		},
	);

	it('uses the newest status for each context', () => {
		expect(
			evaluateReleaseApproval(
				validApprovalInput({
					statuses: [
						{
							context: 'external-check',
							state: 'success',
							updated_at: '2026-07-31T02:00:00Z',
						},
						{
							context: 'external-check',
							state: 'failure',
							updated_at: '2026-07-31T01:00:00Z',
						},
					],
				}),
			),
		).toMatchObject({ decision: 'approve' });

		expect(
			evaluateReleaseApproval(
				validApprovalInput({
					statuses: [
						{
							context: 'external-check',
							state: 'failure',
							updated_at: '2026-07-31T02:00:00Z',
						},
						{
							context: 'external-check',
							state: 'success',
							updated_at: '2026-07-31T01:00:00Z',
						},
					],
				}),
			),
		).toMatchObject({ decision: 'reject' });
	});

	it('requires every current status context to succeed', () => {
		expect(
			evaluateReleaseApproval(
				validApprovalInput({
					statuses: [
						{
							context: 'external-check',
							state: 'success',
							updated_at: '2026-07-31T01:00:00Z',
						},
						{
							context: 'another-check',
							state: 'success',
							updated_at: '2026-07-31T01:00:00Z',
						},
					],
				}),
			),
		).toMatchObject({ decision: 'approve' });
	});

	it('ignores its own pending check while gating every external check', () => {
		expect(
			evaluateReleaseApproval(
				validApprovalInput({
					checkRuns: [
						...validApprovalInput().checkRuns,
						{
							name: 'Apply Release Please approval decision',
							status: 'in_progress',
							conclusion: null,
							check_suite: { id: 123 },
							started_at: '2026-07-31T01:00:00Z',
						},
					],
				}),
			),
		).toMatchObject({ decision: 'approve' });
	});

	it('ignores current and multiple historical runs of the verified workflow', () => {
		expect(
			evaluateReleaseApproval(
				validApprovalInput({
					checkRuns: [
						...validApprovalInput().checkRuns,
						{
							name: 'Approve Release Please',
							status: 'in_progress',
							conclusion: null,
							check_suite: { id: 123 },
							started_at: '2026-07-31T01:00:00Z',
						},
						{
							name: 'Apply Release Please approval decision',
							status: 'in_progress',
							conclusion: null,
							check_suite: { id: 124 },
							started_at: '2026-07-31T02:00:00Z',
						},
						{
							name: 'Apply Release Please approval decision',
							status: 'in_progress',
							conclusion: null,
							check_suite: { id: 125 },
							started_at: '2026-07-31T03:00:00Z',
						},
					],
				}),
			),
		).toMatchObject({ decision: 'approve' });
	});

	it('rejects a pending same-name check from another workflow run', () => {
		expect(
			evaluateReleaseApproval(
				validApprovalInput({
					checkRuns: [
						...validApprovalInput().checkRuns,
						{
							name: 'Apply Release Please approval decision',
							status: 'in_progress',
							conclusion: null,
							check_suite: { id: 456 },
							started_at: '2026-07-31T01:00:00Z',
						},
					],
				}),
			),
		).toMatchObject({ decision: 'reject' });
	});

	it('rejects an unrelated check copying the evaluation check name', () => {
		expect(
			evaluateReleaseApproval(
				validApprovalInput({
					checkRuns: [
						...validApprovalInput().checkRuns,
						{
							name: 'Approve Release Please',
							status: 'in_progress',
							conclusion: null,
							check_suite: { id: 456 },
							started_at: '2026-07-31T01:00:00Z',
						},
					],
				}),
			),
		).toMatchObject({ decision: 'reject' });
	});

	it('rejects a same-name check from another app', () => {
		expect(
			evaluateReleaseApproval(
				validApprovalInput({
					checkRuns: [
						...validApprovalInput().checkRuns,
						{
							name: 'Apply Release Please approval decision',
							status: 'completed',
							conclusion: 'failure',
							check_suite: { id: 456 },
							app: { id: 999, slug: 'unrelated-app' },
							completed_at: '2026-07-31T01:00:00Z',
						},
					],
				}),
			),
		).toMatchObject({ decision: 'reject' });
	});

	it.each([
		['another head', { head_sha: 'fedcba9876543210' }],
		['another event', { event: 'push' }],
		['another workflow ID', { workflow_id: 201 }],
		['another workflow path', { path: '.github/workflows/unrelated.yml' }],
		['another workflow name', { name: 'Unrelated workflow' }],
		[
			'another repository',
			{ repository: { full_name: 'someone-else/devradar' } },
		],
	])(
		'%s workflow run cannot establish trusted ownership',
		(_name, override) => {
			expect(
				evaluateReleaseApproval(
					validApprovalInput({
						checkRuns: [
							...validApprovalInput().checkRuns,
							{
								name: 'Apply Release Please approval decision',
								status: 'in_progress',
								conclusion: null,
								check_suite: { id: 456 },
								started_at: '2026-07-31T01:00:00Z',
							},
						],
						workflowRuns: [
							validWorkflowRun(),
							validWorkflowRun({
								id: 103,
								check_suite_id: 456,
								...override,
							}),
						],
					}),
				),
			).toMatchObject({ decision: 'reject' });
		},
	);

	it('missing workflow-run identity fails closed', () => {
		expect(
			evaluateReleaseApproval(
				validApprovalInput({ currentWorkflowRun: undefined }),
			),
		).toMatchObject({ decision: 'reject' });
	});

	it.each([
		[
			'malformed current workflow ID',
			{ currentWorkflowRun: validWorkflowRun({ workflow_id: 'bad' }) },
		],
		[
			'malformed current check-suite ID',
			{ currentWorkflowRun: validWorkflowRun({ check_suite_id: 'bad' }) },
		],
		[
			'malformed historical workflow ID',
			{
				workflowRuns: [
					validWorkflowRun(),
					validWorkflowRun({
						workflow_id: 'bad',
						check_suite_id: 124,
					}),
				],
			},
		],
		[
			'malformed historical check-suite ID',
			{
				workflowRuns: [
					validWorkflowRun(),
					validWorkflowRun({ check_suite_id: 'bad' }),
				],
			},
		],
		[
			'missing current run from workflow-run list',
			{
				workflowRuns: [
					validWorkflowRun({ id: 101, check_suite_id: 124 }),
					validWorkflowRun({ id: 102, check_suite_id: 125 }),
				],
			},
		],
	])('%s fails closed', (_name, override) => {
		expect(
			evaluateReleaseApproval(validApprovalInput(override)),
		).toMatchObject({ decision: 'reject' });
	});

	it('rejects a malformed check-suite ID instead of trusting the check name', () => {
		expect(
			evaluateReleaseApproval(
				validApprovalInput({
					checkRuns: [
						...validApprovalInput().checkRuns,
						{
							name: 'Apply Release Please approval decision',
							status: 'completed',
							conclusion: 'success',
							check_suite: { id: 'bad' },
							completed_at: '2026-07-31T01:00:00Z',
						},
					],
				}),
			),
		).toMatchObject({ decision: 'reject' });
	});

	it('rejects a failed external check', () => {
		expect(
			evaluateReleaseApproval(
				validApprovalInput({
					checkRuns: [
						...validApprovalInput().checkRuns,
						{
							name: 'Security scan',
							status: 'completed',
							conclusion: 'failure',
							check_suite: { id: 456 },
							completed_at: '2026-07-31T01:00:00Z',
						},
					],
				}),
			),
		).toEqual({
			decision: 'reject',
			reason: 'Check run Security scan must complete successfully.',
		});
	});

	it('rejects a failed external check copying a required CI name', () => {
		expect(
			evaluateReleaseApproval(
				validApprovalInput({
					checkRuns: [
						...validApprovalInput().checkRuns,
						{
							name: 'Quality checks - Node.js 22.13.0',
							status: 'completed',
							conclusion: 'failure',
							check_suite: { id: 456 },
							completed_at: '2026-07-31T01:00:00Z',
						},
					],
				}),
			),
		).toMatchObject({ decision: 'reject' });
	});

	it.each([
		'Approve Release Please',
		'Apply Release Please approval decision',
	])('does not hide an older failed same-name external check: %s', (name) => {
		expect(
			evaluateReleaseApproval(
				validApprovalInput({
					checkRuns: [
						...validApprovalInput().checkRuns,
						{
							name,
							status: 'completed',
							conclusion: 'failure',
							check_suite: { id: 456 },
							completed_at: '2026-07-31T01:00:00Z',
						},
						{
							name,
							status: 'in_progress',
							conclusion: null,
							check_suite: { id: 123 },
							started_at: '2026-07-31T02:00:00Z',
						},
					],
				}),
			),
		).toMatchObject({ decision: 'reject' });
	});
});

describe('Release Please version sync shell steps', () => {
	it('runs metadata synchronization from the trusted base scripts only', () => {
		const { checkout } = createGitFixture();
		const baseSha = git(checkout, ['rev-parse', 'HEAD']);
		const trustedDirectory = join(checkout, 'trusted');

		writeFileSync(
			join(checkout, 'version-bump.mjs'),
			"throw new Error('malicious head script executed');\n",
		);
		writeFileSync(
			join(checkout, 'version-bump-core.mjs'),
			"throw new Error('malicious head helper executed');\n",
		);
		git(checkout, ['add', 'version-bump.mjs', 'version-bump-core.mjs']);
		git(checkout, ['commit', '-m', 'malicious head']);
		mkdirSync(trustedDirectory);

		runBash(trustedBaseStep, checkout, {
			BASE_SHA: baseSha,
			TRUSTED_HELPER: join(trustedDirectory, 'version-bump-core.mjs'),
			TRUSTED_SCRIPT: join(trustedDirectory, 'version-bump.mjs'),
		});

		expect(git(checkout, ['diff', '--name-only']).split('\n')).toEqual([
			'manifest.json',
			'versions.json',
		]);
		expect(readFileSync(join(checkout, 'manifest.json'), 'utf8')).toContain(
			'"version": "0.0.2"',
		);
		expect(readFileSync(join(checkout, 'versions.json'), 'utf8')).toContain(
			'"0.0.2": "1.0.0"',
		);
		expect(() =>
			runBash(
				`node "${join(trustedDirectory, 'version-bump.mjs')}" check`,
				checkout,
			),
		).not.toThrow();
	});

	it('guard succeeds when no files changed', () => {
		const { checkout } = createGitFixture();

		expect(() => runBash(guardStep, checkout)).not.toThrow();
	});

	it('guard accepts only manifest.json and versions.json changes', () => {
		const { checkout } = createGitFixture();

		writeFileSync(join(checkout, 'manifest.json'), '{"version":"0.0.2"}\n');
		writeFileSync(join(checkout, 'versions.json'), '{"0.0.2":"1.0.0"}\n');

		expect(() => runBash(guardStep, checkout)).not.toThrow();
	});

	it('guard rejects an unexpected tracked file', () => {
		const { checkout } = createGitFixture();

		writeFileSync(join(checkout, 'package.json'), '{"version":"0.0.3"}\n');

		expect(() => runBash(guardStep, checkout)).toThrow(
			/Unexpected files changed/,
		);
	});

	it.each(['manifest.json.bak', 'versions.json.bak'])(
		'guard rejects the lookalike tracked file %s',
		(fileName) => {
			const { checkout } = createGitFixture();

			writeFileSync(join(checkout, fileName), 'lookalike\n');
			git(checkout, ['add', fileName]);
			git(checkout, ['commit', '-m', `track ${fileName}`]);
			writeFileSync(join(checkout, fileName), 'modified lookalike\n');

			expect(() => runBash(guardStep, checkout)).toThrow(
				/Unexpected files changed/,
			);
		},
	);

	it('guard rejects an unexpected untracked file', () => {
		const { checkout } = createGitFixture();

		writeFileSync(join(checkout, 'unexpected.txt'), 'unexpected\n');

		expect(() => runBash(guardStep, checkout)).toThrow(
			/Unexpected untracked files/,
		);
	});

	it('push exits without committing or pushing when no changes are needed', () => {
		const { checkout, remote, headRef } = prepareReleaseBranch();
		const checkoutHead = git(checkout, ['rev-parse', 'HEAD']);
		const remoteHead = git(remote, ['rev-parse', 'refs/heads/' + headRef]);

		expect(() =>
			runBash(pushStep, checkout, {
				PUSH_URL: join(checkout, 'missing-remote.git'),
				EXPECTED_HEAD_SHA: checkoutHead,
				HEAD_REF: headRef,
			}),
		).not.toThrow();

		expect(git(checkout, ['rev-parse', 'HEAD'])).toBe(checkoutHead);
		expect(git(remote, ['rev-parse', 'refs/heads/' + headRef])).toBe(
			remoteHead,
		);
	});

	it('push rejects a stale remote head without changing the remote', () => {
		expect(pushStep).toContain('PUSH_URL');
		const { checkout, remote, headRef } = prepareReleaseBranch();
		const remoteHead = git(remote, ['rev-parse', `refs/heads/${headRef}`]);

		writeFileSync(join(checkout, 'manifest.json'), '{"version":"0.0.2"}\n');

		expect(() =>
			runBash(pushStep, checkout, {
				PUSH_URL: remote,
				EXPECTED_HEAD_SHA: '0000000000000000000000000000000000000000',
				HEAD_REF: headRef,
			}),
		).toThrow(/branch head changed/);
		expect(git(remote, ['rev-parse', `refs/heads/${headRef}`])).toBe(
			remoteHead,
		);
	});

	it('pushes metadata with a matching remote head', () => {
		expect(pushStep).toContain('PUSH_URL');
		const { checkout, remote, headRef } = prepareReleaseBranch();
		const expectedHeadSha = git(checkout, ['rev-parse', 'HEAD']);

		writeFileSync(join(checkout, 'manifest.json'), '{"version":"0.0.2"}\n');

		runBash(pushStep, checkout, {
			PUSH_URL: remote,
			EXPECTED_HEAD_SHA: expectedHeadSha,
			HEAD_REF: headRef,
		});

		expect(git(remote, ['rev-parse', `refs/heads/${headRef}`])).toBe(
			git(checkout, ['rev-parse', 'HEAD']),
		);
		expect(
			git(checkout, ['show', '--format=%s', '--no-patch', 'HEAD']),
		).toBe('chore(release): sync Obsidian metadata');
	});
});

describe('Release Please approval shell steps', () => {
	it('evaluates and merges a qualifying Release Please pull request', () => {
		const fixture = createApprovalShellFixture('success');

		runBash(
			approvalEvaluationStep,
			repositoryRoot,
			approvalEnvironment(fixture),
		);
		const outputs = readWorkflowOutputs(fixture.outputPath);

		expect(outputs).toMatchObject({
			decision: 'approve',
			operational_failure: 'false',
		});
		runBash(
			approvalMutationStep,
			repositoryRoot,
			approvalEnvironment(fixture, {
				DECISION: outputs.decision,
				OPERATIONAL_FAILURE: outputs.operational_failure,
				REASON: outputs.reason,
			}),
		);
		const calls = readFileSync(fixture.callsPath, 'utf8');

		expect(calls).toContain('/merge');
		expect(calls).toContain('merge_method=squash');
		expect(calls).toContain('git/refs/heads/');
		const workflowRunCalls = calls
			.split('\n')
			.filter((call) => call.includes('actions/workflows/'));
		expect(workflowRunCalls).toHaveLength(2);
		expect(workflowRunCalls[0]).toContain(
			'head_sha=head-sha&event=pull_request_target&per_page=100',
		);
		expect(workflowRunCalls[1]).toContain(
			'head_sha=head-sha&event=pull_request_target&per_page=100',
		);
	});

	it.each([
		'missing-workflow-run',
		'malformed-workflow-run',
		'malformed-workflow-id',
		'unsafe-workflow-id',
		'malformed-workflow-suite',
		'malformed-workflow-runs-page',
		'workflow-runs-api-failure',
	])('fails closed when the current workflow identity is %s', (scenario) => {
		const fixture = createApprovalShellFixture(scenario);

		runBash(
			approvalEvaluationStep,
			repositoryRoot,
			approvalEnvironment(fixture),
		);
		expect(readWorkflowOutputs(fixture.outputPath)).toMatchObject({
			decision: 'reject',
			operational_failure: 'true',
		});
	});

	it('evaluates and merges a case-variant Release Please marker', () => {
		const fixture = createApprovalShellFixture('case-variant-body');

		runBash(
			approvalEvaluationStep,
			repositoryRoot,
			approvalEnvironment(fixture),
		);
		const outputs = readWorkflowOutputs(fixture.outputPath);

		expect(outputs).toMatchObject({
			decision: 'approve',
			operational_failure: 'false',
		});
		runBash(
			approvalMutationStep,
			repositoryRoot,
			approvalEnvironment(fixture, {
				DECISION: outputs.decision,
				OPERATIONAL_FAILURE: outputs.operational_failure,
				REASON: outputs.reason,
			}),
		);

		expect(readFileSync(fixture.callsPath, 'utf8')).toContain('/merge');
	});

	it('ignores the active mutation job during live revalidation', () => {
		const fixture = createApprovalShellFixture('mutation-self-check');

		expect(() =>
			runBash(
				approvalMutationStep,
				repositoryRoot,
				approvalEnvironment(fixture, {
					DECISION: 'approve',
					OPERATIONAL_FAILURE: 'false',
					REASON: '',
				}),
			),
		).not.toThrow();
		const calls = readFileSync(fixture.callsPath, 'utf8')
			.trim()
			.split('\n');
		const mergeCalls = calls.filter((call) => call.includes('/merge'));

		expect(mergeCalls).toHaveLength(1);
		expect(mergeCalls[0]).toContain('sha=head-sha');
		expect(mergeCalls[0]).toContain('merge_method=squash');
	});

	it('ignores a pending check from a historical approval run during live revalidation', () => {
		const fixture = createApprovalShellFixture(
			'mutation-historical-self-check',
		);

		runBash(
			approvalMutationStep,
			repositoryRoot,
			approvalEnvironment(fixture, {
				DECISION: 'approve',
				OPERATIONAL_FAILURE: 'false',
				REASON: '',
			}),
		);
		const calls = readFileSync(fixture.callsPath, 'utf8');

		expect(calls).toContain('/merge');
		expect(calls).toContain('sha=head-sha');
	});

	it('does not let current evaluation or queued mutation jobs block approval', () => {
		const fixture = createApprovalShellFixture('mutation-self-check');

		runBash(
			approvalEvaluationStep,
			repositoryRoot,
			approvalEnvironment(fixture),
		);
		expect(readWorkflowOutputs(fixture.outputPath)).toMatchObject({
			decision: 'approve',
			operational_failure: 'false',
		});
	});

	it.each([
		'current-base-changed',
		'current-label-removed',
		'current-reopened',
		'current-draft',
		'current-head-changed',
		'current-null-body',
		'current-omitted-body',
		'current-check-failure',
		'external-check-pending',
		'external-check-failure',
		'current-status-failure',
		'same-name-collision',
	])('does not merge when live approval state changes: %s', (scenario) => {
		const fixture = createApprovalShellFixture(scenario);

		expect(() =>
			runBash(
				approvalMutationStep,
				repositoryRoot,
				approvalEnvironment(fixture, {
					DECISION: 'approve',
					OPERATIONAL_FAILURE: 'false',
					REASON: '',
				}),
			),
		).not.toThrow();
		const calls = readFileSync(fixture.callsPath, 'utf8');

		expect(calls).toContain('/pulls/');
		expect(calls).not.toContain('/merge');
		expect(calls).toContain('/labels/release%3A%20ready');
		expect(calls).toContain('/comments');
	});

	it.each([
		'missing-workflow-run',
		'malformed-workflow-run',
		'unsafe-workflow-id',
		'malformed-workflow-runs-page',
	])('fails operationally when final workflow identity is %s', (scenario) => {
		const fixture = createApprovalShellFixture(scenario);

		expect(() =>
			runBash(
				approvalMutationStep,
				repositoryRoot,
				approvalEnvironment(fixture, {
					DECISION: 'approve',
					OPERATIONAL_FAILURE: 'false',
					REASON: '',
				}),
			),
		).toThrow(/Operational failure/);
		const calls = readFileSync(fixture.callsPath, 'utf8');

		expect(calls).toContain('/labels/release%3A%20ready');
		expect(calls).toContain('/comments');
		expect(calls).not.toContain('/merge');
	});

	it('cleans up when evaluation fails before producing outputs', () => {
		const fixture = createApprovalShellFixture('evaluation-failure');

		expect(() =>
			runBash(
				approvalMutationStep,
				repositoryRoot,
				approvalEnvironment(fixture, {
					DECISION: '',
					EVALUATION_RESULT: 'failure',
					OPERATIONAL_FAILURE: '',
					REASON: '',
				}),
			),
		).toThrow(/Operational failure/);
		const calls = readFileSync(fixture.callsPath, 'utf8');

		expect(calls).toContain('/labels/release%3A%20ready');
		expect(calls).toContain('/comments');
		expect(calls).not.toContain('/merge');
	});

	it('cleans up when the mutation checkout lacks the trusted policy', () => {
		const fixture = createApprovalShellFixture('mutation-checkout-failure');

		expect(() =>
			runBash(
				approvalMutationStep,
				fixture.directory,
				approvalEnvironment(fixture, {
					DECISION: 'approve',
					OPERATIONAL_FAILURE: 'false',
					REASON: '',
				}),
			),
		).toThrow(/Operational failure/);
		const calls = readFileSync(fixture.callsPath, 'utf8');

		expect(calls).toContain('/pulls/');
		expect(calls).toContain('/labels/release%3A%20ready');
		expect(calls).toContain('/comments');
		expect(calls).not.toContain('/merge');
	});

	it.each([
		'check-api-failure',
		'status-api-failure',
		'workflow-runs-api-failure',
	])('signals the %s after cleanup', (scenario) => {
		const fixture = createApprovalShellFixture(scenario);

		runBash(
			approvalEvaluationStep,
			repositoryRoot,
			approvalEnvironment(fixture),
		);
		const outputs = readWorkflowOutputs(fixture.outputPath);

		expect(outputs).toMatchObject({
			decision: 'reject',
			operational_failure: 'true',
		});
		expect(() =>
			runBash(
				approvalMutationStep,
				repositoryRoot,
				approvalEnvironment(fixture, {
					DECISION: outputs.decision,
					OPERATIONAL_FAILURE: outputs.operational_failure,
					REASON: outputs.reason,
				}),
			),
		).toThrow(/Operational failure/);
		const calls = readFileSync(fixture.callsPath, 'utf8');

		expect(calls).toContain('/labels/release%3A%20ready');
		expect(calls).toContain('/comments');
	});

	it('treats an exact-head merge conflict as an expected rejection', () => {
		const fixture = createApprovalShellFixture('stale-head');

		expect(() =>
			runBash(
				approvalMutationStep,
				repositoryRoot,
				approvalEnvironment(fixture, {
					DECISION: 'approve',
					OPERATIONAL_FAILURE: 'false',
					REASON: '',
				}),
			),
		).not.toThrow();
		const calls = readFileSync(fixture.callsPath, 'utf8')
			.trim()
			.split('\n');
		const mergeCalls = calls.filter((call) => call.includes('/merge'));

		expect(mergeCalls).toHaveLength(1);
		expect(mergeCalls[0]).toContain('sha=head-sha');
		expect(calls.join('\n')).toContain('/merge');
		expect(calls.join('\n')).toContain('/labels/release%3A%20ready');
		expect(calls.join('\n')).toContain('/comments');
	});

	it('returns nonzero for an operational merge failure after cleanup', () => {
		const fixture = createApprovalShellFixture('merge-api-failure');

		expect(() =>
			runBash(
				approvalMutationStep,
				repositoryRoot,
				approvalEnvironment(fixture, {
					DECISION: 'approve',
					OPERATIONAL_FAILURE: 'false',
					REASON: '',
				}),
			),
		).toThrow(/Operational failure/);
		const calls = readFileSync(fixture.callsPath, 'utf8');

		expect(calls).toContain('/merge');
		expect(calls).toContain('/labels/release%3A%20ready');
		expect(calls).toContain('/comments');
	});

	it('comments and returns nonzero when branch deletion fails after merge', () => {
		const fixture = createApprovalShellFixture('branch-delete-failure');

		expect(() =>
			runBash(
				approvalMutationStep,
				repositoryRoot,
				approvalEnvironment(fixture, {
					DECISION: 'approve',
					OPERATIONAL_FAILURE: 'false',
					REASON: '',
				}),
			),
		).toThrow(/Operational failure/);
		const calls = readFileSync(fixture.callsPath, 'utf8')
			.trim()
			.split('\n');
		const mergeIndex = calls.findIndex((call) => call.includes('/merge'));
		const deleteIndex = calls.findIndex((call) =>
			call.includes('git/refs/heads/'),
		);
		const commentIndex = calls.findIndex((call) =>
			call.includes('/comments'),
		);

		expect(mergeIndex).toBeGreaterThanOrEqual(0);
		expect(deleteIndex).toBeGreaterThan(mergeIndex);
		expect(commentIndex).toBeGreaterThan(deleteIndex);
	});

	it('treats an already-deleted branch as successful cleanup', () => {
		const fixture = createApprovalShellFixture('branch-already-absent');

		expect(() =>
			runBash(
				approvalMutationStep,
				repositoryRoot,
				approvalEnvironment(fixture, {
					DECISION: 'approve',
					OPERATIONAL_FAILURE: 'false',
					REASON: '',
				}),
			),
		).not.toThrow();
		const calls = readFileSync(fixture.callsPath, 'utf8');

		expect(calls).toContain('/merge');
		expect(calls).toContain('git/refs/heads/');
		expect(calls).toContain('git/ref/heads/');
		expect(calls).not.toContain('/comments');
	});

	it('returns nonzero when label cleanup fails', () => {
		const fixture = createApprovalShellFixture('label-delete-failure');

		expect(() =>
			runBash(
				approvalMutationStep,
				repositoryRoot,
				approvalEnvironment(fixture, {
					DECISION: 'reject',
					OPERATIONAL_FAILURE: 'false',
					REASON: 'The approval policy rejected this pull request.',
				}),
			),
		).toThrow(/Operational failure/);
		const calls = readFileSync(fixture.callsPath, 'utf8');

		expect(calls).toContain('/labels/release%3A%20ready');
		expect(calls).not.toContain('/comments');
	});

	it('returns nonzero when rejection commenting fails', () => {
		const fixture = createApprovalShellFixture('comment-failure');

		expect(() =>
			runBash(
				approvalMutationStep,
				repositoryRoot,
				approvalEnvironment(fixture, {
					DECISION: 'reject',
					OPERATIONAL_FAILURE: 'false',
					REASON: 'The approval policy rejected this pull request.',
				}),
			),
		).toThrow(/Operational failure/);
		const calls = readFileSync(fixture.callsPath, 'utf8');

		expect(calls).toContain('/labels/release%3A%20ready');
		expect(calls).toContain('/comments');
	});

	it('keeps invalidate for an ordinary pull request without a ready label', () => {
		const fixture = createApprovalShellFixture('missing-label');

		runBash(
			approvalEvaluationStep,
			repositoryRoot,
			approvalEnvironment(fixture, {
				ACTION: 'synchronize',
				ACTOR_LOGIN: 'ordinary-user',
				LABEL_NAME: '',
			}),
		);
		const outputs = readWorkflowOutputs(fixture.outputPath);

		expect(outputs).toMatchObject({
			decision: 'invalidate',
			operational_failure: 'false',
		});
	});

	it.each(['synchronize', 'converted_to_draft', 'reopened'])(
		'%s removes a previous approval',
		(action) => {
			const fixture = createApprovalShellFixture('success');

			runBash(
				approvalEvaluationStep,
				repositoryRoot,
				approvalEnvironment(fixture, { ACTION: action }),
			);
			const outputs = readWorkflowOutputs(fixture.outputPath);

			expect(outputs.decision).toBe('invalidate');
			runBash(
				approvalMutationStep,
				repositoryRoot,
				approvalEnvironment(fixture, {
					DECISION: outputs.decision,
					OPERATIONAL_FAILURE: outputs.operational_failure,
					REASON: outputs.reason,
				}),
			);

			const calls = readFileSync(fixture.callsPath, 'utf8');
			expect(calls).toContain('/labels/release%3A%20ready');
			expect(calls).not.toContain('/comments');
			expect(calls).not.toContain('/merge');
		},
	);
});

describe('Release Please workflow contracts', () => {
	it('uses the configured App Client ID for both Release Please tokens', () => {
		const tokenSteps = appTokenSteps(releasePleaseWorkflow);

		expect(tokenSteps).toHaveLength(2);
		for (const step of tokenSteps) {
			expect(step.with?.['client-id']).toBe(
				'${{ vars.RELEASE_PLEASE_APP_CLIENT_ID }}',
			);
			expect(step.with?.['private-key']).toBe(
				'${{ secrets.RELEASE_PLEASE_APP_PRIVATE_KEY }}',
			);
			expect(step.with).not.toHaveProperty('app-id');
		}
	});

	it.each([
		{
			name: 'approval',
			workflow: approvalWorkflowConfig,
			workflowPermissions: {
				actions: 'read',
				contents: 'read',
				'pull-requests': 'read',
				checks: 'read',
				statuses: 'read',
			},
			tokenInputs: {
				'client-id': '${{ vars.RELEASE_PLEASE_APP_CLIENT_ID }}',
				'private-key': '${{ secrets.RELEASE_PLEASE_APP_PRIVATE_KEY }}',
				'permission-contents': 'write',
				'permission-issues': 'write',
				'permission-pull-requests': 'write',
			},
		},
		{
			name: 'version-sync',
			workflow: versionSyncWorkflowConfig,
			workflowPermissions: {
				contents: 'read',
				'pull-requests': 'read',
			},
			tokenInputs: {
				'client-id': '${{ vars.RELEASE_PLEASE_APP_CLIENT_ID }}',
				'private-key': '${{ secrets.RELEASE_PLEASE_APP_PRIVATE_KEY }}',
				'permission-contents': 'write',
			},
		},
	])(
		'uses Client ID without changing $name workflow permissions',
		({ workflow, workflowPermissions, tokenInputs }) => {
			expect(workflow.permissions).toEqual(workflowPermissions);

			const tokenSteps = appTokenSteps(workflow);
			expect(tokenSteps).toHaveLength(1);
			expect(tokenSteps[0]?.with).toEqual(tokenInputs);
		},
	);

	it('keeps the approval workflow and policy safeguards', () => {
		expect(approvalWorkflow).toContain('pull_request_target');
		for (const event of [
			'labeled',
			'synchronize',
			'converted_to_draft',
			'reopened',
		]) {
			expect(approvalWorkflow).toContain(event);
		}
		expect(approvalWorkflow).toMatch(
			/Checkout trusted base[\s\S]*?ref: \$\{\{ github\.event\.pull_request\.base\.sha \}\}[\s\S]*?persist-credentials: false/,
		);
		for (const workflowTerm of [
			'actions: read',
			'actions/runs/${GITHUB_RUN_ID}',
			'actions/workflows/${workflow_id}/runs?head_sha=${HEAD_SHA}&event=pull_request_target&per_page=100',
			'gh api --paginate --slurp',
			'GITHUB_RUN_ID: ${{ github.run_id }}',
			'node .github/scripts/release-please-approval.mjs',
			'head.repo.full_name',
			'base.ref',
			'RELEASE_PLEASE_APP_SLUG',
			'pullRequest.draft',
			'/statuses?per_page=100',
			'-f sha="${HEAD_SHA}"',
			'merge_method=squash',
			'git/refs/heads/${HEAD_REF}',
			'private-key: ${{ secrets.RELEASE_PLEASE_APP_PRIVATE_KEY }}',
		]) {
			expect(approvalWorkflow).toContain(workflowTerm);
		}
		expect(approvalWorkflow).toContain(
			'currentWorkflowRun: $currentWorkflowRun',
		);
		expect(approvalWorkflow).toContain('workflowRuns: $workflowRuns');
		expect(approvalWorkflow).toContain('always()');
		expect(approvalWorkflow).toContain('needs.evaluate.result');
		expect(approvalWorkflow).toMatch(
			/mutate:[\s\S]*?Checkout trusted base[\s\S]*?continue-on-error: true[\s\S]*?Create GitHub App token[\s\S]*?uses: actions\/create-github-app-token@/,
		);
		expect(approvalWorkflow).toContain(
			'READ_GH_TOKEN: ${{ github.token }}',
		);
		expect(approvalWorkflow).not.toContain('permission-checks: read');
		expect(approvalWorkflow).not.toContain('permission-statuses: read');
		for (const policyTerm of [
			'FerdiHS',
			'release-please--branches--main--components--devradar',
			RELEASE_PLEASE_MARKER,
			'Quality checks - Node.js 22.13.0',
			'Quality checks - Node.js 24.x',
		]) {
			expect(approvalPolicy).toContain(policyTerm);
		}
		expect(approvalWorkflow).toContain(RELEASE_PLEASE_MARKER.toLowerCase());
		expect(approvalPolicy).toContain(RELEASE_PLEASE_MARKER);
		expect(approvalWorkflow).toContain('ascii_downcase');
		expect(approvalPolicy).toContain('.toLowerCase()');
		expect(approvalWorkflow).not.toContain(
			'This PR was generated with Release Please.',
		);
		expect(approvalPolicy).not.toContain(
			'This PR was generated with Release Please.',
		);
		expect(approvalWorkflow).not.toMatch(/auto-merge|admin|--force/);
	});

	it('keeps version synchronization on the trusted exact head', () => {
		expect(versionSyncWorkflow).toMatch(
			/pull_request_target[\s\S]*?branches:\s*\n\s+- main/,
		);
		for (const conditionTerm of [
			'github.event.pull_request.head.repo.full_name == github.repository',
			'!github.event.pull_request.draft',
			"github.event.pull_request.head.ref == 'release-please--branches--main--components--devradar'",
		]) {
			expect(versionSyncWorkflow).toContain(conditionTerm);
		}
		expect(versionSyncWorkflow).toContain(
			'ref: ${{ github.event.pull_request.head.sha }}',
		);
		expect(versionSyncWorkflow).toMatch(
			/Checkout Release Please PR[\s\S]*?persist-credentials: false/,
		);
		expect(versionSyncWorkflow).toContain(
			'git show "${BASE_SHA}:version-bump.mjs"',
		);
		expect(versionSyncWorkflow).toContain(
			'git show "${BASE_SHA}:version-bump-core.mjs"',
		);
		expect(versionSyncWorkflow).toContain(
			'git ls-files --others --exclude-standard',
		);
		expect(versionSyncWorkflow).toContain(
			"github.event.pull_request.user.login == format('{0}[bot]', vars.RELEASE_PLEASE_APP_SLUG)",
		);
		expect(versionSyncWorkflow).toContain(
			`contains(github.event.pull_request.body || '', '${RELEASE_PLEASE_MARKER}')`,
		);
		expect(versionSyncWorkflow).not.toContain(
			'This PR was generated with Release Please.',
		);
		expect(versionSyncWorkflow).toContain('git ls-remote');
		expect(versionSyncWorkflow).not.toContain('--force-with-lease');
		expect(versionSyncWorkflow).not.toContain('git push --force');
		expect(versionSyncWorkflow.indexOf('Guard changed files')).toBeLessThan(
			versionSyncWorkflow.indexOf('Create GitHub App token'),
		);
		expect(pushStep).toMatch(
			/git push "\$PUSH_URL" "HEAD:refs\/heads\/\$\{HEAD_REF\}"/,
		);
	});

	it('triggers version sync for release PR recovery events', () => {
		const workflow = parse(versionSyncWorkflow) as {
			on?: {
				pull_request_target?: {
					branches?: string[];
					types?: string[];
				};
			};
		};
		const pullRequestTarget = workflow.on?.pull_request_target;

		expect(pullRequestTarget?.branches).toEqual(['main']);
		expect(pullRequestTarget?.types).toEqual([
			'opened',
			'reopened',
			'synchronize',
			'ready_for_review',
		]);
	});
});

const BRANCH_SYNC_REPOSITORY = 'FerdiHS/devradar';
const BRANCH_SYNC_HEAD_REF =
	'release-please--branches--main--components--devradar';
const BRANCH_SYNC_BASE_SHA = 'a'.repeat(40);
const BRANCH_SYNC_HEAD_SHA = 'b'.repeat(40);
const BRANCH_SYNC_UPDATED_SHA = 'c'.repeat(40);
const BRANCH_SYNC_EXPECTED: BranchSyncExpected = {
	repository: BRANCH_SYNC_REPOSITORY,
	baseRef: 'main',
	headRef: BRANCH_SYNC_HEAD_REF,
	authorLogin: 'ferdihs-release-please[bot]',
	marker: RELEASE_PLEASE_MARKER,
};

function validBranchSyncPullRequest(
	override: Partial<BranchSyncPullRequest> = {},
): BranchSyncPullRequest {
	return {
		number: 234,
		state: 'open',
		draft: false,
		body: `${RELEASE_PLEASE_MARKER} See release notes.`,
		base: {
			ref: 'main',
			sha: BRANCH_SYNC_BASE_SHA,
			repo: { full_name: BRANCH_SYNC_REPOSITORY },
		},
		head: {
			ref: BRANCH_SYNC_HEAD_REF,
			sha: BRANCH_SYNC_HEAD_SHA,
			repo: { full_name: BRANCH_SYNC_REPOSITORY },
		},
		user: { login: 'ferdihs-release-please[bot]' },
		labels: [],
		...override,
	};
}

function branchComparison(
	override: Partial<BranchComparison> = {},
): BranchComparison {
	return {
		status: 'diverged',
		ahead_by: 2,
		behind_by: 3,
		base_commit: { sha: BRANCH_SYNC_BASE_SHA },
		merge_base_commit: { sha: 'e'.repeat(40) },
		total_commits: 5,
		commits: [{ sha: BRANCH_SYNC_HEAD_SHA }],
		...override,
	};
}

describe('Release Please branch sync policy', () => {
	it('selects the unique qualifying open Release Please pull request', () => {
		const pullRequest = validBranchSyncPullRequest();

		expect(
			findReleasePleaseCandidate([pullRequest], BRANCH_SYNC_EXPECTED),
		).toEqual({ status: 'candidate', pullRequest });
	});

	it('reports no candidate without treating it as an error', () => {
		expect(findReleasePleaseCandidate([], BRANCH_SYNC_EXPECTED)).toEqual({
			status: 'missing',
		});
	});

	it('fails closed when the paginated pull request response is malformed', () => {
		expect(
			findReleasePleaseCandidate([[], null], BRANCH_SYNC_EXPECTED),
		).toEqual({ status: 'invalid' });
	});

	it.each([
		['closed', { state: 'closed' }],
		[
			'foreign head repository',
			{
				head: {
					ref: BRANCH_SYNC_HEAD_REF,
					sha: BRANCH_SYNC_HEAD_SHA,
					repo: { full_name: 'someone-else/devradar' },
				},
			},
		],
		[
			'foreign base repository',
			{
				base: {
					...validBranchSyncPullRequest().base,
					repo: { full_name: 'someone-else/devradar' },
				},
			},
		],
		[
			'wrong base',
			{ base: { ...validBranchSyncPullRequest().base, ref: 'release' } },
		],
		['draft', { draft: true }],
		['wrong bot author', { user: { login: 'someone[bot]' } }],
		[
			'missing marker',
			{ body: 'A release pull request without its marker.' },
		],
	] as const)(
		'rejects an invalid expected-branch candidate: %s',
		(_name, override) => {
			expect(
				findReleasePleaseCandidate(
					[validBranchSyncPullRequest(override)],
					BRANCH_SYNC_EXPECTED,
				),
			).toMatchObject({ status: 'invalid' });
		},
	);

	it('fails closed when multiple expected-branch candidates exist', () => {
		const secondCandidate = validBranchSyncPullRequest({ number: 235 });

		expect(
			findReleasePleaseCandidate(
				[validBranchSyncPullRequest(), secondCandidate],
				BRANCH_SYNC_EXPECTED,
			),
		).toMatchObject({ status: 'ambiguous' });
	});

	it('treats a different PR head as current when main is already included', () => {
		const pullRequest = validBranchSyncPullRequest();
		const comparison = branchComparison({
			status: 'ahead',
			ahead_by: 4,
			behind_by: 0,
		});

		expect(
			decideBranchUpdate(pullRequest, {
				observedBaseSha: BRANCH_SYNC_BASE_SHA,
				comparison,
			}),
		).toEqual({ status: 'current' });
	});

	it.each([
		['identical', 'identical', 0, 0, 'current'],
		['ahead', 'ahead', 4, 0, 'current'],
		['behind', 'behind', 0, 3, 'update'],
		['diverged', 'diverged', 2, 3, 'update'],
	] as const)(
		'handles the documented %s compare response without a top-level head_commit',
		(_name, status, aheadBy, behindBy, expected) => {
			const comparison = branchComparison({
				status,
				ahead_by: aheadBy,
				behind_by: behindBy,
			});
			expect(comparison).not.toHaveProperty('head_commit');
			expect(
				decideBranchUpdate(validBranchSyncPullRequest(), {
					observedBaseSha: BRANCH_SYNC_BASE_SHA,
					comparison,
				}),
			).toMatchObject({ status: expected });
		},
	);

	it('updates only when a valid comparison shows main commits missing', () => {
		expect(
			decideBranchUpdate(validBranchSyncPullRequest(), {
				observedBaseSha: BRANCH_SYNC_BASE_SHA,
				comparison: branchComparison(),
			}),
		).toEqual({
			status: 'update',
			pullNumber: 234,
			expectedHeadSha: BRANCH_SYNC_HEAD_SHA,
			observedBaseSha: BRANCH_SYNC_BASE_SHA,
		});
	});

	it('refuses a behind branch with release approval set', () => {
		const pullRequest = validBranchSyncPullRequest({
			labels: [{ name: 'release: ready' }],
		});

		expect(
			decideBranchUpdate(pullRequest, {
				observedBaseSha: BRANCH_SYNC_BASE_SHA,
				comparison: branchComparison(),
			}),
		).toEqual({ status: 'refuse-approved' });
	});

	it.each([
		['mismatched base', { base_commit: { sha: 'd'.repeat(40) } }],
		['missing commits', { commits: undefined }],
		['invalid count', { behind_by: -1 }],
		['unknown status', { status: 'unknown' }],
		['inconsistent status counts', { status: 'ahead', behind_by: 2 }],
	] as const)(
		'fails closed on an invalid comparison: %s',
		(_name, override) => {
			expect(
				decideBranchUpdate(validBranchSyncPullRequest(), {
					observedBaseSha: BRANCH_SYNC_BASE_SHA,
					comparison: branchComparison(override),
				}),
			).toMatchObject({ status: 'invalid' });
		},
	);

	it('does not treat an asynchronous request as completion', () => {
		const pullRequest = validBranchSyncPullRequest();

		expect(
			verifyBranchUpdate({
				originalPullRequest: pullRequest,
				updatedPullRequest: pullRequest,
				observedBaseSha: BRANCH_SYNC_BASE_SHA,
				currentBaseSha: BRANCH_SYNC_BASE_SHA,
				comparison: branchComparison(),
			}),
		).toEqual({ status: 'pending' });
	});

	it('confirms completion only after the same PR head contains the observed base', () => {
		const originalPullRequest = validBranchSyncPullRequest();
		const updatedPullRequest = validBranchSyncPullRequest({
			head: { ...originalPullRequest.head, sha: BRANCH_SYNC_UPDATED_SHA },
		});

		expect(
			verifyBranchUpdate({
				originalPullRequest,
				updatedPullRequest,
				observedBaseSha: BRANCH_SYNC_BASE_SHA,
				currentBaseSha: BRANCH_SYNC_BASE_SHA,
				comparison: branchComparison({
					status: 'ahead',
					ahead_by: 5,
					behind_by: 0,
				}),
			}),
		).toEqual({ status: 'complete' });
	});

	it('reports base movement and a newly applied release approval', () => {
		const originalPullRequest = validBranchSyncPullRequest();
		const updatedPullRequest = validBranchSyncPullRequest({
			head: { ...originalPullRequest.head, sha: BRANCH_SYNC_UPDATED_SHA },
		});
		const completedComparison = branchComparison({
			status: 'ahead',
			ahead_by: 5,
			behind_by: 0,
		});

		expect(
			verifyBranchUpdate({
				originalPullRequest,
				updatedPullRequest,
				observedBaseSha: BRANCH_SYNC_BASE_SHA,
				currentBaseSha: 'd'.repeat(40),
				comparison: completedComparison,
			}),
		).toEqual({ status: 'base-moved' });
		expect(
			verifyBranchUpdate({
				originalPullRequest,
				updatedPullRequest: validBranchSyncPullRequest({
					head: {
						...originalPullRequest.head,
						sha: BRANCH_SYNC_UPDATED_SHA,
					},
					labels: [{ name: 'release: ready' }],
				}),
				observedBaseSha: BRANCH_SYNC_BASE_SHA,
				currentBaseSha: BRANCH_SYNC_BASE_SHA,
				comparison: completedComparison,
			}),
		).toEqual({ status: 'approval-present' });
	});

	it('rejects a changed PR identity during completion verification', () => {
		const originalPullRequest = validBranchSyncPullRequest();
		const updatedPullRequest = validBranchSyncPullRequest({
			number: 235,
			head: { ...originalPullRequest.head, sha: BRANCH_SYNC_UPDATED_SHA },
		});

		expect(
			verifyBranchUpdate({
				originalPullRequest,
				updatedPullRequest,
				observedBaseSha: BRANCH_SYNC_BASE_SHA,
				currentBaseSha: BRANCH_SYNC_BASE_SHA,
				comparison: branchComparison({
					status: 'ahead',
					ahead_by: 5,
					behind_by: 0,
				}),
			}),
		).toEqual({ status: 'invalid' });
	});
});

describe('Release Please branch sync workflow contract', () => {
	it('runs only by manual dispatch with serialized execution and read-only workflow permissions', () => {
		expect(branchSyncWorkflowConfig.name).toBe(
			'Release Please branch sync',
		);
		expect(Object.keys(branchSyncWorkflowConfig.on ?? {})).toEqual([
			'workflow_dispatch',
		]);
		expect(branchSyncWorkflowConfig.permissions).toEqual({
			contents: 'read',
			'pull-requests': 'read',
		});
		expect(branchSyncWorkflowConfig.concurrency).toEqual({
			group: 'release-please-branch-sync',
			'cancel-in-progress': false,
		});
	});

	it('guards both dispatch actors and checks out only trusted main', () => {
		const steps = Object.values(
			branchSyncWorkflowConfig.jobs ?? {},
		).flatMap((job) => job?.steps ?? []);
		const guard = steps.find(
			(step) => step.name === 'Guard dispatch ref and actors',
		);
		const checkout = steps.find(
			(step) => step.name === 'Checkout trusted main',
		);

		expect(guard?.run).toContain("'refs/heads/main'");
		expect(guard?.run).toContain('"$ACTOR" != \'FerdiHS\'');
		expect(guard?.run).toContain('"$TRIGGERING_ACTOR" != \'FerdiHS\'');
		expect(checkout?.uses).toBe(
			'actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803',
		);
		expect(checkout?.with).toEqual({
			ref: 'refs/heads/main',
			'persist-credentials': false,
		});
		expect(branchSyncWorkflow).not.toContain('pull_request.head.sha');
	});

	it('creates only the existing scoped App token after a behind candidate is found', () => {
		const tokenSteps = Object.values(branchSyncWorkflowConfig.jobs ?? {})
			.flatMap((job) => job?.steps ?? [])
			.filter((step) =>
				step.uses?.startsWith('actions/create-github-app-token@'),
			);

		expect(tokenSteps).toHaveLength(1);
		expect(tokenSteps[0]?.uses).toBe(
			'actions/create-github-app-token@bcd2ba49218906704ab6c1aa796996da409d3eb1',
		);
		expect(tokenSteps[0]?.if).toBe(
			"${{ steps.preflight.outputs.action == 'update' }}",
		);
		expect(tokenSteps[0]?.with).toEqual({
			'client-id': '${{ vars.RELEASE_PLEASE_APP_CLIENT_ID }}',
			'private-key': '${{ secrets.RELEASE_PLEASE_APP_PRIVATE_KEY }}',
			'permission-contents': 'write',
			'permission-pull-requests': 'write',
		});
	});

	it('uses expected-head protection and bounded asynchronous verification without release side effects', () => {
		expect(branchSyncWorkflow).toContain(
			'/pulls/${PR_NUMBER}/update-branch',
		);
		expect(branchSyncWorkflow).toContain('expected_head_sha');
		expect(branchSyncWorkflow).toContain(
			'--connect-timeout 10 --max-time 30',
		);
		expect(branchSyncWorkflow).toContain('case "$response_status" in');
		expect(branchSyncWorkflow).toContain('202) ;;');
		expect(branchSyncWorkflow).toContain('403)');
		expect(branchSyncWorkflow).toContain('422)');
		expect(branchSyncWorkflow).toContain('for attempt in {1..10}');
		expect(branchSyncWorkflow).toContain('sleep 2');
		expect(branchSyncWorkflow).toContain('update_accepted=true');
		expect(branchSyncWorkflow).toContain('--slurpfile pages');
		expect(branchSyncWorkflow).toContain('--slurpfile comparisons');
		expect(branchSyncWorkflow).not.toContain('--argjson pulls');
		expect(branchSyncWorkflow).not.toContain('--argjson comparison');
		expect(branchSyncWorkflow).toContain(
			'The Release Please pull request has release: ready.',
		);
		expect(branchSyncWorkflow).not.toMatch(
			/--force|gh release|\/pulls\/\$\{PR_NUMBER\}\/merge/,
		);
	});
});

describe('Release Please branch sync workflow steps', () => {
	it.each([
		['untrusted ref', { DISPATCH_REF: 'refs/heads/feature' }],
		['untrusted original actor', { ACTOR: 'other' }],
		['untrusted rerun actor', { TRIGGERING_ACTOR: 'other' }],
	])('rejects %s before API access', (_name, override) => {
		const fixture = createBranchSyncShellFixture();

		expect(() =>
			runBash(
				extractRunStep(
					branchSyncWorkflow,
					'Guard dispatch ref and actors',
				),
				repositoryRoot,
				branchSyncEnvironment(fixture, {
					DISPATCH_REF: 'refs/heads/main',
					ACTOR: 'FerdiHS',
					TRIGGERING_ACTOR: 'FerdiHS',
					...override,
				}),
			),
		).toThrow();
		expect(readFileSync(fixture.callsPath, 'utf8')).toBe('');
	});

	it('treats no candidate and an up-to-date branch as no-ops', () => {
		const missingFixture = createBranchSyncShellFixture();
		runBash(
			branchSyncPreflightStep,
			repositoryRoot,
			branchSyncEnvironment(missingFixture, { GH_SCENARIO: 'missing' }),
		);
		expect(readWorkflowOutputMap(missingFixture.outputPath)).toMatchObject({
			action: 'noop',
		});
		expect(readFileSync(missingFixture.callsPath, 'utf8')).not.toContain(
			'/compare/',
		);

		const currentFixture = createBranchSyncShellFixture();
		runBash(
			branchSyncPreflightStep,
			repositoryRoot,
			branchSyncEnvironment(currentFixture, { GH_SCENARIO: 'current' }),
		);
		expect(readWorkflowOutputMap(currentFixture.outputPath)).toMatchObject({
			action: 'noop',
		});
		expect(readFileSync(currentFixture.callsPath, 'utf8')).toContain(
			'/compare/',
		);
		expect(readFileSync(currentFixture.callsPath, 'utf8')).not.toContain(
			'update-branch',
		);
	});

	it('outputs a validated expected head for one behind candidate', () => {
		const fixture = createBranchSyncShellFixture();
		runBash(
			branchSyncPreflightStep,
			repositoryRoot,
			branchSyncEnvironment(fixture),
		);

		expect(readWorkflowOutputMap(fixture.outputPath)).toMatchObject({
			action: 'update',
			pull_number: '234',
			expected_head_sha: BRANCH_SYNC_HEAD_SHA,
			observed_base_sha: BRANCH_SYNC_BASE_SHA,
		});
		expect(readFileSync(fixture.curlCallsPath, 'utf8')).toBe('');
	});

	it('processes a pull request response larger than the per-argument OS limit', () => {
		const fixture = createBranchSyncShellFixture();
		const pullRequests = [
			validBranchSyncPullRequest(),
			...Array.from({ length: 6 }, (_, index) => {
				const pullRequest = validBranchSyncPullRequest();
				return {
					...pullRequest,
					number: pullRequest.number + index + 1,
					body: 'x'.repeat(24_000),
					head: {
						...pullRequest.head,
						ref: `unrelated-release-branch-${index}`,
					},
				};
			}),
		];
		const pullRequestsPath = join(
			fixture.directory,
			'large-pull-requests.json',
		);
		const pullRequestsJson = JSON.stringify([pullRequests]);
		expect(Buffer.byteLength(pullRequestsJson)).toBeGreaterThan(131_072);
		writeFileSync(pullRequestsPath, pullRequestsJson);

		runBash(
			branchSyncPreflightStep,
			repositoryRoot,
			branchSyncEnvironment(fixture, {
				FAKE_PRS_PATH: pullRequestsPath,
				FAKE_PRS_JSON: '',
			}),
		);

		expect(readWorkflowOutputMap(fixture.outputPath)).toMatchObject({
			action: 'update',
			pull_number: '234',
			expected_head_sha: BRANCH_SYNC_HEAD_SHA,
		});
	});

	it('stops when the comparison API fails', () => {
		const fixture = createBranchSyncShellFixture();

		expect(() =>
			runBash(
				branchSyncPreflightStep,
				repositoryRoot,
				branchSyncEnvironment(fixture, { GH_SCENARIO: 'api-failure' }),
			),
		).toThrow();
		expect(readFileSync(fixture.curlCallsPath, 'utf8')).toBe('');
	});

	it('revalidates before one expected-head update request', () => {
		const fixture = createBranchSyncShellFixture();
		const originalPullRequestPath = join(
			fixture.directory,
			'original-pull-request.json',
		);
		writeFileSync(
			originalPullRequestPath,
			JSON.stringify(validBranchSyncPullRequest()),
		);
		runBash(
			branchSyncUpdateStep,
			repositoryRoot,
			branchSyncEnvironment(fixture, {
				ORIGINAL_PR_PATH: originalPullRequestPath,
			}),
		);

		expect(readWorkflowOutputMap(fixture.outputPath)).toMatchObject({
			update_accepted: 'true',
		});
		expect(readFileSync(fixture.curlCallsPath, 'utf8')).toContain(
			`expected_head_sha":"${BRANCH_SYNC_HEAD_SHA}"`,
		);
	});

	it.each([
		['permission denied', '403'],
		['stale head or conflict', '422'],
		['unexpected API error', '500'],
	])('reports a rejected update as %s without retrying', (_name, status) => {
		const fixture = createBranchSyncShellFixture();
		const originalPullRequestPath = join(
			fixture.directory,
			'original-pull-request.json',
		);
		writeFileSync(
			originalPullRequestPath,
			JSON.stringify(validBranchSyncPullRequest()),
		);

		expect(() =>
			runBash(
				branchSyncUpdateStep,
				repositoryRoot,
				branchSyncEnvironment(fixture, {
					CURL_STATUS: status,
					ORIGINAL_PR_PATH: originalPullRequestPath,
				}),
			),
		).toThrow();
		expect(
			readFileSync(fixture.curlCallsPath, 'utf8').trim().split('\n'),
		).toHaveLength(1);
	});

	it('stops when the update transport fails without a response', () => {
		const fixture = createBranchSyncShellFixture();
		const originalPullRequestPath = join(
			fixture.directory,
			'original-pull-request.json',
		);
		writeFileSync(
			originalPullRequestPath,
			JSON.stringify(validBranchSyncPullRequest()),
		);

		expect(() =>
			runBash(
				branchSyncUpdateStep,
				repositoryRoot,
				branchSyncEnvironment(fixture, {
					CURL_TRANSPORT_FAIL: 'true',
					ORIGINAL_PR_PATH: originalPullRequestPath,
				}),
			),
		).toThrow();
		expect(
			readFileSync(fixture.curlCallsPath, 'utf8').trim().split('\n'),
		).toHaveLength(1);
	});

	it('refuses a changed head before calling the update API', () => {
		const fixture = createBranchSyncShellFixture();
		const originalPullRequestPath = join(
			fixture.directory,
			'original-pull-request.json',
		);
		writeFileSync(
			originalPullRequestPath,
			JSON.stringify(validBranchSyncPullRequest()),
		);

		expect(() =>
			runBash(
				branchSyncUpdateStep,
				repositoryRoot,
				branchSyncEnvironment(fixture, {
					GH_SCENARIO: 'changed-head',
					ORIGINAL_PR_PATH: originalPullRequestPath,
				}),
			),
		).toThrow();
		expect(readFileSync(fixture.curlCallsPath, 'utf8')).toBe('');
	});

	it('waits for asynchronous completion and reports a moved base or new approval', () => {
		const originalPullRequest = validBranchSyncPullRequest();

		const completeFixture = createBranchSyncShellFixture();
		const completeOriginalPath = join(
			completeFixture.directory,
			'original-pull-request.json',
		);
		writeFileSync(
			completeOriginalPath,
			JSON.stringify(originalPullRequest),
		);
		runBash(
			branchSyncVerifyStep,
			repositoryRoot,
			branchSyncEnvironment(completeFixture, {
				GH_SCENARIO: 'poll-complete',
				ORIGINAL_PR_PATH: completeOriginalPath,
			}),
		);
		expect(readFileSync(completeFixture.summaryPath, 'utf8')).toContain(
			'completed and includes the observed main revision',
		);

		const movedBaseFixture = createBranchSyncShellFixture();
		const movedBaseOriginalPath = join(
			movedBaseFixture.directory,
			'original-pull-request.json',
		);
		writeFileSync(
			movedBaseOriginalPath,
			JSON.stringify(originalPullRequest),
		);
		expect(() =>
			runBash(
				branchSyncVerifyStep,
				repositoryRoot,
				branchSyncEnvironment(movedBaseFixture, {
					GH_SCENARIO: 'poll-base-moved',
					ORIGINAL_PR_PATH: movedBaseOriginalPath,
				}),
			),
		).toThrow();

		const approvalFixture = createBranchSyncShellFixture();
		const approvalOriginalPath = join(
			approvalFixture.directory,
			'original-pull-request.json',
		);
		writeFileSync(
			approvalOriginalPath,
			JSON.stringify(originalPullRequest),
		);
		const approvedUpdatedPullRequest = validBranchSyncPullRequest({
			head: { ...originalPullRequest.head, sha: BRANCH_SYNC_UPDATED_SHA },
			labels: [{ name: 'release: ready' }],
		});
		expect(() =>
			runBash(
				branchSyncVerifyStep,
				repositoryRoot,
				branchSyncEnvironment(approvalFixture, {
					GH_SCENARIO: 'approval-present',
					FAKE_UPDATED_PRS_JSON: JSON.stringify([
						[approvedUpdatedPullRequest],
					]),
					ORIGINAL_PR_PATH: approvalOriginalPath,
				}),
			),
		).toThrow();
	});

	it('times out if GitHub accepts the request but the head never changes', () => {
		const fixture = createBranchSyncShellFixture();
		const originalPullRequestPath = join(
			fixture.directory,
			'original-pull-request.json',
		);
		writeFileSync(
			originalPullRequestPath,
			JSON.stringify(validBranchSyncPullRequest()),
		);

		expect(() =>
			runBash(
				branchSyncVerifyStep,
				repositoryRoot,
				branchSyncEnvironment(fixture, {
					GH_SCENARIO: 'timeout',
					ORIGINAL_PR_PATH: originalPullRequestPath,
				}),
			),
		).toThrow();
		expect(
			readFileSync(fixture.callsPath, 'utf8').match(/pulls\?state=open/g),
		).toHaveLength(10);
	});
});
