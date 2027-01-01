import { describe, expect, it, vi } from 'vitest';
import {
	getObsidianHostCoordination,
	hasPendingGlobalProviderPolicy,
	hasPendingProviderPolicy,
	clearPersistedProviderPolicy,
	mergePendingProviderPolicy,
	retainPendingProviderPolicy,
} from '../src/adapters/obsidian-host-coordination';
import { createApplicationMutationGuard } from '../src/application/mutation-guard';
import { PeriodicSyncLifecycle } from '../src/application/periodic-sync-lifecycle';
import {
	createEmptySettingsV4,
	createEmptyPersonSyncState,
} from '../src/domain/settings';

describe('Obsidian host coordination', () => {
	it('survives module reevaluation on the same host object', async () => {
		const host = {};
		const firstModule =
			await import('../src/adapters/obsidian-host-coordination');
		const first = firstModule.getObsidianHostCoordination(host);
		const oldLifecycle = firstModule.beginHostLifecycle(first);
		first.pendingProviderPolicy = {
			rateLimitNotBefore: '2026-12-29T07:00:00.000Z',
		};

		vi.resetModules();
		const secondModule =
			await import('../src/adapters/obsidian-host-coordination');
		const second = secondModule.getObsidianHostCoordination(host);
		const newLifecycle = secondModule.beginHostLifecycle(second);

		expect(second).toBe(first);
		expect(second.mutationGuard).toBe(first.mutationGuard);
		expect(second.pendingProviderPolicy).toEqual({
			rateLimitNotBefore: '2026-12-29T07:00:00.000Z',
		});
		expect(oldLifecycle.isCurrent()).toBe(false);
		expect(newLifecycle.isCurrent()).toBe(true);
	});

	it('supports a busy periodic tick after reusing a legacy host guard', async () => {
		const currentGuard = createApplicationMutationGuard();
		const legacyGuard = {
			run: <T>(operation: () => Promise<T>) =>
				currentGuard.run(operation),
			tryRun: <T>(operation: () => Promise<T>) =>
				currentGuard.tryRun(operation),
		};
		const host = {};
		Object.defineProperty(
			host,
			Symbol.for('ferdihs.devradar.host-coordination.v1'),
			{
				value: {
					mutationGuard: legacyGuard,
					nextLifecycleId: 0,
				},
			},
		);
		const coordination = getObsidianHostCoordination(host);
		let now = 0;
		let timerCallback: (() => void) | undefined;
		let timerDueAt = 0;
		let activeTimers = 0;
		const lifecycle = new PeriodicSyncLifecycle({
			now: () => now,
			setTimer: (callback, delay) => {
				timerCallback = callback;
				timerDueAt = now + delay;
				activeTimers += 1;
				return callback;
			},
			clearTimer: () => {
				activeTimers -= 1;
			},
			trigger: async () => ({ kind: 'busy' }),
			onGuardIdle: (callback) =>
				coordination.mutationGuard.onIdle(callback),
		});
		lifecycle.configure(true, 30);
		lifecycle.setReady(true);

		let release!: () => void;
		const blocked = new Promise<void>((resolve) => {
			release = resolve;
		});
		const owner = coordination.mutationGuard.run(async () => blocked);
		now = timerDueAt;
		activeTimers -= 1;
		timerCallback?.();
		await Promise.resolve();
		await Promise.resolve();
		let releaseLaterOwner!: () => void;
		let signalLaterOwnerStarted!: () => void;
		const laterOwnerGate = new Promise<void>((resolve) => {
			releaseLaterOwner = resolve;
		});
		const laterOwnerStarted = new Promise<void>((resolve) => {
			signalLaterOwnerStarted = resolve;
		});
		const laterOwner = coordination.mutationGuard.run(async () => {
			signalLaterOwnerStarted();
			await laterOwnerGate;
		});

		release();
		await Promise.all([owner, laterOwnerStarted]);
		expect(activeTimers).toBe(0);

		releaseLaterOwner();
		await laterOwner;
		await vi.waitFor(() => expect(activeTimers).toBe(1));
		expect(timerDueAt).toBe(now + 30 * 60_000);
		lifecycle.invalidate();
	});

	it('cancels an idle callback queued on a legacy host guard', async () => {
		const currentGuard = createApplicationMutationGuard();
		const host = {};
		Object.defineProperty(
			host,
			Symbol.for('ferdihs.devradar.host-coordination.v1'),
			{
				value: {
					mutationGuard: {
						run: <T>(operation: () => Promise<T>) =>
							currentGuard.run(operation),
						tryRun: <T>(operation: () => Promise<T>) =>
							currentGuard.tryRun(operation),
					},
					nextLifecycleId: 0,
				},
			},
		);
		const coordination = getObsidianHostCoordination(host);
		let release!: () => void;
		const blocked = new Promise<void>((resolve) => {
			release = resolve;
		});
		const owner = coordination.mutationGuard.run(async () => blocked);
		const callback = vi.fn();
		const unsubscribe = coordination.mutationGuard.onIdle(callback);
		unsubscribe();
		release();
		await owner;
		await vi.waitFor(async () => {
			const result = await currentGuard.tryRun(async () => undefined);
			expect(result.kind).toBe('acquired');
		});
		expect(callback).not.toHaveBeenCalled();
	});

	it('keeps independent hosts isolated', async () => {
		const module =
			await import('../src/adapters/obsidian-host-coordination');
		const first = module.getObsidianHostCoordination({});
		const second = module.getObsidianHostCoordination({});

		expect(second).not.toBe(first);
		expect(second.mutationGuard).not.toBe(first.mutationGuard);
	});

	it('retains only monotonic future provider boundaries until they expire', () => {
		const host = getObsidianHostCoordination({});
		const now = Date.parse('2026-12-29T06:00:00.000Z');
		retainPendingProviderPolicy(
			host,
			'42',
			{
				rateLimitNotBefore: '2026-12-29T06:30:00.000Z',
				pollNotBefore: '2026-12-29T06:10:00.000Z',
			},
			now,
		);
		retainPendingProviderPolicy(
			host,
			'42',
			{
				rateLimitNotBefore: '2026-12-29T06:20:00.000Z',
				pollNotBefore: '2026-12-29T06:15:00.000Z',
			},
			now,
		);

		expect(host.pendingProviderPolicy).toEqual({
			rateLimitNotBefore: '2026-12-29T06:30:00.000Z',
			person: {
				githubAccountId: '42',
				pollNotBefore: '2026-12-29T06:15:00.000Z',
			},
		});
		expect(hasPendingProviderPolicy(host, now)).toBe(true);
		expect(hasPendingProviderPolicy(host, now + 31 * 60 * 1000)).toBe(
			false,
		);
		expect(host.pendingProviderPolicy).toBeUndefined();
	});

	it('keeps all provider work blocked while a person poll boundary is pending', () => {
		const host = getObsidianHostCoordination({});
		const now = Date.parse('2026-12-29T06:00:00.000Z');
		retainPendingProviderPolicy(
			host,
			'42',
			{ pollNotBefore: '2026-12-29T06:10:00.000Z' },
			now,
		);

		expect(hasPendingProviderPolicy(host, now)).toBe(true);
		expect(host.pendingProviderPolicy).toEqual({
			person: {
				githubAccountId: '42',
				pollNotBefore: '2026-12-29T06:10:00.000Z',
			},
		});
	});

	it('distinguishes pending global policy from a per-person poll boundary', () => {
		const host = getObsidianHostCoordination({});
		const now = Date.parse('2026-12-29T06:00:00.000Z');
		retainPendingProviderPolicy(
			host,
			'42',
			{ pollNotBefore: '2026-12-29T06:10:00.000Z' },
			now,
		);
		expect(hasPendingGlobalProviderPolicy(host, now)).toBe(false);

		retainPendingProviderPolicy(
			host,
			'42',
			{ rateLimitNotBefore: '2026-12-29T06:15:00.000Z' },
			now,
		);
		expect(hasPendingGlobalProviderPolicy(host, now)).toBe(true);
	});

	it('merges and clears a retained provider policy only after a successful candidate is saved', () => {
		const host = getObsidianHostCoordination({});
		const now = Date.parse('2026-12-29T06:00:00.000Z');
		const initial = {
			...createEmptySettingsV4(),
			followedPeople: [
				{
					username: 'octocat',
					githubAccountId: '42',
					notePath: 'People/octocat.md',
					trackingStart: { mode: 'available-recent' as const },
					syncState: createEmptyPersonSyncState(),
				},
			],
		};
		retainPendingProviderPolicy(
			host,
			'42',
			{
				rateLimitNotBefore: '2026-12-29T06:30:00.000Z',
				pollNotBefore: '2026-12-29T06:10:00.000Z',
			},
			now,
		);

		const candidate = mergePendingProviderPolicy(host, initial, now);
		expect(candidate?.githubRequestPolicy).toEqual({
			rateLimitNotBefore: '2026-12-29T06:30:00.000Z',
		});
		expect(
			candidate?.followedPeople[0]?.syncState.github.pollNotBefore,
		).toBe('2026-12-29T06:10:00.000Z');
		expect(hasPendingProviderPolicy(host, now)).toBe(true);

		clearPersistedProviderPolicy(host, candidate!, now);
		expect(host.pendingProviderPolicy).toBeUndefined();
	});

	it('drops an orphaned polling boundary after its account is no longer followed', () => {
		const host = getObsidianHostCoordination({});
		const now = Date.parse('2026-12-29T06:00:00.000Z');
		retainPendingProviderPolicy(
			host,
			'42',
			{ pollNotBefore: '2026-12-29T06:10:00.000Z' },
			now,
		);
		const settings = createEmptySettingsV4();

		expect(mergePendingProviderPolicy(host, settings, now)).toBeUndefined();
		clearPersistedProviderPolicy(host, settings, now);
		expect(hasPendingProviderPolicy(host, now)).toBe(false);
	});

	it('retains the current account boundary after dropping an orphaned one', () => {
		const host = getObsidianHostCoordination({});
		const now = Date.parse('2026-12-29T06:00:00.000Z');
		retainPendingProviderPolicy(
			host,
			'42',
			{ pollNotBefore: '2026-12-29T06:10:00.000Z' },
			now,
		);
		clearPersistedProviderPolicy(host, createEmptySettingsV4(), now);

		retainPendingProviderPolicy(
			host,
			'99',
			{ pollNotBefore: '2026-12-29T06:20:00.000Z' },
			now,
		);

		expect(host.pendingProviderPolicy).toEqual({
			person: {
				githubAccountId: '99',
				pollNotBefore: '2026-12-29T06:20:00.000Z',
			},
		});
	});

	it('gates only the person with a pending polling boundary', () => {
		const host = getObsidianHostCoordination({});
		const now = Date.parse('2026-12-29T06:00:00.000Z');
		retainPendingProviderPolicy(
			host,
			'42',
			{ pollNotBefore: '2026-12-29T06:10:00.000Z' },
			now,
		);

		expect(hasPendingProviderPolicy(host, now, '42')).toBe(true);
		expect(hasPendingProviderPolicy(host, now, '99')).toBe(false);
	});
});
