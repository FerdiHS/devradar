import { describe, expect, it, vi } from 'vitest';
import { createApplicationMutationGuard } from '../src/application/mutation-guard';

describe('application mutation guard', () => {
	it('does not run overlapping operations concurrently', async () => {
		const guard = createApplicationMutationGuard();
		const events: string[] = [];
		let release!: () => void;
		const firstBlocked = new Promise<void>((resolve) => {
			release = resolve;
		});

		const first = guard.run(async () => {
			events.push('first-start');
			await firstBlocked;
			events.push('first-end');
			return 'first';
		});
		const second = guard.run(async () => {
			events.push('second-start');
			return 'second';
		});

		await Promise.resolve();
		expect(events).toEqual(['first-start']);
		release();

		expect(await Promise.all([first, second])).toEqual(['first', 'second']);
		expect(events).toEqual(['first-start', 'first-end', 'second-start']);
	});

	it('releases the guard after rejection', async () => {
		const guard = createApplicationMutationGuard();
		const first = guard.run(async () => {
			throw new Error('expected');
		});
		const second = guard.run(async () => 'next');

		await expect(first).rejects.toThrow('expected');
		expect(await second).toBe('next');
	});

	it('returns busy without queueing a non-blocking operation', async () => {
		const guard = createApplicationMutationGuard();
		const events: string[] = [];
		let release!: () => void;
		const firstBlocked = new Promise<void>((resolve) => {
			release = resolve;
		});
		const first = guard.run(async () => {
			events.push('first-start');
			await firstBlocked;
			events.push('first-end');
		});

		await Promise.resolve();
		expect(await guard.tryRun(async () => events.push('try-run'))).toEqual({
			kind: 'busy',
		});
		expect(events).toEqual(['first-start']);

		release();
		await first;
		expect(await guard.tryRun(async () => 'after-release')).toEqual({
			kind: 'acquired',
			value: 'after-release',
		});
	});

	it('releases non-blocking ownership after rejection', async () => {
		const guard = createApplicationMutationGuard();
		await expect(
			guard.tryRun(async () => {
				throw new Error('expected');
			}),
		).rejects.toThrow('expected');
		expect(await guard.tryRun(async () => 'next')).toEqual({
			kind: 'acquired',
			value: 'next',
		});
	});

	it('notifies idle listeners only after the final queued owner exits', async () => {
		const guard = createApplicationMutationGuard();
		const events: string[] = [];
		let release!: () => void;
		const blocked = new Promise<void>((resolve) => {
			release = resolve;
		});
		const first = guard.run(async () => blocked);
		const second = guard.run(async () => events.push('second'));
		await Promise.resolve();

		guard.onIdle(() => events.push('idle'));
		expect(events).toEqual([]);
		release();
		await Promise.all([first, second]);

		expect(events).toEqual(['second', 'idle']);
	});

	it('checks idle immediately and supports disposing a pending listener', async () => {
		const guard = createApplicationMutationGuard();
		const immediate = vi.fn();
		guard.onIdle(immediate);
		expect(immediate).toHaveBeenCalledOnce();

		let release!: () => void;
		const blocked = new Promise<void>((resolve) => {
			release = resolve;
		});
		const operation = guard.run(async () => blocked);
		await Promise.resolve();
		const cancelled = vi.fn();
		const unsubscribe = guard.onIdle(cancelled);
		unsubscribe();
		release();
		await operation;
		expect(cancelled).not.toHaveBeenCalled();
	});

	it('ignores idle observer errors while releasing ownership', async () => {
		const guard = createApplicationMutationGuard();
		const blocked = guard.run(async () => undefined);
		await Promise.resolve();
		guard.onIdle(() => {
			throw new Error('observer failed');
		});
		await expect(blocked).resolves.toBeUndefined();
		expect(await guard.tryRun(async () => 'next')).toMatchObject({
			kind: 'acquired',
		});
	});

	it('keeps later idle listeners pending if an earlier listener acquires the guard', async () => {
		const guard = createApplicationMutationGuard();
		const events: string[] = [];
		let release!: () => void;
		let firstStarted!: () => void;
		let finishFirst!: () => void;
		let followup: Promise<void> | undefined;
		const firstOperation = new Promise<void>((resolve) => {
			release = resolve;
		});
		const followupOperation = new Promise<void>((resolve) => {
			finishFirst = resolve;
		});
		const first = guard.run(async () => {
			firstStarted();
			await firstOperation;
		});
		await new Promise<void>((resolve) => {
			firstStarted = resolve;
		});
		guard.onIdle(() => {
			events.push('first-idle');
			followup = guard.run(async () => followupOperation);
		});
		guard.onIdle(() => events.push('second-idle'));

		release();
		await Promise.resolve();
		await Promise.resolve();
		expect(events).toEqual(['first-idle']);
		finishFirst();
		await Promise.all([first, followup]);
		expect(events).toEqual(['first-idle', 'second-idle']);
	});
});
