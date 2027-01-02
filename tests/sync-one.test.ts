import { describe, expect, it, vi } from 'vitest';
import {
	createIssueActivity,
	createIssueCommentActivity,
	createCommitCommentActivity,
	createPushActivity,
	createPullRequestActivity,
	createPullRequestReviewActivity,
	createPullRequestReviewCommentActivity,
	ACTIVITY_FAMILIES,
	type Activity,
} from '../src/domain/activity';
import { renderActivityEntry } from '../src/domain/person-note';
import type { ApplicationMutationGuard } from '../src/application/mutation-guard';
import {
	SyncOneApplication,
	type SyncOneDependencies,
	type SyncOneProviderResult,
} from '../src/application/sync-one';
import { SyncPersonExecutor } from '../src/application/sync-person';
import type { GitHubPolicyObservation } from '../src/application/github-identity';
import {
	createEmptyPersonSyncState,
	createDefaultAutomaticSyncSettings,
	type CanonicalPluginTimestamp,
	type DevRadarSettingsV4,
} from '../src/domain/settings';
import {
	SettingsApplication,
	type SettingsRuntimeState,
} from '../src/application/settings';
import type {
	CurrentContentTransform,
	NoteProcessResult,
} from '../src/application/note-persistence';

const begin = '<!-- devradar:begin github="octocat" github-id="583231" -->';
const end = '<!-- devradar:end github="octocat" github-id="583231" -->';
const note = (body = '\n_No activity recorded by DevRadar yet._') =>
	[begin, '## DevRadar activity', body, end].join('\n');

const activity = (
	providerEventId: string,
	timestamp = '2026-08-18T03:00:00Z',
	title = providerEventId,
): Activity => {
	const result = createIssueActivity({
		providerEventId,
		timestamp,
		repository: 'octocat/hello-world',
		number: '5',
		title,
		action: 'opened',
	});
	if (!result.ok) throw new Error(result.error.message);
	return result.value;
};

const detailPullRequestActivity = (providerEventId: string, title: string) => {
	const result = createPullRequestActivity({
		providerEventId,
		timestamp: '2026-08-18T03:00:00Z',
		repository: 'octocat/hello-world',
		number: '5',
		title,
		action: 'closed',
	});
	if (!result.ok) throw new Error(result.error.message);
	return { ...result.value, titleSource: 'detail' as const };
};

const pushActivity = (providerEventId: string): Activity => {
	const result = createPushActivity({
		providerEventId,
		timestamp: '2026-08-18T03:00:00Z',
		repository: 'octocat/hello-world',
		ref: 'refs/heads/main',
	});
	if (!result.ok) throw new Error(result.error.message);
	return result.value;
};

const pullRequestActivity = (providerEventId: string): Activity => {
	const result = createPullRequestActivity({
		providerEventId,
		timestamp: '2026-08-18T03:00:00Z',
		repository: 'octocat/hello-world',
		number: '6',
		title: providerEventId,
		action: 'opened',
	});
	if (!result.ok) throw new Error(result.error.message);
	return result.value;
};

const settings = (
	overrides: Partial<DevRadarSettingsV4> = {},
): DevRadarSettingsV4 => ({
	schemaVersion: 4,
	followedPeople: [
		{
			username: 'octocat',
			githubAccountId: '583231',
			notePath: 'People/octocat.md',
			trackingStart: { mode: 'available-recent' },
			syncState: createEmptyPersonSyncState(),
		},
	],
	enabledActivityFamilies: [...ACTIVITY_FAMILIES],
	automaticSync: createDefaultAutomaticSyncSettings(),
	...overrides,
});

const ready = (value = settings()): SettingsRuntimeState => ({
	kind: 'ready',
	settings: value,
});

const successfulProvider = (
	activities: readonly Activity[],
	policy: GitHubPolicyObservation = {},
): SyncOneProviderResult => ({
	kind: 'success',
	requestAttempted: true,
	data: { activities },
	policy,
});

const dependencies = (
	value = settings(),
	providerResult: SyncOneProviderResult = successfulProvider([]),
) => {
	let current = value;
	const saveCandidateWithinMutation = vi.fn<
		SyncOneDependencies['settings']['saveCandidateWithinMutation']
	>(async (candidate: DevRadarSettingsV4) => {
		current = candidate;
		return { kind: 'saved' as const, settings: candidate };
	});
	const applyResolvedConditionsWithinMutation = vi.fn<
		NonNullable<
			SyncOneDependencies['settings']['applyResolvedConditionsWithinMutation']
		>
	>(async () => ({ kind: 'saved' as const, settings: current }));
	const settingsAuthority = {
		getSettingsState: vi.fn(() => ready(current)),
		saveCandidateWithinMutation,
		applyResolvedConditionsWithinMutation,
	};
	const process = vi.fn(
		async <T>(
			_path: string,
			transform: (markdown: string) => unknown,
		): Promise<NoteProcessResult<T>> => {
			transform(note());
			return { kind: 'changed' };
		},
	);
	const notes = {
		read: vi.fn<SyncOneDependencies['notes']['read']>(async () => ({
			kind: 'read',
			markdown: note(),
		})),
		process,
	};
	const github = {
		retrieveEvents: vi.fn(async () => providerResult),
	};
	const mutationGuard: ApplicationMutationGuard = {
		run: async <T>(operation: () => Promise<T>) => operation(),
		tryRun: async <T>(operation: () => Promise<T>) => ({
			kind: 'acquired',
			value: await operation(),
		}),
		onIdle: (callback: () => void) => {
			callback();
			return () => undefined;
		},
	};
	const deps: SyncOneDependencies = {
		settings: settingsAuthority,
		github,
		notes: notes as unknown as SyncOneDependencies['notes'],
		mutationGuard,
		now: vi
			.fn()
			.mockReturnValueOnce('2026-08-20T12:00:00.000Z')
			.mockReturnValue('2026-08-20T12:01:00.000Z'),
		isSupportedPlatform: () => true,
	};
	return {
		deps,
		github,
		notes,
		mutationGuard,
		saveCandidateWithinMutation,
		settingsAuthority,
		applyResolvedConditionsWithinMutation,
	};
};

describe('Sync One application', () => {
	it('does not start work when the lifecycle is already invalid', async () => {
		const fakes = dependencies();
		const retainProviderPolicy = vi.fn();
		const executor = new SyncPersonExecutor({
			...fakes.deps,
			lifecycle: { isCurrent: () => false },
			retainProviderPolicy,
		});

		const execution = await executor.execute({ githubAccountId: '583231' });

		expect(execution.interrupted).toEqual({
			githubAccountId: '583231',
			requestAttempted: false,
			policy: {},
		});
		expect(fakes.github.retrieveEvents).not.toHaveBeenCalled();
		expect(fakes.notes.read).not.toHaveBeenCalled();
		expect(fakes.notes.process).not.toHaveBeenCalled();
		expect(fakes.saveCandidateWithinMutation).not.toHaveBeenCalled();
		expect(retainProviderPolicy).not.toHaveBeenCalled();
	});

	it('does not start note work when the lifecycle ends after provider retrieval', async () => {
		const fakes = dependencies();
		let current = true;
		fakes.github.retrieveEvents.mockImplementation(async () => {
			current = false;
			return successfulProvider([], {
				rateLimitNotBefore: '2026-08-20T12:05:00.000Z',
			});
		});
		const latePolicy = vi.fn();
		const executor = new SyncPersonExecutor({
			...fakes.deps,
			lifecycle: { isCurrent: () => current },
			retainProviderPolicy: latePolicy,
		});

		const execution = await executor.execute({
			githubAccountId: '583231',
		});

		expect(execution.interrupted).toEqual({
			githubAccountId: '583231',
			requestAttempted: true,
			policy: { rateLimitNotBefore: '2026-08-20T12:05:00.000Z' },
		});
		expect(latePolicy).not.toHaveBeenCalled();
		expect(fakes.notes.read).not.toHaveBeenCalled();
		expect(fakes.notes.process).not.toHaveBeenCalled();
		expect(fakes.saveCandidateWithinMutation).toHaveBeenCalledOnce();
		expect(
			fakes.saveCandidateWithinMutation.mock.calls[0]?.[0]
				.githubRequestPolicy,
		).toEqual({ rateLimitNotBefore: '2026-08-20T12:05:00.000Z' });
	});

	it('retains a late provider policy in memory when durable persistence fails', async () => {
		const fakes = dependencies();
		fakes.saveCandidateWithinMutation.mockResolvedValue({
			kind: 'write-failure',
		});
		let current = true;
		fakes.github.retrieveEvents.mockImplementation(async () => {
			current = false;
			return successfulProvider([], {
				pollNotBefore: '2026-08-20T12:10:00.000Z',
			});
		});
		const retainProviderPolicy = vi.fn();
		const executor = new SyncPersonExecutor({
			...fakes.deps,
			lifecycle: { isCurrent: () => current },
			retainProviderPolicy,
		});

		const execution = await executor.execute({
			githubAccountId: '583231',
		});

		expect(execution.interrupted).toMatchObject({
			policy: { pollNotBefore: '2026-08-20T12:10:00.000Z' },
		});
		expect(retainProviderPolicy).toHaveBeenCalledWith('583231', {
			pollNotBefore: '2026-08-20T12:10:00.000Z',
		});
	});

	it('does not request provider data while a late policy observation is pending', async () => {
		const fakes = dependencies();
		const executor = new SyncPersonExecutor({
			...fakes.deps,
			hasPendingProviderPolicy: () => true,
		});

		expect(
			(await executor.execute({ githubAccountId: '583231' })).result,
		).toEqual({ kind: 'skipped', reason: 'provider-policy' });
		expect(fakes.github.retrieveEvents).not.toHaveBeenCalled();
		expect(fakes.notes.read).not.toHaveBeenCalled();
		expect(fakes.notes.process).not.toHaveBeenCalled();
		expect(fakes.saveCandidateWithinMutation).not.toHaveBeenCalled();
	});

	it.each(['failed', 'rejected'] as const)(
		'does not save a note failure when unload happens during a %s read',
		async (readOutcome) => {
			const policy = {
				pollNotBefore: '2026-08-20T12:10:00.000Z',
			};
			const fakes = dependencies(
				settings(),
				successfulProvider([], policy),
			);
			let current = true;
			fakes.notes.read.mockImplementation(async () => {
				current = false;
				if (readOutcome === 'failed')
					return {
						kind: 'failed',
						error: { kind: 'read-failure' },
					};
				throw new Error('read ended after unload');
			});
			const retainProviderPolicy = vi.fn();
			const executor = new SyncPersonExecutor({
				...fakes.deps,
				lifecycle: { isCurrent: () => current },
				retainProviderPolicy,
			});

			const execution = await executor.execute({
				githubAccountId: '583231',
			});

			expect(execution.interrupted).toMatchObject({
				requestAttempted: true,
				policy,
			});
			expect(fakes.notes.process).not.toHaveBeenCalled();
			expect(fakes.saveCandidateWithinMutation).toHaveBeenCalledOnce();
			expect(retainProviderPolicy).not.toHaveBeenCalled();
		},
	);

	it('awaits paired state persistence when unload starts after note processing', async () => {
		const fakes = dependencies(
			settings(),
			successfulProvider([activity('42')]),
		);
		let current = true;
		fakes.notes.process.mockImplementation(async (_path, transform) => {
			transform(note());
			current = false;
			return { kind: 'changed' };
		});
		let saveFinished = false;
		fakes.saveCandidateWithinMutation.mockImplementation(
			async (candidate) => {
				await Promise.resolve();
				saveFinished = true;
				return { kind: 'saved', settings: candidate };
			},
		);
		const executor = new SyncPersonExecutor({
			...fakes.deps,
			lifecycle: { isCurrent: () => current },
		});

		const execution = await executor.execute({
			githubAccountId: '583231',
		});

		expect(saveFinished).toBe(true);
		expect(execution.result).toEqual({ kind: 'updated' });
		expect(execution.interrupted).toBeUndefined();
	});

	it('retains observed provider policy when paired settings persistence fails', async () => {
		const policy = {
			rateLimitNotBefore: '2026-08-20T12:05:00.000Z',
			pollNotBefore: '2026-08-20T12:10:00.000Z',
		};
		const fakes = dependencies(
			settings(),
			successfulProvider([activity('42')], policy),
		);
		let current = true;
		fakes.notes.process.mockImplementation(async (_path, transform) => {
			transform(note());
			current = false;
			return { kind: 'changed' };
		});
		fakes.saveCandidateWithinMutation.mockResolvedValue({
			kind: 'write-failure',
		});
		const retainProviderPolicy = vi.fn();
		const executor = new SyncPersonExecutor({
			...fakes.deps,
			lifecycle: { isCurrent: () => current },
			retainProviderPolicy,
		});

		const execution = await executor.execute({ githubAccountId: '583231' });

		expect(execution.result).toEqual({
			kind: 'failed',
			reason: 'persistence',
		});
		expect(execution.interrupted).toBeUndefined();
		expect(retainProviderPolicy).toHaveBeenCalledWith('583231', policy);
	});

	it('returns busy without starting person execution when the guard is owned', async () => {
		const fakes = dependencies();
		fakes.mutationGuard.tryRun = async () => ({ kind: 'busy' });
		const executor = new SyncPersonExecutor(fakes.deps);
		const execute = vi.spyOn(executor, 'execute');
		const application = new SyncOneApplication(fakes.deps, executor);

		expect(
			await application.syncOne({ githubAccountId: '583231' }),
		).toEqual({ kind: 'busy' });
		expect(execute).not.toHaveBeenCalled();
	});

	it('resolves provider conditions from an attempted manual Sync One without changing its result', async () => {
		const value = settings({
			automaticSync: {
				...createDefaultAutomaticSyncSettings(),
				reportedUnresolvedConditions: [
					'provider-rate-limit',
					'provider-incompatibility',
				],
			},
		});
		const fakes = dependencies(value);
		const application = new SyncOneApplication(fakes.deps);

		const result = await application.syncOne({ githubAccountId: '583231' });

		expect(result).toEqual({ kind: 'unchanged' });
		expect(
			fakes.settingsAuthority.applyResolvedConditionsWithinMutation,
		).toHaveBeenCalledWith([
			'settings-recovery',
			'provider-rate-limit',
			'provider-incompatibility',
		]);
	});

	it('does not resolve provider conditions after a transport failure', async () => {
		const value = settings({
			automaticSync: {
				...createDefaultAutomaticSyncSettings(),
				reportedUnresolvedConditions: [
					'provider-rate-limit',
					'provider-incompatibility',
				],
			},
		});
		const fakes = dependencies(value, {
			kind: 'person-failure',
			requestAttempted: true,
			failure: { category: 'transport' },
			policy: {},
		});
		const application = new SyncOneApplication(fakes.deps);

		const result = await application.syncOne({ githubAccountId: '583231' });

		expect(result).toEqual({ kind: 'failed', reason: 'provider' });
		expect(
			fakes.settingsAuthority.applyResolvedConditionsWithinMutation,
		).toHaveBeenCalledWith(['settings-recovery']);
	});

	it('reports condition tracking persistence failure after updating the note', async () => {
		const fakes = dependencies(
			settings(),
			successfulProvider([activity('42')]),
		);
		fakes.applyResolvedConditionsWithinMutation.mockResolvedValue({
			kind: 'write-failure',
		});
		const application = new SyncOneApplication(fakes.deps);

		const result = await application.syncOne({ githubAccountId: '583231' });

		expect(result).toEqual({
			kind: 'condition-tracking-failure',
			result: { kind: 'updated' },
		});
		expect(fakes.notes.process).toHaveBeenCalledOnce();
	});

	it('reports an internal condition tracking failure after successful sync', async () => {
		const fakes = dependencies(
			settings(),
			successfulProvider([activity('42')]),
		);
		fakes.applyResolvedConditionsWithinMutation.mockResolvedValue({
			kind: 'internal-failure',
		});
		const application = new SyncOneApplication(fakes.deps);

		expect(
			await application.syncOne({ githubAccountId: '583231' }),
		).toEqual({
			kind: 'condition-tracking-failure',
			result: { kind: 'updated' },
		});
	});

	it('does not clear rate-limit condition when a manual response sets a future boundary', async () => {
		const value = settings({
			automaticSync: {
				...createDefaultAutomaticSyncSettings(),
				reportedUnresolvedConditions: ['provider-rate-limit'],
			},
		});
		const fakes = dependencies(
			value,
			successfulProvider([], {
				rateLimitNotBefore: '2026-08-20T12:30:00.000Z',
			}),
		);
		const application = new SyncOneApplication(fakes.deps);

		await application.syncOne({ githubAccountId: '583231' });

		expect(
			fakes.settingsAuthority.applyResolvedConditionsWithinMutation,
		).toHaveBeenCalledWith([
			'settings-recovery',
			'provider-incompatibility',
		]);
	});

	it('does not resolve provider conditions from invalid policy evidence', async () => {
		const fakes = dependencies(settings(), {
			kind: 'success',
			requestAttempted: true,
			data: { activities: [] },
			policy: {
				rateLimitNotBefore: 42 as unknown as string,
			},
		});
		const application = new SyncOneApplication(fakes.deps);

		const result = await application.syncOne({ githubAccountId: '583231' });

		expect(result).toEqual({ kind: 'failed', reason: 'configuration' });
		expect(
			fakes.settingsAuthority.applyResolvedConditionsWithinMutation,
		).toHaveBeenCalledWith(['settings-recovery']);
	});

	it('exposes whether the per-person boundary completed for Sync All', async () => {
		const executor = new SyncPersonExecutor(dependencies().deps);

		expect(await executor.execute({ githubAccountId: '583231' })).toEqual({
			result: { kind: 'unchanged' },
			safeToContinue: true,
			providerWideStop: false,
			providerObservation: {
				requestAttempted: true,
				responseReceived: true,
				policyValid: true,
				observedAt:
					'2026-08-20T12:01:00.000Z' as CanonicalPluginTimestamp,
				policy: {},
			},
		});
	});

	it('exposes provider-wide adapter failures to Sync All without changing Sync One results', async () => {
		const fakes = dependencies(settings(), {
			kind: 'provider-failure',
			requestAttempted: false,
			failure: { category: 'api-version' },
			policy: {},
		});
		const executor = new SyncPersonExecutor(fakes.deps);

		expect(await executor.execute({ githubAccountId: '583231' })).toEqual({
			result: { kind: 'failed', reason: 'provider' },
			safeToContinue: true,
			providerWideStop: 'incompatibility',
			providerObservation: {
				requestAttempted: false,
				responseReceived: true,
				policyValid: true,
				observedAt:
					'2026-08-20T12:01:00.000Z' as CanonicalPluginTimestamp,
				policy: {},
			},
		});

		const application = new SyncOneApplication(fakes.deps, executor);
		expect(
			await application.syncOne({ githubAccountId: '583231' }),
		).toEqual({ kind: 'failed', reason: 'provider' });
	});

	it('preserves the provider-wide rate-limit cause for Sync All', async () => {
		const fakes = dependencies(settings(), {
			kind: 'provider-failure',
			requestAttempted: false,
			failure: { category: 'rate-limit' },
			policy: {},
		});
		const executor = new SyncPersonExecutor(fakes.deps);

		expect(await executor.execute({ githubAccountId: '583231' })).toEqual({
			result: { kind: 'failed', reason: 'provider' },
			safeToContinue: true,
			providerWideStop: 'rate-limit',
			providerObservation: {
				requestAttempted: false,
				responseReceived: true,
				policyValid: true,
				observedAt:
					'2026-08-20T12:01:00.000Z' as CanonicalPluginTimestamp,
				policy: {},
			},
		});
	});

	it('delegates once to the shared executor under one guard acquisition', async () => {
		const fakes = dependencies();
		let guardCalls = 0;
		fakes.mutationGuard.tryRun = async <T>(operation: () => Promise<T>) => {
			guardCalls += 1;
			return { kind: 'acquired', value: await operation() };
		};
		const executor = new SyncPersonExecutor(fakes.deps);
		const execute = vi.spyOn(executor, 'execute');
		const application = new SyncOneApplication(fakes.deps, executor);

		await application.syncOne({ githubAccountId: '583231' });

		expect(guardCalls).toBe(1);
		expect(execute).toHaveBeenCalledTimes(1);
		expect(execute).toHaveBeenCalledWith({ githubAccountId: '583231' });
	});

	it('holds the shared mutation guard through retrieval, note work, and state save', async () => {
		const newActivity = activity('4');
		const fakes = dependencies(
			settings(),
			successfulProvider([newActivity]),
		);
		const trace: string[] = [];
		fakes.mutationGuard.tryRun = async <T>(operation: () => Promise<T>) => {
			trace.push('enter');
			try {
				return { kind: 'acquired', value: await operation() };
			} finally {
				trace.push('exit');
			}
		};
		fakes.github.retrieveEvents.mockImplementation(async () => {
			trace.push('provider');
			return successfulProvider([newActivity]);
		});
		fakes.notes.read.mockImplementation(async () => {
			trace.push('read');
			return { kind: 'read', markdown: note() };
		});
		fakes.notes.process.mockImplementation(async (_path, transform) => {
			trace.push('process');
			transform(note());
			return { kind: 'changed' };
		});
		fakes.saveCandidateWithinMutation.mockImplementation(
			async (candidate) => {
				trace.push('save');
				return { kind: 'saved', settings: candidate };
			},
		);

		const application = new SyncOneApplication(fakes.deps);
		const result = await application.syncOne({ githubAccountId: '583231' });

		expect(result).toEqual({ kind: 'updated' });
		expect(trace).toEqual([
			'enter',
			'provider',
			'read',
			'process',
			'save',
			'exit',
		]);
	});

	it('waits for provider completion before accessing the note', async () => {
		const fakes = dependencies();
		let resolveProvider!: (result: SyncOneProviderResult) => void;
		const providerPending = new Promise<SyncOneProviderResult>(
			(resolve) => {
				resolveProvider = resolve;
			},
		);
		fakes.github.retrieveEvents.mockReturnValue(providerPending);
		const application = new SyncOneApplication(fakes.deps);

		const sync = application.syncOne({ githubAccountId: '583231' });
		await Promise.resolve();

		expect(fakes.notes.read).not.toHaveBeenCalled();
		expect(fakes.notes.process).not.toHaveBeenCalled();
		resolveProvider(successfulProvider([]));

		await expect(sync).resolves.toEqual({ kind: 'unchanged' });
		expect(fakes.notes.read).toHaveBeenCalledTimes(1);
	});

	it('delegates tracking-start filtering before note reconciliation', async () => {
		const beforeStart = activity('10', '2026-08-19T23:59:59Z');
		const atStart = activity('11', '2026-08-20T00:00:00Z');
		const value = settings({
			followedPeople: [
				{
					...settings().followedPeople[0]!,
					trackingStart: {
						mode: 'from-date',
						at: '2026-08-20T00:00:00.000Z',
					},
				},
			],
		});
		const fakes = dependencies(
			value,
			successfulProvider([beforeStart, atStart]),
		);
		fakes.notes.process.mockImplementation(async (_path, transform) => {
			const result = (transform as CurrentContentTransform<unknown>)(
				note(),
			);
			if (result.kind !== 'replace')
				throw new Error('unexpected current-content rejection');
			expect(result.markdown).not.toContain(
				renderActivityEntry(beforeStart),
			);
			expect(result.markdown).toContain(renderActivityEntry(atStart));
			return { kind: 'changed' };
		});
		const application = new SyncOneApplication(fakes.deps);

		const result = await application.syncOne({ githubAccountId: '583231' });

		expect(result).toEqual({ kind: 'updated' });
		expect(
			fakes.saveCandidateWithinMutation.mock.calls[0]?.[0]
				.followedPeople[0]?.syncState.seenEvents,
		).toEqual([{ id: '11', createdAt: atStart.timestamp }]);
	});

	it('filters globally after provider retrieval and before note accounting', async () => {
		const push = pushActivity('20');
		const pullRequest = pullRequestActivity('21');
		const issue = activity('22');
		const fakes = dependencies(
			settings({ enabledActivityFamilies: ['issue'] }),
			successfulProvider([push, pullRequest, issue]),
		);
		fakes.notes.process.mockImplementation(async (_path, transform) => {
			const result = (transform as CurrentContentTransform<unknown>)(
				note(),
			);
			if (result.kind !== 'replace')
				throw new Error('unexpected current-content rejection');
			expect(result.markdown).toContain(renderActivityEntry(issue));
			expect(result.markdown).not.toContain(renderActivityEntry(push));
			expect(result.markdown).not.toContain(
				renderActivityEntry(pullRequest),
			);
			return { kind: 'changed' };
		});
		const application = new SyncOneApplication(fakes.deps);

		const result = await application.syncOne({ githubAccountId: '583231' });

		expect(result).toEqual({ kind: 'updated' });
		expect(
			fakes.saveCandidateWithinMutation.mock.calls[0]?.[0]
				.followedPeople[0]?.syncState.seenEvents,
		).toEqual([{ id: '22', createdAt: issue.timestamp }]);
	});

	it('validates tracking eligibility before filtering a disabled family', async () => {
		const malformed = {
			...pushActivity('23'),
			timestamp: 'not-a-canonical-timestamp',
		} as Activity;
		const fakes = dependencies(
			settings({ enabledActivityFamilies: ['issue'] }),
			successfulProvider([malformed]),
		);
		const application = new SyncOneApplication(fakes.deps);

		const result = await application.syncOne({ githubAccountId: '583231' });

		expect(result).toEqual({ kind: 'failed', reason: 'provider' });
		expect(fakes.notes.read).not.toHaveBeenCalled();
	});

	it('does not account for disabled activity and can reconsider it after re-enable', async () => {
		const push = pushActivity('30');
		const issue = activity('31');
		const fakes = dependencies(
			settings({ enabledActivityFamilies: ['issue'] }),
			successfulProvider([push, issue]),
		);
		const application = new SyncOneApplication(fakes.deps);

		expect(
			await application.syncOne({ githubAccountId: '583231' }),
		).toEqual({ kind: 'updated' });
		const afterIssueOnly =
			fakes.saveCandidateWithinMutation.mock.calls[0]?.[0];
		expect(afterIssueOnly?.followedPeople[0]?.syncState.seenEvents).toEqual(
			[{ id: '31', createdAt: issue.timestamp }],
		);

		fakes.deps.settings.getSettingsState = vi.fn(() =>
			ready({
				...afterIssueOnly!,
				enabledActivityFamilies: ['push'],
			}),
		);
		fakes.github.retrieveEvents.mockResolvedValue(
			successfulProvider([push]),
		);

		expect(
			await application.syncOne({ githubAccountId: '583231' }),
		).toEqual({ kind: 'updated' });
		const afterReenable =
			fakes.saveCandidateWithinMutation.mock.calls[1]?.[0];
		expect(afterReenable?.followedPeople[0]?.syncState.seenEvents).toEqual(
			expect.arrayContaining([
				{ id: '30', createdAt: push.timestamp },
				{ id: '31', createdAt: issue.timestamp },
			]),
		);
		expect(
			afterReenable?.followedPeople[0]?.syncState.seenEvents,
		).toHaveLength(2);
	});

	it('accepts an empty global selection without writing disabled activities', async () => {
		const push = pushActivity('40');
		const fakes = dependencies(
			settings({ enabledActivityFamilies: [] }),
			successfulProvider([push]),
		);
		const application = new SyncOneApplication(fakes.deps);

		const result = await application.syncOne({ githubAccountId: '583231' });

		expect(result).toEqual({ kind: 'unchanged' });
		expect(fakes.notes.process).not.toHaveBeenCalled();
		expect(
			fakes.saveCandidateWithinMutation.mock.calls[0]?.[0]
				.followedPeople[0]?.syncState.seenEvents,
		).toEqual([]);
	});

	it('keeps reviews and all comment kinds disabled until their families are enabled', async () => {
		const inputs = [
			createPullRequestReviewActivity({
				providerEventId: '51',
				timestamp: '2026-08-18T03:00:00Z',
				repository: 'octocat/hello-world',
				number: 5,
				reviewId: 501,
			}),
			createIssueCommentActivity({
				providerEventId: '52',
				timestamp: '2026-08-18T03:01:00Z',
				repository: 'octocat/hello-world',
				number: 6,
				target: 'issue',
				commentId: 502,
			}),
			createPullRequestReviewCommentActivity({
				providerEventId: '53',
				timestamp: '2026-08-18T03:02:00Z',
				repository: 'octocat/hello-world',
				number: 7,
				commentId: 503,
			}),
			createCommitCommentActivity({
				providerEventId: '54',
				timestamp: '2026-08-18T03:03:00Z',
				repository: 'octocat/hello-world',
				commitId: 'abcdef0123456789abcdef0123456789abcdef01',
				commentId: 504,
			}),
		];
		const activities = inputs.map((result) => {
			if (!result.ok) throw new Error(result.error.message);
			return result.value;
		});
		const fakes = dependencies(
			settings({
				enabledActivityFamilies: ['push', 'pull-request', 'issue'],
			}),
			successfulProvider(activities),
		);
		const application = new SyncOneApplication(fakes.deps);

		expect(
			await application.syncOne({ githubAccountId: '583231' }),
		).toEqual({ kind: 'unchanged' });
		expect(
			fakes.saveCandidateWithinMutation.mock.calls[0]?.[0]
				.followedPeople[0]?.syncState.seenEvents,
		).toEqual([]);
		expect(fakes.notes.process).not.toHaveBeenCalled();

		const afterDisabledRun =
			fakes.saveCandidateWithinMutation.mock.calls[0]?.[0];
		fakes.deps.settings.getSettingsState = vi.fn(() =>
			ready({
				...afterDisabledRun!,
				enabledActivityFamilies: [
					'push',
					'pull-request',
					'pull-request-review',
					'issue',
					'comment',
				],
			}),
		);

		expect(
			await application.syncOne({ githubAccountId: '583231' }),
		).toEqual({ kind: 'updated' });
		expect(
			fakes.saveCandidateWithinMutation.mock.calls[1]?.[0]
				.followedPeople[0]?.syncState.seenEvents,
		).toEqual(
			expect.arrayContaining(
				activities.map((item) => ({
					id: item.providerEventId,
					createdAt: item.timestamp,
				})),
			),
		);
		const afterEnabledRun =
			fakes.saveCandidateWithinMutation.mock.calls[1]?.[0];
		if (!afterEnabledRun)
			throw new Error('expected persisted opt-in state');
		fakes.deps.settings.getSettingsState = vi.fn(() =>
			ready(afterEnabledRun),
		);

		expect(
			await application.syncOne({ githubAccountId: '583231' }),
		).toEqual({ kind: 'unchanged' });
		expect(fakes.notes.process).toHaveBeenCalledTimes(1);
		expect(
			fakes.saveCandidateWithinMutation.mock.calls[1]?.[0]
				.followedPeople[0]?.syncState.seenEvents,
		).toHaveLength(4);
	});

	it('fails closed on unsupported platforms before provider or note work', async () => {
		const fakes = dependencies();
		const application = new SyncOneApplication({
			...fakes.deps,
			isSupportedPlatform: () => false,
		});

		const result = await application.syncOne({ githubAccountId: '583231' });

		expect(result).toEqual({
			kind: 'failed',
			reason: 'unsupported-platform',
		});
		expect(fakes.github.retrieveEvents).not.toHaveBeenCalled();
		expect(fakes.notes.read).not.toHaveBeenCalled();
	});

	it('updates the note and persists confirmed sync state by durable account ID', async () => {
		const newActivity = activity('1');
		const fakes = dependencies(
			settings(),
			successfulProvider([newActivity]),
		);
		const application = new SyncOneApplication(fakes.deps);

		const result = await application.syncOne({ githubAccountId: '583231' });

		expect(result).toEqual({ kind: 'updated' });
		expect(fakes.github.retrieveEvents).toHaveBeenCalledWith(
			expect.objectContaining({
				username: 'octocat',
				githubAccountId: '583231',
			}),
		);
		expect(fakes.saveCandidateWithinMutation).toHaveBeenCalledTimes(1);
		expect(
			fakes.saveCandidateWithinMutation.mock.calls[0]?.[0]
				.followedPeople[0]?.syncState,
		).toMatchObject({
			lastSuccessfulSyncAt: '2026-08-20T12:01:00.000Z',
			lastAttemptAt: '2026-08-20T12:00:00.000Z',
			seenEvents: [{ id: '1', createdAt: newActivity.timestamp }],
		});
	});

	it('rereads authoritative person settings inside the mutation guard', async () => {
		const authoritative = settings({
			followedPeople: [
				{
					...settings().followedPeople[0]!,
					username: 'current-octocat',
					notePath: 'People/current-octocat.md',
				},
			],
		});
		const fakes = dependencies();
		fakes.notes.read.mockResolvedValue({
			kind: 'read',
			markdown: note().replaceAll('octocat', 'current-octocat'),
		});
		fakes.mutationGuard.tryRun = async <T>(operation: () => Promise<T>) => {
			vi.spyOn(fakes.deps.settings, 'getSettingsState').mockReturnValue(
				ready(authoritative),
			);
			return { kind: 'acquired', value: await operation() };
		};

		const application = new SyncOneApplication(fakes.deps);

		const result = await application.syncOne({ githubAccountId: '583231' });

		expect(result).toEqual({ kind: 'unchanged' });
		expect(fakes.github.retrieveEvents).toHaveBeenCalledWith(
			expect.objectContaining({
				username: 'current-octocat',
				githubAccountId: '583231',
			}),
		);
		expect(fakes.notes.read).toHaveBeenCalledWith(
			'People/current-octocat.md',
		);
	});

	it('does not process an identical note when no note-derived accounting is needed', async () => {
		const fakes = dependencies();
		const application = new SyncOneApplication(fakes.deps);

		const result = await application.syncOne({ githubAccountId: '583231' });

		expect(result).toEqual({ kind: 'unchanged' });
		expect(fakes.notes.read).toHaveBeenCalledTimes(1);
		expect(fakes.notes.process).not.toHaveBeenCalled();
	});

	it('reprocesses current content when reconciliation needs accounting even if Markdown is unchanged', async () => {
		const existing = activity('1');
		const fakes = dependencies(
			settings({
				followedPeople: [
					{
						...settings().followedPeople[0]!,
						syncState: createEmptyPersonSyncState(),
					},
				],
			}),
			successfulProvider([existing]),
		);
		fakes.notes.read.mockResolvedValue({
			kind: 'read',
			markdown: note(`\n${renderActivityEntry(existing)}\n`),
		});
		fakes.notes.process.mockImplementation(async (_path, transform) => {
			transform(note(`\n${renderActivityEntry(existing)}\n`));
			return { kind: 'unchanged' };
		});
		const application = new SyncOneApplication(fakes.deps);

		const result = await application.syncOne({ githubAccountId: '583231' });

		expect(result).toEqual({ kind: 'unchanged' });
		expect(fakes.notes.process).toHaveBeenCalledTimes(1);
		expect(
			fakes.saveCandidateWithinMutation.mock.calls[0]?.[0]
				.followedPeople[0]?.syncState.seenEvents,
		).toEqual([{ id: '1', createdAt: existing.timestamp }]);
	});

	it('recomputes against current Markdown supplied by the note mutation callback', async () => {
		const newActivity = activity('2', '2026-08-19T03:00:00Z', 'new');
		const retainedActivity = activity(
			'1',
			'2026-08-18T03:00:00Z',
			'retained',
		);
		const fakes = dependencies(
			settings(),
			successfulProvider([newActivity]),
		);
		const currentMarkdown = note(
			`\n${renderActivityEntry(retainedActivity)}\n`,
		);
		fakes.notes.read.mockResolvedValue({
			kind: 'read',
			markdown: note(),
		});
		fakes.notes.process.mockImplementation(async (_path, transform) => {
			const result = (transform as CurrentContentTransform<unknown>)(
				currentMarkdown,
			);
			if (result.kind !== 'replace')
				throw new Error('unexpected current-content rejection');
			expect(result.markdown).toContain(
				renderActivityEntry(retainedActivity),
			);
			expect(result.markdown).toContain(renderActivityEntry(newActivity));
			return { kind: 'changed' };
		});

		const application = new SyncOneApplication(fakes.deps);

		const result = await application.syncOne({ githubAccountId: '583231' });

		expect(result).toEqual({ kind: 'updated' });
		expect(fakes.notes.process).toHaveBeenCalledTimes(1);
	});

	it('persists observed polling and global rate-limit boundaries on success', async () => {
		const fakes = dependencies(
			settings(),
			successfulProvider([], {
				pollNotBefore: '2026-08-20T12:10:00.000Z',
				rateLimitNotBefore: '2026-08-20T12:20:00.000Z',
			}),
		);
		const application = new SyncOneApplication(fakes.deps);

		const result = await application.syncOne({ githubAccountId: '583231' });

		expect(result).toEqual({ kind: 'unchanged' });
		const saved = fakes.saveCandidateWithinMutation.mock.calls[0]?.[0];
		expect(saved?.githubRequestPolicy).toEqual({
			rateLimitNotBefore: '2026-08-20T12:20:00.000Z',
		});
		expect(saved?.followedPeople[0]?.syncState.github).toEqual({
			pollNotBefore: '2026-08-20T12:10:00.000Z',
		});
	});

	it('returns skipped without work when a person policy boundary is in the future', async () => {
		const value = settings({
			followedPeople: [
				{
					...settings().followedPeople[0]!,
					syncState: {
						...settings().followedPeople[0]!.syncState,
						github: { pollNotBefore: '2026-08-21T00:00:00.000Z' },
					},
				},
			],
		});
		const fakes = dependencies(value);
		const application = new SyncOneApplication(fakes.deps);

		const result = await application.syncOne({ githubAccountId: '583231' });

		expect(result).toEqual({ kind: 'skipped', reason: 'provider-policy' });
		expect(fakes.github.retrieveEvents).not.toHaveBeenCalled();
		expect(fakes.notes.read).not.toHaveBeenCalled();
		expect(fakes.saveCandidateWithinMutation).not.toHaveBeenCalled();
	});

	it('returns skipped without work when a global policy boundary is in the future', async () => {
		const value = settings({
			githubRequestPolicy: {
				rateLimitNotBefore: '2026-08-21T00:00:00.000Z',
			},
		});
		const fakes = dependencies(value);
		const application = new SyncOneApplication(fakes.deps);

		const result = await application.syncOne({ githubAccountId: '583231' });

		expect(result).toEqual({ kind: 'skipped', reason: 'provider-policy' });
		expect(fakes.github.retrieveEvents).not.toHaveBeenCalled();
		expect(fakes.notes.read).not.toHaveBeenCalled();
		expect(fakes.saveCandidateWithinMutation).not.toHaveBeenCalled();
	});

	it('honors a provider policy skip at the application decision boundary', async () => {
		const boundary = '2026-08-20T12:00:00.000Z';
		const fakes = dependencies(
			settings({
				githubRequestPolicy: { rateLimitNotBefore: boundary },
			}),
			{
				kind: 'no-request',
				requestAttempted: false,
				notBefore: boundary,
				policy: {},
			},
		);
		const application = new SyncOneApplication(fakes.deps);

		const result = await application.syncOne({ githubAccountId: '583231' });

		expect(result).toEqual({ kind: 'skipped', reason: 'provider-policy' });
		expect(fakes.github.retrieveEvents).toHaveBeenCalledOnce();
		expect(fakes.notes.read).not.toHaveBeenCalled();
		expect(fakes.saveCandidateWithinMutation).not.toHaveBeenCalled();
	});

	it('fails stale durable selections before provider or note work', async () => {
		const fakes = dependencies();
		const application = new SyncOneApplication(fakes.deps);

		const result = await application.syncOne({ githubAccountId: '999999' });

		expect(result).toEqual({ kind: 'failed', reason: 'invalid-selection' });
		expect(fakes.github.retrieveEvents).not.toHaveBeenCalled();
		expect(fakes.notes.read).not.toHaveBeenCalled();
	});

	it('fails duplicate durable selections before provider or note work', async () => {
		const fakes = dependencies(
			settings({
				followedPeople: [
					...settings().followedPeople,
					{
						username: 'hubot',
						githubAccountId: '583231',
						notePath: 'People/hubot.md',
						trackingStart: { mode: 'available-recent' },
						syncState: createEmptyPersonSyncState(),
					},
				],
			}),
		);
		const application = new SyncOneApplication(fakes.deps);

		const result = await application.syncOne({ githubAccountId: '583231' });

		expect(result).toEqual({ kind: 'failed', reason: 'invalid-selection' });
		expect(fakes.github.retrieveEvents).not.toHaveBeenCalled();
		expect(fakes.notes.read).not.toHaveBeenCalled();
	});

	it('returns a note failure when the associated note cannot be read', async () => {
		const fakes = dependencies();
		fakes.notes.read.mockResolvedValue({
			kind: 'failed',
			error: { kind: 'read-failure' },
		});
		const application = new SyncOneApplication(fakes.deps);

		const result = await application.syncOne({ githubAccountId: '583231' });

		expect(result).toEqual({ kind: 'failed', reason: 'note' });
		expect(fakes.saveCandidateWithinMutation).toHaveBeenCalledOnce();
	});

	it('returns a note failure for ambiguous retained PR reconciliation', async () => {
		const first = detailPullRequestActivity('1', 'Title A');
		const second = detailPullRequestActivity('2', 'Title B');
		const fakes = dependencies(
			settings(),
			successfulProvider([detailPullRequestActivity('3', 'Title C')]),
		);
		fakes.notes.read.mockResolvedValue({
			kind: 'read',
			markdown: note(
				[renderActivityEntry(first), renderActivityEntry(second)].join(
					'\n',
				),
			),
		});
		const application = new SyncOneApplication(fakes.deps);

		const result = await application.syncOne({ githubAccountId: '583231' });

		expect(result).toEqual({ kind: 'failed', reason: 'note' });
	});

	it('returns an internal failure when a provider capability rejects', async () => {
		const fakes = dependencies();
		fakes.github.retrieveEvents.mockRejectedValue(new Error('boom'));
		const application = new SyncOneApplication(fakes.deps);

		const result = await application.syncOne({ githubAccountId: '583231' });

		expect(result).toEqual({ kind: 'failed', reason: 'internal' });
		expect(fakes.saveCandidateWithinMutation).toHaveBeenCalledOnce();
	});

	it('treats a non-policy zero-request result as a failed attempted execution', async () => {
		const fakes = dependencies(settings(), {
			kind: 'provider-failure',
			requestAttempted: false,
			failure: { category: 'transport-contract' },
			policy: {},
		});
		const application = new SyncOneApplication(fakes.deps);

		const result = await application.syncOne({ githubAccountId: '583231' });

		expect(result).toEqual({ kind: 'failed', reason: 'provider' });
		expect(
			fakes.saveCandidateWithinMutation.mock.calls[0]?.[0]
				.followedPeople[0]?.syncState.lastAttemptAt,
		).toBe('2026-08-20T12:00:00.000Z');
	});

	it('classifies invalid provider policy as configuration while recording the attempt', async () => {
		const fakes = dependencies(settings(), {
			kind: 'provider-failure',
			requestAttempted: false,
			failure: { category: 'invalid-policy' },
			policy: {},
		});
		const application = new SyncOneApplication(fakes.deps);

		const result = await application.syncOne({ githubAccountId: '583231' });

		expect(result).toEqual({ kind: 'failed', reason: 'configuration' });
		expect(
			fakes.saveCandidateWithinMutation.mock.calls[0]?.[0]
				.followedPeople[0]?.syncState.lastAttemptAt,
		).toBe('2026-08-20T12:00:00.000Z');
	});

	it('persists valid policy observations on a failed provider execution', async () => {
		const fakes = dependencies(settings(), {
			kind: 'provider-failure',
			requestAttempted: true,
			failure: { category: 'transport-contract' },
			policy: {
				pollNotBefore: '2026-08-20T12:10:00.000Z',
				rateLimitNotBefore: '2026-08-20T12:20:00.000Z',
			},
		});
		const application = new SyncOneApplication(fakes.deps);

		const result = await application.syncOne({ githubAccountId: '583231' });

		expect(result).toEqual({ kind: 'failed', reason: 'provider' });
		const saved = fakes.saveCandidateWithinMutation.mock.calls[0]?.[0];
		expect(saved?.githubRequestPolicy).toEqual({
			rateLimitNotBefore: '2026-08-20T12:20:00.000Z',
		});
		expect(saved?.followedPeople[0]?.syncState).toMatchObject({
			lastAttemptAt: '2026-08-20T12:00:00.000Z',
			github: { pollNotBefore: '2026-08-20T12:10:00.000Z' },
		});
	});

	it('keeps the note and enters settings recovery when state persistence fails, then recovers canonically', async () => {
		const firstActivity = detailPullRequestActivity('3', 'Title A');
		const recoveredActivity = detailPullRequestActivity('3', 'Title B');
		const initialSettings = settings();
		let noteMarkdown = note();
		let saveCalls = 0;
		const persistence = {
			load: vi.fn(async () => ({
				kind: 'loaded' as const,
				settings: initialSettings,
				needsMigration: false,
			})),
			save: vi.fn(async (candidate: DevRadarSettingsV4) => {
				saveCalls += 1;
				if (saveCalls === 1) return { kind: 'write-failure' as const };
				return { kind: 'saved' as const, settings: candidate };
			}),
		};
		const mutationGuard: ApplicationMutationGuard = {
			run: async <T>(operation: () => Promise<T>) => operation(),
			tryRun: async <T>(operation: () => Promise<T>) => ({
				kind: 'acquired',
				value: await operation(),
			}),
			onIdle: (callback: () => void) => {
				callback();
				return () => undefined;
			},
		};
		const settingsAuthority = new SettingsApplication(
			persistence,
			() => true,
			mutationGuard,
		);
		await settingsAuthority.load();
		const notes: SyncOneDependencies['notes'] = {
			read: vi.fn(async () => ({
				kind: 'read' as const,
				markdown: noteMarkdown,
			})),
			process: async <T>(
				_path: string,
				transform: CurrentContentTransform<T>,
			): Promise<NoteProcessResult<T>> => {
				const result = transform(noteMarkdown);
				if (result.kind === 'reject')
					return {
						kind: 'failed',
						error: {
							kind: 'transform-rejection',
							error: result.error,
						},
					};
				const changed = result.markdown !== noteMarkdown;
				noteMarkdown = result.markdown;
				return { kind: changed ? 'changed' : 'unchanged' };
			},
		};
		const github = {
			retrieveEvents: vi
				.fn()
				.mockResolvedValueOnce(successfulProvider([firstActivity]))
				.mockResolvedValueOnce(successfulProvider([recoveredActivity])),
		};
		const now = vi
			.fn()
			.mockReturnValueOnce('2026-08-20T12:00:00.000Z')
			.mockReturnValue('2026-08-20T12:01:00.000Z');
		const application = new SyncOneApplication({
			settings: settingsAuthority,
			github,
			notes,
			mutationGuard,
			now,
			isSupportedPlatform: () => true,
		});

		const first = await application.syncOne({ githubAccountId: '583231' });

		expect(first).toEqual({
			kind: 'condition-tracking-failure',
			result: { kind: 'failed', reason: 'persistence' },
		});
		expect(noteMarkdown).toContain(renderActivityEntry(firstActivity));
		expect(noteMarkdown).not.toContain(
			renderActivityEntry(recoveredActivity),
		);
		expect(settingsAuthority.getSettingsState()).toEqual({
			kind: 'recovery',
			diagnostic: { kind: 'write-failure' },
		});
		const blocked = await application.syncOne({
			githubAccountId: '583231',
		});
		expect(blocked).toEqual({
			kind: 'failed',
			reason: 'settings-not-ready',
		});
		expect(github.retrieveEvents).toHaveBeenCalledTimes(1);

		await settingsAuthority.retrySettingsLoad();
		const recovered = await application.syncOne({
			githubAccountId: '583231',
		});

		expect(recovered).toEqual({ kind: 'unchanged' });
		expect(github.retrieveEvents).toHaveBeenCalledTimes(2);
		expect(persistence.save).toHaveBeenCalledTimes(2);
		expect(
			persistence.save.mock.calls[1]?.[0].followedPeople[0]?.syncState
				.seenEvents,
		).toEqual([{ id: '3', createdAt: firstActivity.timestamp }]);
	});
});
