import { describe, expect, it, vi } from 'vitest';
import {
	AutomaticSyncCoordinator,
	mapSyncAllResultToStatus,
} from '../src/application/automatic-sync';
import { createApplicationMutationGuard } from '../src/application/mutation-guard';
import { SyncAllApplication } from '../src/application/sync-all';
import { SyncOneApplication } from '../src/application/sync-one';
import { SyncPersonExecutor } from '../src/application/sync-person';
import {
	SettingsApplication,
	type SettingsPersistence,
} from '../src/application/settings';
import type { SyncAllResult } from '../src/application/sync-all';
import {
	createEmptySettingsV4,
	createEmptyPersonSyncState,
	type CanonicalPluginTimestamp,
	type AutomaticSyncResultStatus,
	type DevRadarSettingsV4,
} from '../src/domain/settings';

const NOW = '2026-12-29T12:00:00.000Z';
const CANONICAL_NOW = NOW as CanonicalPluginTimestamp;
const RATE_LIMIT = '2026-12-29T12:30:00.000Z';

function readySettings(
	patch: Partial<DevRadarSettingsV4['automaticSync']> = {},
): DevRadarSettingsV4 {
	return {
		...createEmptySettingsV4(),
		automaticSync: {
			...createEmptySettingsV4().automaticSync,
			...patch,
		},
	};
}

function statusPatch(
	patch: Partial<AutomaticSyncResultStatus> = {},
): AutomaticSyncResultStatus {
	return {
		observedAt: NOW,
		triggerSequence: 1,
		trigger: 'startup',
		result: 'updated',
		updatedCount: 1,
		unchangedCount: 0,
		failedCount: 0,
		skippedCount: 0,
		unattemptedCount: 0,
		conditions: [],
		...patch,
	};
}

function applicationFor(
	result: SyncAllResult,
	initial = readySettings(),
	lifecycle: { isCurrent: () => boolean } = { isCurrent: () => true },
	hooks: { beforeSave?: () => Promise<void> } = {},
) {
	const saved: DevRadarSettingsV4[] = [];
	const persistence: SettingsPersistence = {
		load: async () => ({
			kind: 'loaded',
			settings: initial,
			needsMigration: false,
		}),
		save: async (candidate) => {
			const settings = candidate as DevRadarSettingsV4;
			await hooks.beforeSave?.();
			saved.push(settings);
			return { kind: 'saved', settings };
		},
	};
	const mutationGuard = createApplicationMutationGuard();
	const settings = new SettingsApplication(
		persistence,
		() => true,
		mutationGuard,
		lifecycle,
	);
	const syncAll = { syncAllWithinMutation: vi.fn(async () => result) };
	const coordinator = new AutomaticSyncCoordinator({
		settings,
		syncAll,
		mutationGuard,
		lifecycle,
		now: () => NOW,
		isSupportedPlatform: () => true,
	});
	return { coordinator, settings, syncAll, saved, mutationGuard };
}

describe('automatic sync coordination', () => {
	it('does not hand off a notice when unload occurs during status persistence', async () => {
		let current = true;
		let releaseSave!: () => void;
		let statusSaveStarted!: () => void;
		const saveGate = new Promise<void>((resolve) => {
			releaseSave = resolve;
		});
		const saveStarted = new Promise<void>((resolve) => {
			statusSaveStarted = resolve;
		});
		const view = applicationFor(
			{
				kind: 'completed',
				outcomes: [
					{
						username: 'octocat',
						result: { kind: 'updated' },
						providerObservation: {
							requestAttempted: true,
							policyValid: true,
							observedAt: CANONICAL_NOW,
							policy: { rateLimitNotBefore: RATE_LIMIT },
						},
					},
				],
			},
			readySettings({ syncOnStartup: true }),
			{ isCurrent: () => current },
			{
				beforeSave: async () => {
					statusSaveStarted();
					await saveGate;
				},
			},
		);
		await view.settings.load();

		const pending = view.coordinator.trigger('startup');
		await saveStarted;
		current = false;
		releaseSave();

		await expect(pending).resolves.toEqual({
			kind: 'not-attempted',
			reason: 'interrupted',
		});
		expect(view.settings.getSettingsState()).toMatchObject({
			kind: 'ready',
			settings: {
				automaticSync: { reportedUnresolvedConditions: [] },
			},
		});
	});

	it('maps empty and top-level failures without guessing selected people', () => {
		expect(
			mapSyncAllResultToStatus(
				{ kind: 'empty' },
				'startup',
				1,
				CANONICAL_NOW,
				CANONICAL_NOW,
			),
		).toMatchObject({ result: 'empty', updatedCount: 0, skippedCount: 0 });
		const failure = mapSyncAllResultToStatus(
			{ kind: 'failed', reason: 'internal' },
			'periodic',
			2,
			CANONICAL_NOW,
			CANONICAL_NOW,
		);
		expect(failure).toMatchObject({
			result: 'failed',
			stop: { kind: 'run-failure', reason: 'internal' },
		});
		expect(failure?.unattemptedCount).toBeUndefined();
	});

	it('maps a run failure after the last person with exact zero unattempted', () => {
		const status = mapSyncAllResultToStatus(
			{
				kind: 'completed',
				outcomes: [
					{ username: 'octocat', result: { kind: 'updated' } },
				],
				stop: {
					kind: 'run-failure',
					reason: 'internal',
					unattempted: 0,
				},
			},
			'startup',
			3,
			CANONICAL_NOW,
			CANONICAL_NOW,
		);
		expect(status).toMatchObject({
			result: 'partial',
			updatedCount: 1,
			unattemptedCount: 0,
			stop: {
				kind: 'run-failure',
				reason: 'internal',
				unattemptedCount: 0,
			},
		});
	});

	it('preserves final-person provider evidence as a zero-skip stop', () => {
		const status = mapSyncAllResultToStatus(
			{
				kind: 'completed',
				outcomes: [
					{
						username: 'octocat',
						result: { kind: 'failed', reason: 'provider' },
						providerWideStop: 'rate-limit',
						providerObservation: {
							requestAttempted: true,
							policyValid: true,
							observedAt: CANONICAL_NOW,
							policy: { rateLimitNotBefore: RATE_LIMIT },
						},
					},
				],
			},
			'startup',
			4,
			CANONICAL_NOW,
			CANONICAL_NOW,
		);
		expect(status).toMatchObject({
			result: 'failed',
			failedCount: 1,
			conditions: ['provider-rate-limit'],
			stop: {
				kind: 'provider-rate-limit',
				skippedCount: 0,
				nextPermittedAt: RATE_LIMIT,
			},
		});
	});

	it('records quota exhaustion from a successful final person as a provider stop', () => {
		const status = mapSyncAllResultToStatus(
			{
				kind: 'completed',
				outcomes: [
					{
						username: 'octocat',
						result: { kind: 'updated' },
						providerObservation: {
							requestAttempted: true,
							policyValid: true,
							observedAt: CANONICAL_NOW,
							policy: { rateLimitNotBefore: RATE_LIMIT },
						},
					},
				],
			},
			'startup',
			5,
			CANONICAL_NOW,
			CANONICAL_NOW,
		);

		expect(status).toMatchObject({
			result: 'updated',
			updatedCount: 1,
			conditions: ['provider-rate-limit'],
			stop: {
				kind: 'provider-rate-limit',
				skippedCount: 0,
				nextPermittedAt: RATE_LIMIT,
			},
		});
	});

	it('does not attach a polling boundary to an incompatibility-only stop', async () => {
		const view = applicationFor(
			{
				kind: 'completed',
				outcomes: [
					{
						username: 'octocat',
						result: { kind: 'failed', reason: 'provider' },
						providerWideStop: 'incompatibility',
						providerObservation: {
							requestAttempted: true,
							policyValid: true,
							observedAt: CANONICAL_NOW,
							policy: { pollNotBefore: RATE_LIMIT },
						},
					},
				],
			},
			readySettings({ syncOnStartup: true }),
		);
		await view.settings.load();

		const result = await view.coordinator.trigger('startup');

		expect(result).toMatchObject({
			kind: 'attempted',
			status: {
				result: 'failed',
				conditions: ['provider-incompatibility'],
				stop: { kind: 'provider-incompatibility', skippedCount: 0 },
			},
		});
		expect(
			view.saved.at(-1)?.automaticSync.lastAutomaticSync,
		).toMatchObject({
			stop: { kind: 'provider-incompatibility', skippedCount: 0 },
		});
	});

	it('suppresses an unresolved warning after its notice is recorded', async () => {
		const view = applicationFor(
			{
				kind: 'completed',
				outcomes: [
					{
						username: 'octocat',
						result: { kind: 'updated' },
						providerObservation: {
							requestAttempted: true,
							policyValid: true,
							observedAt: CANONICAL_NOW,
							policy: { rateLimitNotBefore: RATE_LIMIT },
						},
					},
				],
			},
			readySettings({
				syncOnStartup: true,
				periodicSyncEnabled: true,
			}),
		);
		await view.settings.load();

		const first = await view.coordinator.trigger('startup');
		if (first.kind !== 'attempted')
			throw new Error('expected an attempted automatic sync');
		expect(first.newConditions).toEqual(['provider-rate-limit']);
		expect(
			await view.settings.recordAutomaticNoticeShown(
				first.noticeGenerations,
				first.noticeClaimId,
				first.newConditions,
			),
		).toMatchObject({ kind: 'saved' });

		const repeated = await view.coordinator.trigger('startup');

		expect(repeated).toMatchObject({
			kind: 'attempted',
			newConditions: [],
		});
		const state = view.settings.getSettingsState();
		expect(
			state.kind === 'ready'
				? state.settings.automaticSync.reportedUnresolvedConditions
				: [],
		).toEqual(['provider-rate-limit']);
	});

	it('does not hand off a condition already awaiting notice acknowledgement', async () => {
		const view = applicationFor(
			{
				kind: 'completed',
				outcomes: [
					{
						username: 'octocat',
						result: { kind: 'updated' },
						providerObservation: {
							requestAttempted: true,
							policyValid: true,
							observedAt: CANONICAL_NOW,
							policy: { rateLimitNotBefore: RATE_LIMIT },
						},
					},
				],
			},
			readySettings({
				syncOnStartup: true,
				periodicSyncEnabled: true,
			}),
		);
		await view.settings.load();

		const first = await view.coordinator.trigger('startup');
		const overlapping = await view.coordinator.trigger('periodic');

		expect(first).toMatchObject({
			kind: 'attempted',
			newConditions: ['provider-rate-limit'],
		});
		expect(overlapping).toMatchObject({
			kind: 'attempted',
			newConditions: [],
		});
		if (first.kind !== 'attempted')
			throw new Error('expected an attempted automatic sync');

		await view.settings.releaseAutomaticNoticeClaim(
			first.noticeGenerations,
			first.noticeClaimId,
			first.newConditions,
		);
		const retried = await view.coordinator.trigger('periodic');
		expect(retried).toMatchObject({
			kind: 'attempted',
			newConditions: ['provider-rate-limit'],
		});
		if (retried.kind !== 'attempted')
			throw new Error('expected a retried automatic sync');
		expect(retried.noticeClaimId).not.toBe(first.noticeClaimId);

		await view.settings.recordAutomaticNoticeShown(
			first.noticeGenerations,
			first.noticeClaimId,
			first.newConditions,
		);
		await view.settings.releaseAutomaticNoticeClaim(
			first.noticeGenerations,
			first.noticeClaimId,
			first.newConditions,
		);
		const stillClaimed = await view.coordinator.trigger('periodic');
		expect(stillClaimed).toMatchObject({
			kind: 'attempted',
			newConditions: [],
		});

		await view.settings.releaseAutomaticNoticeClaim(
			retried.noticeGenerations,
			retried.noticeClaimId,
			retried.newConditions,
		);
		const released = await view.coordinator.trigger('periodic');
		expect(released).toMatchObject({
			kind: 'attempted',
			newConditions: ['provider-rate-limit'],
		});
	});

	it('ignores a notice acknowledgement after its condition state changes', async () => {
		for (const change of ['preference', 'resolution'] as const) {
			const view = applicationFor(
				{
					kind: 'completed',
					outcomes: [
						{
							username: 'octocat',
							result: { kind: 'updated' },
							providerObservation: {
								requestAttempted: true,
								policyValid: true,
								observedAt: CANONICAL_NOW,
								policy: { rateLimitNotBefore: RATE_LIMIT },
							},
						},
					],
				},
				readySettings({ syncOnStartup: true }),
			);
			await view.settings.load();
			const first = await view.coordinator.trigger('startup');
			if (first.kind !== 'attempted')
				throw new Error('expected an attempted automatic sync');

			if (change === 'preference')
				await view.settings.saveAutomaticPreferences({
					noticePreference: 'all-results',
				});
			else
				await view.settings.applyResolvedConditionsWithinMutation([
					'provider-rate-limit',
				]);

			await view.settings.recordAutomaticNoticeShown(
				first.noticeGenerations,
				first.noticeClaimId,
				first.newConditions,
			);

			const state = view.settings.getSettingsState();
			expect(
				state.kind === 'ready'
					? state.settings.automaticSync.reportedUnresolvedConditions
					: [],
			).toEqual([]);
		}
	});

	it('rejects a notice after automatic evidence resolves its condition', async () => {
		const view = applicationFor(
			{
				kind: 'completed',
				outcomes: [
					{
						username: 'octocat',
						result: { kind: 'updated' },
						providerObservation: {
							requestAttempted: true,
							policyValid: true,
							observedAt: CANONICAL_NOW,
							policy: { rateLimitNotBefore: RATE_LIMIT },
						},
					},
				],
			},
			readySettings({ syncOnStartup: true }),
		);
		await view.settings.load();
		const first = await view.coordinator.trigger('startup');
		if (first.kind !== 'attempted')
			throw new Error('expected an attempted automatic sync');

		view.settings.updateAutomaticStatusInMemory(
			statusPatch({
				triggerSequence: 2,
				result: 'busy',
				updatedCount: 0,
				conditions: [],
			}),
		);
		await view.settings.applyAutomaticSyncUpdateWithinMutation({
			status: statusPatch({
				triggerSequence: 3,
				result: 'unchanged',
				updatedCount: 0,
				unchangedCount: 1,
				conditions: [],
			}),
			resolvedConditions: ['settings-recovery', 'provider-rate-limit'],
		});

		await view.settings.recordAutomaticNoticeShown(
			first.noticeGenerations,
			first.noticeClaimId,
			first.newConditions,
		);

		const state = view.settings.getSettingsState();
		expect(
			state.kind === 'ready'
				? state.settings.automaticSync.reportedUnresolvedConditions
				: [],
		).toEqual([]);
	});

	it('keeps a warning acknowledgement valid after unrelated resolution evidence', async () => {
		const view = applicationFor(
			{
				kind: 'completed',
				outcomes: [
					{
						username: 'octocat',
						result: { kind: 'updated' },
						providerObservation: {
							requestAttempted: true,
							policyValid: true,
							observedAt: CANONICAL_NOW,
							policy: { rateLimitNotBefore: RATE_LIMIT },
						},
					},
				],
			},
			readySettings({ syncOnStartup: true }),
		);
		await view.settings.load();
		const first = await view.coordinator.trigger('startup');
		if (first.kind !== 'attempted')
			throw new Error('expected an attempted automatic sync');

		view.settings.updateAutomaticStatusInMemory(
			statusPatch({
				triggerSequence: 2,
				result: 'busy',
				updatedCount: 0,
				conditions: [],
			}),
		);
		await view.settings.applyResolvedConditionsWithinMutation([
			'settings-recovery',
		]);
		await view.settings.recordAutomaticNoticeShown(
			first.noticeGenerations,
			first.noticeClaimId,
			first.newConditions,
		);

		const state = view.settings.getSettingsState();
		expect(
			state.kind === 'ready'
				? state.settings.automaticSync.reportedUnresolvedConditions
				: [],
		).toEqual(['provider-rate-limit']);
	});

	it('ignores a notice acknowledgement from an unloaded plugin', async () => {
		let current = true;
		const view = applicationFor(
			{
				kind: 'completed',
				outcomes: [
					{
						username: 'octocat',
						result: { kind: 'updated' },
						providerObservation: {
							requestAttempted: true,
							policyValid: true,
							observedAt: CANONICAL_NOW,
							policy: { rateLimitNotBefore: RATE_LIMIT },
						},
					},
				],
			},
			readySettings({ syncOnStartup: true }),
			{ isCurrent: () => current },
		);
		await view.settings.load();
		const result = await view.coordinator.trigger('startup');
		if (result.kind !== 'attempted')
			throw new Error('expected an attempted automatic sync');

		current = false;
		await expect(
			view.settings.recordAutomaticNoticeShown(
				result.noticeGenerations,
				result.noticeClaimId,
				result.newConditions,
			),
		).resolves.toMatchObject({ kind: 'internal-failure' });
		expect(view.settings.getSettingsState()).toMatchObject({
			kind: 'ready',
			settings: {
				automaticSync: { reportedUnresolvedConditions: [] },
			},
		});
	});

	it('records global policy-only skips with a boundary and no warning condition', () => {
		const status = mapSyncAllResultToStatus(
			{
				kind: 'completed',
				outcomes: [
					{
						username: 'octocat',
						result: { kind: 'skipped', reason: 'provider-policy' },
						providerPolicyBlocked: true,
						providerObservation: {
							requestAttempted: false,
							policyValid: true,
							observedAt: CANONICAL_NOW,
							policy: { rateLimitNotBefore: RATE_LIMIT },
						},
					},
				],
			},
			'startup',
			5,
			CANONICAL_NOW,
			CANONICAL_NOW,
		);

		expect(status).toMatchObject({
			result: 'skipped',
			skippedCount: 1,
			conditions: [],
			stop: {
				kind: 'provider-policy',
				skippedCount: 0,
				nextPermittedAt: RATE_LIMIT,
			},
		});
	});

	it('records per-person policy-only skips with their known polling boundary', () => {
		const pollNotBefore = '2026-12-29T12:20:00.000Z';
		const status = mapSyncAllResultToStatus(
			{
				kind: 'completed',
				outcomes: [
					{
						username: 'octocat',
						result: { kind: 'skipped', reason: 'provider-policy' },
						providerObservation: {
							requestAttempted: false,
							policyValid: true,
							observedAt: CANONICAL_NOW,
							policy: { pollNotBefore },
						},
					},
				],
			},
			'startup',
			6,
			CANONICAL_NOW,
			CANONICAL_NOW,
		);

		expect(status).toMatchObject({
			result: 'skipped',
			stop: {
				kind: 'provider-policy',
				skippedCount: 0,
				nextPermittedAt: pollNotBefore,
			},
		});
	});

	it('seeds trigger sequences from persisted status and saves automatic results', async () => {
		const previous = statusPatch({ triggerSequence: 8 });
		const initial = readySettings({
			syncOnStartup: true,
			lastAutomaticSync: previous,
		});
		const view = applicationFor(
			{
				kind: 'completed',
				outcomes: [
					{ username: 'octocat', result: { kind: 'updated' } },
				],
			},
			initial,
		);
		await view.settings.load();

		const result = await view.coordinator.trigger('startup');

		expect(result).toMatchObject({
			kind: 'attempted',
			status: { triggerSequence: 9, result: 'updated', updatedCount: 1 },
		});
		expect(
			view.saved.at(-1)?.automaticSync.lastAutomaticSync,
		).toMatchObject({
			triggerSequence: 9,
			result: 'updated',
		});
		expect(view.syncAll.syncAllWithinMutation).toHaveBeenCalledTimes(1);
	});

	it('keeps a newer busy status when an older automatic save completes', async () => {
		const initial: DevRadarSettingsV4 = {
			...readySettings({
				syncOnStartup: true,
				periodicSyncEnabled: true,
			}),
			followedPeople: [
				{
					username: 'octocat',
					githubAccountId: '42',
					notePath: 'People/octocat.md',
					trackingStart: { mode: 'available-recent' },
					syncState: createEmptyPersonSyncState(),
				},
			],
		};
		let releaseOlderSave!: () => void;
		const olderSave = new Promise<void>((resolve) => {
			releaseOlderSave = resolve;
		});
		let releaseBusySave!: () => void;
		const busySave = new Promise<void>((resolve) => {
			releaseBusySave = resolve;
		});
		let olderSaveStarted!: () => void;
		const olderStarted = new Promise<void>((resolve) => {
			olderSaveStarted = resolve;
		});
		let busySaveStarted!: () => void;
		const busyStarted = new Promise<void>((resolve) => {
			busySaveStarted = resolve;
		});
		let saveCount = 0;
		const persisted: DevRadarSettingsV4[] = [];
		const persistence: SettingsPersistence = {
			load: async () => ({
				kind: 'loaded',
				settings: initial,
				needsMigration: false,
			}),
			save: async (candidate) => {
				const settings = candidate as DevRadarSettingsV4;
				persisted.push(settings);
				saveCount += 1;
				if (saveCount === 1) {
					olderSaveStarted();
					await olderSave;
				} else {
					busySaveStarted();
					await busySave;
				}
				return { kind: 'saved', settings };
			},
		};
		const mutationGuard = createApplicationMutationGuard();
		const settings = new SettingsApplication(
			persistence,
			() => true,
			mutationGuard,
		);
		await settings.load();
		const executor = new SyncPersonExecutor({
			settings,
			github: {
				retrieveEvents: async () => ({
					kind: 'provider-failure',
					requestAttempted: true,
					failure: { category: 'api-version' },
					policy: {},
				}),
			},
			notes: {} as never,
			now: () => NOW,
			isSupportedPlatform: () => true,
		});
		const syncAll = new SyncAllApplication({
			settings,
			executor,
			mutationGuard,
			now: () => NOW,
			isSupportedPlatform: () => true,
		});
		const coordinator = new AutomaticSyncCoordinator({
			settings,
			syncAll,
			mutationGuard,
			lifecycle: { isCurrent: () => true },
			now: () => NOW,
			isSupportedPlatform: () => true,
		});

		const startup = coordinator.trigger('startup');
		await olderStarted;
		const periodic = await coordinator.trigger('periodic');
		expect(periodic).toMatchObject({
			kind: 'busy',
			status: { triggerSequence: 2 },
		});

		releaseOlderSave();
		await busyStarted;
		expect(settings.getSettingsState()).toMatchObject({
			kind: 'ready',
			settings: {
				automaticSync: {
					lastAutomaticSync: { triggerSequence: 2, result: 'busy' },
				},
			},
		});

		releaseBusySave();
		await startup;
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(
			persisted.map(
				(item) => item.automaticSync.lastAutomaticSync?.triggerSequence,
			),
		).toEqual([undefined, 2]);
	});

	it('returns empty as a persisted non-attempt and resolves aggregate person failure', async () => {
		const view = applicationFor(
			{ kind: 'empty' },
			readySettings({
				syncOnStartup: true,
				reportedUnresolvedConditions: ['person-failure'],
			}),
		);
		await view.settings.load();

		const result = await view.coordinator.trigger('startup');

		expect(result).toMatchObject({ kind: 'skipped', reason: 'empty' });
		expect(
			view.saved.at(-1)?.automaticSync.lastAutomaticSync,
		).toMatchObject({
			result: 'empty',
		});
		expect(
			view.saved.at(-1)?.automaticSync.reportedUnresolvedConditions,
		).toEqual([]);
	});

	it('does not resolve rate-limit condition from invalid provider policy evidence', async () => {
		const view = applicationFor(
			{
				kind: 'completed',
				outcomes: [
					{
						username: 'octocat',
						result: { kind: 'failed', reason: 'configuration' },
						providerObservation: {
							requestAttempted: true,
							policyValid: false,
							observedAt: CANONICAL_NOW,
							policy: {},
						},
					},
				],
			},
			readySettings({
				periodicSyncEnabled: true,
				reportedUnresolvedConditions: ['provider-rate-limit'],
			}),
		);
		await view.settings.load();

		await view.coordinator.trigger('periodic');

		expect(
			view.saved.at(-1)?.automaticSync.reportedUnresolvedConditions,
		).toEqual(['provider-rate-limit']);
	});

	it('keeps a newly established quota condition when note work outlasts its boundary', async () => {
		const later = '2026-12-29T12:31:00.000Z';
		const view = applicationFor(
			{
				kind: 'completed',
				outcomes: [
					{
						username: 'octocat',
						result: { kind: 'updated' },
						providerObservation: {
							requestAttempted: true,
							policyValid: true,
							observedAt: CANONICAL_NOW,
							policy: { rateLimitNotBefore: RATE_LIMIT },
						},
					},
				],
			},
			readySettings({
				periodicSyncEnabled: true,
				reportedUnresolvedConditions: ['provider-rate-limit'],
			}),
		);
		await view.settings.load();
		let clockCalls = 0;
		const coordinator = new AutomaticSyncCoordinator({
			settings: view.settings,
			syncAll: view.syncAll,
			mutationGuard: view.mutationGuard,
			lifecycle: { isCurrent: () => true },
			now: () => {
				clockCalls += 1;
				return clockCalls === 1 ? NOW : later;
			},
			isSupportedPlatform: () => true,
		});

		await coordinator.trigger('periodic');

		expect(
			view.saved.at(-1)?.automaticSync.lastAutomaticSync,
		).toMatchObject({
			conditions: ['provider-rate-limit'],
		});
		expect(
			view.saved.at(-1)?.automaticSync.reportedUnresolvedConditions,
		).toEqual(['provider-rate-limit']);
	});

	it('does not run when disabled, unsupported, or settings are in recovery', async () => {
		const disabled = applicationFor({ kind: 'empty' });
		await disabled.settings.load();
		expect(await disabled.coordinator.trigger('startup')).toEqual({
			kind: 'not-attempted',
			reason: 'disabled',
		});
		expect(disabled.syncAll.syncAllWithinMutation).not.toHaveBeenCalled();

		const unsupported = applicationFor(
			{ kind: 'empty' },
			readySettings({ syncOnStartup: true }),
		);
		await unsupported.settings.load();
		const unsupportedCoordinator = new AutomaticSyncCoordinator({
			settings: unsupported.settings,
			syncAll: unsupported.syncAll,
			mutationGuard: unsupported.mutationGuard,
			lifecycle: { isCurrent: () => true },
			now: () => NOW,
			isSupportedPlatform: () => false,
		});
		expect(await unsupportedCoordinator.trigger('startup')).toEqual({
			kind: 'not-attempted',
			reason: 'unsupported-platform',
		});
		expect(
			unsupported.syncAll.syncAllWithinMutation,
		).not.toHaveBeenCalled();

		const recovery = applicationFor(
			{ kind: 'empty' },
			readySettings({ syncOnStartup: true }),
		);
		const recoveryPersistence: SettingsPersistence = {
			load: async () => ({
				kind: 'recovery',
				diagnostic: { kind: 'read-failure' },
			}),
			save: async () => ({ kind: 'write-failure' }),
		};
		const settings = new SettingsApplication(
			recoveryPersistence,
			() => true,
			recovery.mutationGuard,
		);
		await settings.load();
		const coordinator = new AutomaticSyncCoordinator({
			settings,
			syncAll: recovery.syncAll,
			mutationGuard: recovery.mutationGuard,
			lifecycle: { isCurrent: () => true },
			now: () => NOW,
			isSupportedPlatform: () => true,
		});
		expect(await coordinator.trigger('startup')).toEqual({
			kind: 'not-attempted',
			reason: 'settings-recovery',
		});
		expect(recovery.syncAll.syncAllWithinMutation).not.toHaveBeenCalled();
	});

	it('rechecks platform support at the final guarded admission boundary', async () => {
		const view = applicationFor(
			{ kind: 'empty' },
			readySettings({ syncOnStartup: true }),
		);
		await view.settings.load();
		let checks = 0;
		const coordinator = new AutomaticSyncCoordinator({
			settings: view.settings,
			syncAll: view.syncAll,
			mutationGuard: view.mutationGuard,
			lifecycle: { isCurrent: () => true },
			now: () => NOW,
			isSupportedPlatform: () => {
				checks += 1;
				return checks === 1;
			},
		});

		expect(await coordinator.trigger('startup')).toEqual({
			kind: 'not-attempted',
			reason: 'unsupported-platform',
		});
		expect(view.syncAll.syncAllWithinMutation).not.toHaveBeenCalled();
		expect(view.saved).toHaveLength(0);
	});

	it('records a busy status after the active mutation releases the guard', async () => {
		const view = applicationFor(
			{ kind: 'empty' },
			readySettings({ syncOnStartup: true }),
		);
		await view.settings.load();
		let release!: () => void;
		const blocked = new Promise<void>((resolve) => {
			release = resolve;
		});
		const active = view.mutationGuard.run(async () => blocked);

		const result = await view.coordinator.trigger('startup');
		expect(result.kind).toBe('busy');
		expect(view.syncAll.syncAllWithinMutation).not.toHaveBeenCalled();
		release();
		await active;
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(
			view.saved.at(-1)?.automaticSync.lastAutomaticSync,
		).toMatchObject({
			result: 'busy',
			updatedCount: 0,
			failedCount: 0,
		});
	});

	it('shares one mutation boundary across startup, periodic, manual sync, and settings', async () => {
		const mutationGuard = createApplicationMutationGuard();
		const persistence: SettingsPersistence = {
			load: async () => ({
				kind: 'loaded',
				settings: readySettings({
					syncOnStartup: true,
					periodicSyncEnabled: true,
				}),
				needsMigration: false,
			}),
			save: async (value) => ({
				kind: 'saved',
				settings: value as DevRadarSettingsV4,
			}),
		};
		const settings = new SettingsApplication(
			persistence,
			() => true,
			mutationGuard,
		);
		await settings.load();
		let finishSync!: (result: SyncAllResult) => void;
		const pendingSync = new Promise<SyncAllResult>((resolve) => {
			finishSync = resolve;
		});
		const syncAll = {
			syncAllWithinMutation: vi.fn(() => pendingSync),
		};
		const coordinator = new AutomaticSyncCoordinator({
			settings,
			syncAll,
			mutationGuard,
			lifecycle: { isCurrent: () => true },
			now: () => NOW,
			isSupportedPlatform: () => true,
		});
		const manual = new SyncOneApplication({
			settings,
			github: { retrieveEvents: vi.fn() },
			notes: {} as never,
			mutationGuard,
			now: () => NOW,
			isSupportedPlatform: () => true,
		});
		let preferenceSaved = false;

		const startup = coordinator.trigger('startup');
		await vi.waitFor(() =>
			expect(syncAll.syncAllWithinMutation).toHaveBeenCalledOnce(),
		);
		const manualResult = await manual.syncOne({ githubAccountId: '42' });
		const periodic = await coordinator.trigger('periodic');
		const preference = settings
			.saveAutomaticPreferences({ noticePreference: 'all-results' })
			.then(() => {
				preferenceSaved = true;
			});
		await Promise.resolve();
		expect(manualResult).toEqual({ kind: 'busy' });
		expect(periodic.kind).toBe('busy');
		expect(preferenceSaved).toBe(false);

		finishSync({ kind: 'empty' });
		const startupResult = await startup;
		await preference;
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(startupResult).toMatchObject({
			kind: 'skipped',
			reason: 'empty',
		});
		expect(settings.getSettingsState()).toMatchObject({
			kind: 'ready',
			settings: {
				automaticSync: {
					noticePreference: 'all-results',
					lastAutomaticSync: { result: 'busy', triggerSequence: 2 },
				},
			},
		});
	});
});
