import { describe, expect, it, vi } from 'vitest';
import type { ApplicationMutationGuard } from '../src/application/mutation-guard';
import { createApplicationMutationGuard } from '../src/application/mutation-guard';
import type {
	CurrentContentTransform,
	NotePersistence,
	NoteProcessResult,
} from '../src/application/note-persistence';
import { SyncAllApplication } from '../src/application/sync-all';
import type { SettingsRuntimeState } from '../src/application/settings';
import type {
	SyncPersonExecution,
	SyncPersonExecutor,
} from '../src/application/sync-person';
import { SyncPersonExecutor as RealSyncPersonExecutor } from '../src/application/sync-person';
import { ACTIVITY_FAMILIES, createIssueActivity } from '../src/domain/activity';
import { renderNewPersonNote } from '../src/domain/person-note';
import {
	createEmptyPersonSyncState,
	createDefaultAutomaticSyncSettings,
	type CanonicalPluginTimestamp,
	type DevRadarSettingsV4,
	type FollowedPersonV1,
} from '../src/domain/settings';
import type { SyncOneResult } from '../src/application/sync-one';

const person = (
	username: string,
	githubAccountId: string,
	patch: Partial<FollowedPersonV1> = {},
): FollowedPersonV1 => ({
	username,
	githubAccountId,
	notePath: `People/${username}.md`,
	trackingStart: { mode: 'available-recent' },
	syncState: createEmptyPersonSyncState(),
	...patch,
});

const settings = (people: readonly FollowedPersonV1[]): DevRadarSettingsV4 => ({
	schemaVersion: 4,
	followedPeople: [...people],
	enabledActivityFamilies: [...ACTIVITY_FAMILIES],
	automaticSync: createDefaultAutomaticSyncSettings(),
});

const ready = (value: DevRadarSettingsV4): SettingsRuntimeState => ({
	kind: 'ready',
	settings: value,
});

describe('Sync All application', () => {
	it('returns busy without queueing when another operation owns the guard', async () => {
		const followed = [person('octocat', '20')];
		const guard = createApplicationMutationGuard();
		let release!: () => void;
		const pending = new Promise<void>((resolve) => {
			release = resolve;
		});
		const owner = guard.run(async () => pending);
		const execute = vi.fn<SyncPersonExecutor['execute']>();
		const application = new SyncAllApplication({
			settings: { getSettingsState: () => ready(settings(followed)) },
			executor: { execute },
			mutationGuard: guard,
			now: () => '2026-09-23T12:00:00.000Z',
			isSupportedPlatform: () => true,
		});

		expect(await application.syncAll()).toEqual({ kind: 'busy' });
		expect(execute).not.toHaveBeenCalled();
		release();
		await owner;
	});

	it('resolves manual Sync All conditions without writing automatic status', async () => {
		const followed = [person('octocat', '20')];
		const applyResolvedConditionsWithinMutation = vi.fn(async () => ({
			kind: 'saved' as const,
			settings: settings(followed),
		}));
		const application = new SyncAllApplication({
			settings: {
				getSettingsState: () => ready(settings(followed)),
				applyResolvedConditionsWithinMutation,
			},
			executor: {
				execute: async () => ({
					result: { kind: 'updated' },
					safeToContinue: true,
					providerWideStop: false,
					providerObservation: {
						requestAttempted: true,
						responseReceived: true,
						policyValid: true,
						observedAt:
							'2026-09-23T12:00:00.000Z' as CanonicalPluginTimestamp,
						policy: {},
					},
				}),
			},
			mutationGuard: createApplicationMutationGuard(),
			now: () => '2026-09-23T12:00:00.000Z',
			isSupportedPlatform: () => true,
		});

		const result = await application.syncAll();

		expect(result.kind).toBe('completed');
		expect(applyResolvedConditionsWithinMutation).toHaveBeenCalledWith([
			'settings-recovery',
			'person-failure',
			'provider-rate-limit',
			'provider-incompatibility',
		]);
	});

	it('preserves completed outcomes and reports condition tracking save failure', async () => {
		const followed = [person('octocat', '20')];
		const application = new SyncAllApplication({
			settings: {
				getSettingsState: () => ready(settings(followed)),
				applyResolvedConditionsWithinMutation: async () => ({
					kind: 'write-failure',
				}),
			},
			executor: {
				execute: async () => ({
					result: { kind: 'updated' },
					safeToContinue: true,
					providerWideStop: false,
				}),
			},
			mutationGuard: createApplicationMutationGuard(),
			now: () => '2026-09-23T12:00:00.000Z',
			isSupportedPlatform: () => true,
		});

		expect(await application.syncAll()).toEqual({
			kind: 'completed',
			outcomes: [{ username: 'octocat', result: { kind: 'updated' } }],
			conditionTrackingFailure: true,
		});
	});

	it('reports internal condition tracking failure after successful Sync All', async () => {
		const followed = [person('octocat', '20')];
		const application = new SyncAllApplication({
			settings: {
				getSettingsState: () => ready(settings(followed)),
				applyResolvedConditionsWithinMutation: async () => ({
					kind: 'internal-failure',
				}),
			},
			executor: {
				execute: async () => ({
					result: { kind: 'updated' },
					safeToContinue: true,
					providerWideStop: false,
				}),
			},
			mutationGuard: createApplicationMutationGuard(),
			now: () => '2026-09-23T12:00:00.000Z',
			isSupportedPlatform: () => true,
		});

		expect(await application.syncAll()).toMatchObject({
			kind: 'completed',
			conditionTrackingFailure: true,
		});
	});

	it('does not resolve provider warnings from an attempted request with no response', async () => {
		const followed = [person('octocat', '20')];
		const applyResolvedConditionsWithinMutation = vi.fn(async () => ({
			kind: 'saved' as const,
			settings: settings(followed),
		}));
		const application = new SyncAllApplication({
			settings: {
				getSettingsState: () => ready(settings(followed)),
				applyResolvedConditionsWithinMutation,
			},
			executor: {
				execute: async () => ({
					result: { kind: 'failed', reason: 'provider' },
					safeToContinue: true,
					providerWideStop: false,
					providerObservation: {
						requestAttempted: true,
						responseReceived: false,
						policyValid: true,
						observedAt:
							'2026-09-23T12:00:00.000Z' as CanonicalPluginTimestamp,
						policy: {},
					},
				}),
			},
			mutationGuard: createApplicationMutationGuard(),
			now: () => '2026-09-23T12:00:00.000Z',
			isSupportedPlatform: () => true,
		});

		await application.syncAll();

		expect(applyResolvedConditionsWithinMutation).toHaveBeenCalledWith([
			'settings-recovery',
		]);
	});

	it('stops after lifecycle interruption without counting the interrupted person', async () => {
		const followed = [
			person('first', '20'),
			person('second', '21'),
			person('third', '22'),
		];
		let current = true;
		let calls = 0;
		const execute = vi.fn<SyncPersonExecutor['execute']>(
			async (selection) => {
				calls += 1;
				if (selection.githubAccountId === '20')
					return {
						result: { kind: 'updated' },
						safeToContinue: true,
						providerWideStop: false,
					};
				current = false;
				return {
					result: { kind: 'failed', reason: 'internal' },
					safeToContinue: false,
					providerWideStop: false,
					interrupted: {
						githubAccountId: '21',
						requestAttempted: true,
						policy: {},
					},
				};
			},
		);
		const application = new SyncAllApplication({
			settings: { getSettingsState: () => ready(settings(followed)) },
			executor: { execute },
			mutationGuard: createApplicationMutationGuard(),
			now: () => '2026-09-23T12:00:00.000Z',
			isSupportedPlatform: () => true,
			lifecycle: { isCurrent: () => current },
		});

		expect(await application.syncAll()).toEqual({
			kind: 'interrupted',
			outcomes: [{ username: 'first', result: { kind: 'updated' } }],
			unattempted: 1,
			interruptedPerson: {
				githubAccountId: '21',
				requestAttempted: true,
				policy: {},
			},
		});
		expect(calls).toBe(2);
	});

	it('preserves completed outcomes when unload happens before the next person', async () => {
		const followed = [person('first', '20'), person('second', '21')];
		let current = true;
		const execute = vi.fn<SyncPersonExecutor['execute']>(async () => {
			current = false;
			return {
				result: { kind: 'updated' },
				safeToContinue: true,
				providerWideStop: false,
			};
		});
		const application = new SyncAllApplication({
			settings: { getSettingsState: () => ready(settings(followed)) },
			executor: { execute },
			mutationGuard: createApplicationMutationGuard(),
			now: () => '2026-09-23T12:00:00.000Z',
			isSupportedPlatform: () => true,
			lifecycle: { isCurrent: () => current },
		});

		expect(await application.syncAll()).toEqual({
			kind: 'interrupted',
			outcomes: [{ username: 'first', result: { kind: 'updated' } }],
			unattempted: 1,
		});
		expect(execute).toHaveBeenCalledTimes(1);
	});

	it('stops before person work when settings are not ready', async () => {
		const executor: Pick<SyncPersonExecutor, 'execute'> = {
			execute: vi.fn(),
		};
		const application = new SyncAllApplication({
			settings: {
				getSettingsState: () => ({
					kind: 'recovery',
					diagnostic: { kind: 'read-failure' },
				}),
			},
			executor,
			mutationGuard: createApplicationMutationGuard(),
			now: () => '2026-09-23T12:00:00.000Z',
			isSupportedPlatform: () => true,
		});

		expect(await application.syncAll()).toEqual({
			kind: 'failed',
			reason: 'settings-not-ready',
		});
		expect(executor.execute).not.toHaveBeenCalled();
	});

	it('rejects invalid V2 settings before person work', async () => {
		const invalid = {
			...settings([person('octocat', '20')]),
			schemaVersion: 1,
		} as unknown as DevRadarSettingsV4;
		const executor: Pick<SyncPersonExecutor, 'execute'> = {
			execute: vi.fn(),
		};
		const application = new SyncAllApplication({
			settings: { getSettingsState: () => ready(invalid) },
			executor,
			mutationGuard: createApplicationMutationGuard(),
			now: () => '2026-09-23T12:00:00.000Z',
			isSupportedPlatform: () => true,
		});

		expect(await application.syncAll()).toEqual({
			kind: 'failed',
			reason: 'configuration',
		});
		expect(executor.execute).not.toHaveBeenCalled();
	});

	it('fails closed before reading settings on an unsupported platform', async () => {
		const getSettingsState = vi.fn(() =>
			ready(settings([person('octocat', '20')])),
		);
		const executor: Pick<SyncPersonExecutor, 'execute'> = {
			execute: vi.fn(),
		};
		const application = new SyncAllApplication({
			settings: { getSettingsState },
			executor,
			mutationGuard: createApplicationMutationGuard(),
			now: () => '2026-09-23T12:00:00.000Z',
			isSupportedPlatform: () => false,
		});

		expect(await application.syncAll()).toEqual({
			kind: 'failed',
			reason: 'unsupported-platform',
		});
		expect(getSettingsState).not.toHaveBeenCalled();
		expect(executor.execute).not.toHaveBeenCalled();
	});

	it('returns empty without invoking the executor when nobody is followed', async () => {
		const executor: Pick<SyncPersonExecutor, 'execute'> = {
			execute: vi.fn(),
		};
		const application = new SyncAllApplication({
			settings: { getSettingsState: () => ready(settings([])) },
			executor,
			mutationGuard: createApplicationMutationGuard(),
			now: () => '2026-09-23T12:00:00.000Z',
			isSupportedPlatform: () => true,
		});

		expect(await application.syncAll()).toEqual({ kind: 'empty' });
		expect(executor.execute).not.toHaveBeenCalled();
	});

	it('continues after person polling skips and persisted ordinary failures', async () => {
		const followed = [
			person('zebra', '20'),
			person('octocat', '10'),
			person('owl', '30'),
		];
		const executor: Pick<SyncPersonExecutor, 'execute'> = {
			execute: vi
				.fn<SyncPersonExecutor['execute']>()
				.mockResolvedValueOnce({
					result: { kind: 'skipped', reason: 'provider-policy' },
					safeToContinue: true,
					providerWideStop: false,
				})
				.mockResolvedValueOnce({
					result: { kind: 'failed', reason: 'provider' },
					safeToContinue: true,
					providerWideStop: false,
				})
				.mockResolvedValueOnce({
					result: { kind: 'unchanged' },
					safeToContinue: true,
					providerWideStop: false,
				}),
		};
		const application = new SyncAllApplication({
			settings: { getSettingsState: () => ready(settings(followed)) },
			executor,
			mutationGuard: createApplicationMutationGuard(),
			now: () => '2026-09-23T12:00:00.000Z',
			isSupportedPlatform: () => true,
		});

		const result = await application.syncAll();

		expect(executor.execute).toHaveBeenCalledTimes(3);
		expect(result).toEqual({
			kind: 'completed',
			outcomes: [
				{
					username: 'zebra',
					result: { kind: 'skipped', reason: 'provider-policy' },
				},
				{
					username: 'octocat',
					result: { kind: 'failed', reason: 'provider' },
				},
				{ username: 'owl', result: { kind: 'unchanged' } },
			],
		});
	});

	it('keeps a real earlier sync update when a later person fails normally', async () => {
		const followed = [person('zebra', '20'), person('octocat', '10')];
		const successfulSyncAt = '2026-09-23T12:00:00.000Z';
		const initial = settings(followed);
		let runtime: SettingsRuntimeState = ready(initial);
		const settingsAuthority = {
			getSettingsState: () => runtime,
			saveCandidateWithinMutation: async (
				candidate: DevRadarSettingsV4,
			) => {
				runtime = ready(candidate);
				return { kind: 'saved' as const, settings: candidate };
			},
		};
		const activity = createIssueActivity({
			providerEventId: '100',
			timestamp: '2026-09-23T11:00:00Z',
			repository: 'zebra/project',
			number: '5',
			title: 'A successful earlier update',
			action: 'opened',
		});
		if (!activity.ok) throw new Error(activity.error.message);
		const noteMarkdown = new Map<string, string>();
		for (const followedPerson of followed) {
			const rendered = renderNewPersonNote({
				username: followedPerson.username,
				githubId: followedPerson.githubAccountId,
			});
			if (!rendered.ok) throw new Error(rendered.error.kind);
			noteMarkdown.set(followedPerson.notePath, rendered.value);
		}
		const notes: Pick<NotePersistence, 'read' | 'process'> = {
			read: async (path) => {
				const markdown = noteMarkdown.get(path);
				return markdown === undefined
					? { kind: 'failed', error: { kind: 'missing-target' } }
					: { kind: 'read', markdown };
			},
			process: async <T>(
				path: string,
				transform: CurrentContentTransform<T>,
			): Promise<NoteProcessResult<T>> => {
				const markdown = noteMarkdown.get(path);
				if (markdown === undefined)
					return {
						kind: 'failed',
						error: { kind: 'missing-target' },
					};
				const result = transform(markdown);
				if (result.kind === 'reject')
					return {
						kind: 'failed',
						error: {
							kind: 'transform-rejection',
							error: result.error,
						},
					};
				if (result.markdown === markdown) return { kind: 'unchanged' };
				noteMarkdown.set(path, result.markdown);
				return { kind: 'changed' };
			},
		};
		const executor = new RealSyncPersonExecutor({
			settings: settingsAuthority,
			github: {
				retrieveEvents: async ({ username }) =>
					username === 'zebra'
						? {
								kind: 'success',
								requestAttempted: true,
								data: { activities: [activity.value] },
								policy: {},
							}
						: {
								kind: 'person-failure',
								requestAttempted: true,
								failure: { category: 'transport' },
								policy: {},
							},
			},
			notes,
			now: () => successfulSyncAt,
			isSupportedPlatform: () => true,
		});
		const application = new SyncAllApplication({
			settings: settingsAuthority,
			executor,
			mutationGuard: createApplicationMutationGuard(),
			now: () => successfulSyncAt,
			isSupportedPlatform: () => true,
		});

		expect(await application.syncAll()).toEqual({
			kind: 'completed',
			outcomes: [
				{
					username: 'zebra',
					result: { kind: 'updated' },
					providerObservation: {
						requestAttempted: true,
						responseReceived: true,
						policyValid: true,
						observedAt:
							'2026-09-23T12:00:00.000Z' as CanonicalPluginTimestamp,
						policy: {},
					},
				},
				{
					username: 'octocat',
					result: { kind: 'failed', reason: 'provider' },
					providerObservation: {
						requestAttempted: true,
						responseReceived: false,
						policyValid: true,
						observedAt:
							'2026-09-23T12:00:00.000Z' as CanonicalPluginTimestamp,
						policy: {},
					},
				},
			],
		});
		expect(runtime).toMatchObject({
			kind: 'ready',
			settings: {
				followedPeople: [
					{
						username: 'zebra',
						syncState: {
							lastSuccessfulSyncAt: successfulSyncAt,
							seenEvents: [{ id: '100' }],
						},
					},
					{
						username: 'octocat',
						syncState: { lastAttemptAt: successfulSyncAt },
					},
				],
			},
		});
		expect(noteMarkdown.get('People/zebra.md')).toContain(
			'A successful earlier update',
		);
	});

	it('stops after a newly persisted global policy boundary and counts remaining people as skipped', async () => {
		const followed = [
			person('zebra', '20'),
			person('octocat', '10'),
			person('owl', '30'),
		];
		let runtime: SettingsRuntimeState = ready(settings(followed));
		const executor: Pick<SyncPersonExecutor, 'execute'> = {
			execute: vi.fn<SyncPersonExecutor['execute']>(async () => {
				const current = runtime;
				if (current.kind !== 'ready')
					throw new Error('settings unavailable');
				runtime = ready({
					...current.settings,
					githubRequestPolicy: {
						rateLimitNotBefore: '2026-09-23T12:30:00.000Z',
					},
				});
				return {
					result: { kind: 'failed', reason: 'provider' },
					safeToContinue: true,
					providerWideStop: 'rate-limit',
				};
			}),
		};
		const application = new SyncAllApplication({
			settings: { getSettingsState: () => runtime },
			executor,
			mutationGuard: createApplicationMutationGuard(),
			now: () => '2026-09-23T12:00:00.000Z',
			isSupportedPlatform: () => true,
		});

		const result = await application.syncAll();

		expect(executor.execute).toHaveBeenCalledTimes(1);
		expect(result).toEqual({
			kind: 'completed',
			outcomes: [
				{
					username: 'zebra',
					result: { kind: 'failed', reason: 'provider' },
					providerWideStop: 'rate-limit',
				},
			],
			stop: { kind: 'provider-policy', skipped: 2 },
		});
	});

	it('reports incompatibility when the failed request also persists a global boundary', async () => {
		const followed = [
			person('zebra', '20'),
			person('octocat', '10'),
			person('owl', '30'),
		];
		let runtime: SettingsRuntimeState = ready(settings(followed));
		const executor: Pick<SyncPersonExecutor, 'execute'> = {
			execute: vi.fn<SyncPersonExecutor['execute']>(async () => {
				const current = runtime;
				if (current.kind !== 'ready')
					throw new Error('settings unavailable');
				runtime = ready({
					...current.settings,
					githubRequestPolicy: {
						rateLimitNotBefore: '2026-09-23T12:30:00.000Z',
					},
				});
				return {
					result: { kind: 'failed', reason: 'provider' },
					safeToContinue: true,
					providerWideStop: 'incompatibility',
				};
			}),
		};
		const application = new SyncAllApplication({
			settings: { getSettingsState: () => runtime },
			executor,
			mutationGuard: createApplicationMutationGuard(),
			now: () => '2026-09-23T12:00:00.000Z',
			isSupportedPlatform: () => true,
		});

		const result = await application.syncAll();

		expect(executor.execute).toHaveBeenCalledTimes(1);
		expect(result).toMatchObject({
			kind: 'completed',
			stop: { kind: 'provider-incompatibility', skipped: 2 },
		});
	});

	it('stops on a global policy boundary that is already active', async () => {
		const followed = [
			person('zebra', '20'),
			person('octocat', '10'),
			person('owl', '30'),
		];
		const executor: Pick<SyncPersonExecutor, 'execute'> = {
			execute: vi.fn<SyncPersonExecutor['execute']>().mockResolvedValue({
				result: { kind: 'skipped', reason: 'provider-policy' },
				safeToContinue: true,
				providerWideStop: false,
			}),
		};
		const application = new SyncAllApplication({
			settings: {
				getSettingsState: () =>
					ready({
						...settings(followed),
						githubRequestPolicy: {
							rateLimitNotBefore: '2026-09-23T12:30:00.000Z',
						},
					}),
			},
			executor,
			mutationGuard: createApplicationMutationGuard(),
			now: () => '2026-09-23T12:00:00.000Z',
			isSupportedPlatform: () => true,
		});

		const result = await application.syncAll();

		expect(executor.execute).toHaveBeenCalledTimes(1);
		expect(result).toEqual({
			kind: 'completed',
			outcomes: [
				{
					username: 'zebra',
					result: { kind: 'skipped', reason: 'provider-policy' },
				},
			],
			stop: { kind: 'provider-policy', skipped: 2 },
		});
	});

	it('stops remaining people after a provider-wide failure without a global timestamp', async () => {
		const followed = [
			person('zebra', '20'),
			person('octocat', '10'),
			person('owl', '30'),
		];
		const executor: Pick<SyncPersonExecutor, 'execute'> = {
			execute: vi.fn(async (): Promise<SyncPersonExecution> => ({
				result: { kind: 'failed', reason: 'provider' },
				safeToContinue: true,
				providerWideStop: 'incompatibility',
			})),
		};
		const application = new SyncAllApplication({
			settings: { getSettingsState: () => ready(settings(followed)) },
			executor,
			mutationGuard: createApplicationMutationGuard(),
			now: () => '2026-09-23T12:00:00.000Z',
			isSupportedPlatform: () => true,
		});

		const result = await application.syncAll();

		expect(executor.execute).toHaveBeenCalledTimes(1);
		expect(result).toEqual({
			kind: 'completed',
			outcomes: [
				{
					username: 'zebra',
					result: { kind: 'failed', reason: 'provider' },
					providerWideStop: 'incompatibility',
				},
			],
			stop: { kind: 'provider-incompatibility', skipped: 2 },
		});
	});

	it('reports a rate-limit stop when its boundary expires before the settings reread', async () => {
		const followed = [
			person('zebra', '20'),
			person('octocat', '10'),
			person('owl', '30'),
		];
		let runtime: SettingsRuntimeState = ready(settings(followed));
		const executor: Pick<SyncPersonExecutor, 'execute'> = {
			execute: vi.fn<SyncPersonExecutor['execute']>(async () => {
				const current = runtime;
				if (current.kind !== 'ready')
					throw new Error('settings unavailable');
				runtime = ready({
					...current.settings,
					githubRequestPolicy: {
						rateLimitNotBefore: '2026-09-23T12:00:30.000Z',
					},
				});
				return {
					result: { kind: 'failed', reason: 'provider' },
					safeToContinue: true,
					providerWideStop: 'rate-limit',
				};
			}),
		};
		const instants = [
			'2026-09-23T12:00:00.000Z',
			'2026-09-23T12:00:01.000Z',
			'2026-09-23T12:01:00.000Z',
		];
		let instantIndex = 0;
		const application = new SyncAllApplication({
			settings: { getSettingsState: () => runtime },
			executor,
			mutationGuard: createApplicationMutationGuard(),
			now: () => instants[instantIndex++] ?? '2026-09-23T12:01:01.000Z',
			isSupportedPlatform: () => true,
		});

		const result = await application.syncAll();

		expect(executor.execute).toHaveBeenCalledTimes(1);
		expect(result).toMatchObject({
			kind: 'completed',
			stop: { kind: 'provider-rate-limit', skipped: 2 },
		});
	});

	it('does not stop for a global policy boundary that has expired by the reread', async () => {
		const followed = [person('zebra', '20'), person('octocat', '10')];
		let runtime: SettingsRuntimeState = ready(settings(followed));
		let calls = 0;
		const executor: Pick<SyncPersonExecutor, 'execute'> = {
			execute: vi.fn<SyncPersonExecutor['execute']>(async () => {
				calls += 1;
				if (calls === 1) {
					const current = runtime;
					if (current.kind !== 'ready')
						throw new Error('settings unavailable');
					runtime = ready({
						...current.settings,
						githubRequestPolicy: {
							rateLimitNotBefore: '2026-09-23T12:30:00.000Z',
						},
					});
					return {
						result: { kind: 'failed', reason: 'provider' },
						safeToContinue: true,
						providerWideStop: false,
					};
				}
				return {
					result: { kind: 'unchanged' },
					safeToContinue: true,
					providerWideStop: false,
				};
			}),
		};
		const instants = [
			'2026-09-23T12:00:00.000Z',
			'2026-09-23T12:01:00.000Z',
			'2026-09-23T12:31:00.000Z',
			'2026-09-23T12:32:00.000Z',
			'2026-09-23T12:33:00.000Z',
		];
		let instantIndex = 0;
		const application = new SyncAllApplication({
			settings: { getSettingsState: () => runtime },
			executor,
			mutationGuard: createApplicationMutationGuard(),
			now: () => instants[instantIndex++] ?? '2026-09-23T12:33:00.000Z',
			isSupportedPlatform: () => true,
		});

		const result = await application.syncAll();

		expect(executor.execute).toHaveBeenCalledTimes(2);
		expect(result).toMatchObject({
			kind: 'completed',
			outcomes: [
				{
					username: 'zebra',
					result: { kind: 'failed', reason: 'provider' },
				},
				{ username: 'octocat', result: { kind: 'unchanged' } },
			],
		});
	});

	it('stops after settings leave ready state and counts remaining people as unattempted', async () => {
		const followed = [person('zebra', '20'), person('octocat', '10')];
		let runtime: SettingsRuntimeState = ready(settings(followed));
		const executor: Pick<SyncPersonExecutor, 'execute'> = {
			execute: vi.fn<SyncPersonExecutor['execute']>(async () => {
				runtime = {
					kind: 'recovery',
					diagnostic: { kind: 'read-failure' },
				};
				return {
					result: { kind: 'updated' },
					safeToContinue: true,
					providerWideStop: false,
				};
			}),
		};
		const application = new SyncAllApplication({
			settings: { getSettingsState: () => runtime },
			executor,
			mutationGuard: createApplicationMutationGuard(),
			now: () => '2026-09-23T12:00:00.000Z',
			isSupportedPlatform: () => true,
		});

		const result = await application.syncAll();

		expect(executor.execute).toHaveBeenCalledTimes(1);
		expect(result).toEqual({
			kind: 'completed',
			outcomes: [{ username: 'zebra', result: { kind: 'updated' } }],
			stop: { kind: 'settings-recovery', unattempted: 1 },
		});
	});

	it('keeps completed outcomes when a settings reread throws before the next person', async () => {
		const followed = [person('zebra', '20'), person('octocat', '10')];
		let reads = 0;
		const executor: Pick<SyncPersonExecutor, 'execute'> = {
			execute: vi.fn(async (): Promise<SyncPersonExecution> => ({
				result: { kind: 'updated' },
				safeToContinue: true,
				providerWideStop: false,
			})),
		};
		const application = new SyncAllApplication({
			settings: {
				getSettingsState: () => {
					reads += 1;
					if (reads === 4) throw new Error('settings read failed');
					return ready(settings(followed));
				},
			},
			executor,
			mutationGuard: createApplicationMutationGuard(),
			now: () => '2026-09-23T12:00:00.000Z',
			isSupportedPlatform: () => true,
		});

		const result = await application.syncAll();

		expect(executor.execute).toHaveBeenCalledTimes(1);
		expect(result).toEqual({
			kind: 'completed',
			outcomes: [{ username: 'zebra', result: { kind: 'updated' } }],
			stop: { kind: 'run-failure', reason: 'internal', unattempted: 1 },
		});
	});

	it('stops after an executor failure without a completed persistence boundary', async () => {
		const followed = [person('zebra', '20'), person('octocat', '10')];
		const getSettingsState = vi.fn(() => ready(settings(followed)));
		const executor: Pick<SyncPersonExecutor, 'execute'> = {
			execute: vi.fn(async (): Promise<SyncPersonExecution> => ({
				result: { kind: 'failed', reason: 'internal' },
				safeToContinue: false,
				providerWideStop: false,
			})),
		};
		const application = new SyncAllApplication({
			settings: { getSettingsState },
			executor,
			mutationGuard: createApplicationMutationGuard(),
			now: () => '2026-09-23T12:00:00.000Z',
			isSupportedPlatform: () => true,
		});

		const result = await application.syncAll();

		expect(executor.execute).toHaveBeenCalledTimes(1);
		expect(result).toEqual({
			kind: 'completed',
			outcomes: [
				{
					username: 'zebra',
					result: { kind: 'failed', reason: 'internal' },
				},
			],
			stop: { kind: 'run-failure', reason: 'internal', unattempted: 1 },
		});
	});

	it('stops on failed persistence and reports only the remaining people as unattempted', async () => {
		const followed = [
			person('zebra', '20'),
			person('octocat', '10'),
			person('owl', '30'),
		];
		const executor: Pick<SyncPersonExecutor, 'execute'> = {
			execute: vi
				.fn<SyncPersonExecutor['execute']>()
				.mockResolvedValueOnce({
					result: { kind: 'updated' },
					safeToContinue: true,
					providerWideStop: false,
				})
				.mockResolvedValueOnce({
					result: { kind: 'failed', reason: 'persistence' },
					safeToContinue: false,
					providerWideStop: false,
				}),
		};
		const application = new SyncAllApplication({
			settings: { getSettingsState: () => ready(settings(followed)) },
			executor,
			mutationGuard: createApplicationMutationGuard(),
			now: () => '2026-09-23T12:00:00.000Z',
			isSupportedPlatform: () => true,
		});

		const result = await application.syncAll();

		expect(executor.execute).toHaveBeenCalledTimes(2);
		expect(result).toEqual({
			kind: 'completed',
			outcomes: [
				{ username: 'zebra', result: { kind: 'updated' } },
				{
					username: 'octocat',
					result: { kind: 'failed', reason: 'persistence' },
				},
			],
			stop: { kind: 'settings-recovery', unattempted: 1 },
		});
	});

	it('holds one guard and executes people sequentially in persisted order', async () => {
		const followed = [person('zebra', '20'), person('octocat', '10')];
		let runtime: SettingsRuntimeState = ready(settings(followed));
		const getSettingsState = vi.fn(() => runtime);
		const events: string[] = [];
		const results: Record<string, SyncOneResult> = {
			'20': { kind: 'updated' },
			'10': { kind: 'unchanged' },
		};
		const executor: Pick<SyncPersonExecutor, 'execute'> = {
			execute: vi.fn<SyncPersonExecutor['execute']>(
				async ({ githubAccountId }) => {
					events.push(`start:${githubAccountId}`);
					if (githubAccountId === '20') {
						const current = runtime;
						if (current.kind !== 'ready')
							throw new Error('settings not ready');
						runtime = ready({
							...current.settings,
							followedPeople: current.settings.followedPeople.map(
								(item) =>
									item.githubAccountId === '20'
										? {
												...item,
												syncState: {
													...item.syncState,
													lastAttemptAt:
														'2026-09-23T12:00:00.000Z',
												},
											}
										: item,
							),
						});
					}
					await Promise.resolve();
					const current = runtime;
					if (current.kind !== 'ready')
						throw new Error('settings not ready');
					events.push(
						`end:${githubAccountId}:${current.settings.followedPeople[0]?.syncState.lastAttemptAt ?? 'initial'}`,
					);
					return {
						result: results[githubAccountId] ?? {
							kind: 'failed',
							reason: 'internal',
						},
						safeToContinue: true,
						providerWideStop: false,
					};
				},
			),
		};
		let guardCalls = 0;
		const mutationGuard: ApplicationMutationGuard = {
			run: async <T>(operation: () => Promise<T>) => {
				return operation();
			},
			tryRun: async <T>(operation: () => Promise<T>) => {
				guardCalls += 1;
				return { kind: 'acquired', value: await operation() };
			},
			onIdle: (callback: () => void) => {
				callback();
				return () => undefined;
			},
		};
		const application = new SyncAllApplication({
			settings: { getSettingsState },
			executor,
			mutationGuard,
			now: () => '2026-09-23T12:00:00.000Z',
			isSupportedPlatform: () => true,
		});

		const result = await application.syncAll();

		expect(guardCalls).toBe(1);
		expect(executor.execute).toHaveBeenNthCalledWith(1, {
			githubAccountId: '20',
		});
		expect(executor.execute).toHaveBeenNthCalledWith(2, {
			githubAccountId: '10',
		});
		expect(events).toEqual([
			'start:20',
			'end:20:2026-09-23T12:00:00.000Z',
			'start:10',
			'end:10:2026-09-23T12:00:00.000Z',
		]);
		expect(getSettingsState).toHaveBeenCalled();
		expect(result).toEqual({
			kind: 'completed',
			outcomes: [
				{ username: 'zebra', result: { kind: 'updated' } },
				{ username: 'octocat', result: { kind: 'unchanged' } },
			],
		});
	});
});
