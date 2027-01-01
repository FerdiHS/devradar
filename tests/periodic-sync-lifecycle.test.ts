import { describe, expect, it, vi } from 'vitest';
import { PeriodicSyncLifecycle } from '../src/application/periodic-sync-lifecycle';

const PERIOD = 30 * 60_000;

type Timer = {
	callback: () => void;
	dueAt: number;
};

function makeScheduler(trigger = vi.fn(async () => ({ kind: 'skipped' }))) {
	let now = 0;
	let nextTimerId = 0;
	const timers = new Map<number, Timer>();
	const idleCallbacks = new Set<() => void>();
	let guardIdle = true;
	const lifecycle = new PeriodicSyncLifecycle({
		now: () => now,
		setTimer: (callback, delayMs) => {
			const id = ++nextTimerId;
			timers.set(id, { callback, dueAt: now + delayMs });
			return id;
		},
		clearTimer: (handle) => {
			timers.delete(handle as number);
		},
		trigger,
		onGuardIdle: (callback) => {
			if (guardIdle) {
				callback();
				return () => undefined;
			}
			idleCallbacks.add(callback);
			return () => idleCallbacks.delete(callback);
		},
	});
	const pending = () => [...timers.values()];
	const setNow = (value: number) => {
		now = value;
	};
	const fireNext = async (at = pending()[0]?.dueAt ?? now) => {
		const entry = [...timers.entries()].find(
			([, timer]) => timer.dueAt <= at,
		);
		if (!entry) throw new Error('No timer is due');
		const [id, timer] = entry;
		timers.delete(id);
		now = at;
		timer.callback();
		await Promise.resolve();
		await Promise.resolve();
	};
	const fireFirst = async (at: number) => {
		const entry = [...timers.entries()][0];
		if (!entry) throw new Error('No timer is scheduled');
		const [id, timer] = entry;
		timers.delete(id);
		now = at;
		timer.callback();
		await Promise.resolve();
		await Promise.resolve();
	};
	const setGuardIdle = (idle: boolean) => {
		guardIdle = idle;
		if (idle) {
			for (const callback of [...idleCallbacks]) {
				idleCallbacks.delete(callback);
				callback();
			}
		}
	};
	return {
		lifecycle,
		pending,
		setNow,
		fireNext,
		fireFirst,
		setGuardIdle,
		trigger,
	};
}

describe('periodic sync lifecycle', () => {
	it('waits a full configured interval after enable and uses each supported interval', () => {
		for (const minutes of [30, 60, 120, 240] as const) {
			const scheduler = makeScheduler();
			scheduler.lifecycle.configure(true, minutes);
			scheduler.lifecycle.setReady(true);

			expect(scheduler.pending()[0]?.dueAt).toBe(minutes * 60_000);
			scheduler.lifecycle.invalidate();
		}
	});

	it('restarts a full interval on committed replacement, disable/re-enable, and visibility recovery', () => {
		const scheduler = makeScheduler();
		scheduler.lifecycle.configure(true, 30);
		scheduler.lifecycle.setReady(true);
		scheduler.setNow(5 * 60_000);
		scheduler.lifecycle.configure(true, 60);
		expect(scheduler.pending()[0]?.dueAt).toBe(65 * 60_000);

		scheduler.lifecycle.configure(false, 60);
		expect(scheduler.pending()).toHaveLength(0);
		scheduler.lifecycle.configure(true, 60);
		expect(scheduler.pending()[0]?.dueAt).toBe(65 * 60_000);

		scheduler.lifecycle.setVisible(false);
		expect(scheduler.pending()).toHaveLength(0);
		scheduler.setNow(10 * 60_000);
		scheduler.lifecycle.setVisible(true);
		expect(scheduler.pending()[0]?.dueAt).toBe(70 * 60_000);
	});

	it('rearms the remaining monotonic delay when a callback fires before its deadline', async () => {
		const scheduler = makeScheduler();
		scheduler.lifecycle.configure(true, 30);
		scheduler.lifecycle.setReady(true);
		scheduler.setNow(15 * 60_000);
		await scheduler.fireFirst(15 * 60_000);

		expect(scheduler.trigger).not.toHaveBeenCalled();
		expect(scheduler.pending()[0]?.dueAt).toBe(PERIOD);
	});

	it('runs once for an overdue callback and waits a full interval afterward', async () => {
		const trigger = vi.fn(async () => ({ kind: 'attempted' }));
		const scheduler = makeScheduler(trigger);
		scheduler.lifecycle.configure(true, 30);
		scheduler.lifecycle.setReady(true);
		await scheduler.fireNext(3 * PERIOD);

		expect(trigger).toHaveBeenCalledTimes(1);
		expect(scheduler.pending()[0]?.dueAt).toBe(4 * PERIOD);
	});

	it('waits a full interval after a callback delayed to just before the next slot', async () => {
		const trigger = vi.fn(async () => ({ kind: 'attempted' }));
		const scheduler = makeScheduler(trigger);
		scheduler.lifecycle.configure(true, 30);
		scheduler.lifecycle.setReady(true);
		const resumedAt = 2 * PERIOD - 1;

		await scheduler.fireNext(resumedAt);

		expect(trigger).toHaveBeenCalledOnce();
		expect(scheduler.pending()[0]?.dueAt).toBe(resumedAt + PERIOD);
	});

	it('waits until the guard is idle after a busy trigger before starting a full interval', async () => {
		const trigger = vi.fn(async () => ({ kind: 'busy' }));
		const scheduler = makeScheduler(trigger);
		scheduler.lifecycle.configure(true, 30);
		scheduler.lifecycle.setReady(true);
		scheduler.setGuardIdle(false);
		await scheduler.fireNext();
		expect(trigger).toHaveBeenCalledTimes(1);
		expect(scheduler.pending()).toHaveLength(0);

		scheduler.setNow(PERIOD + 90_000);
		scheduler.setGuardIdle(true);
		expect(scheduler.pending()[0]?.dueAt).toBe(2 * PERIOD + 90_000);
	});

	it('records a busy due tick and waits a full interval after the active run', async () => {
		let resolveTrigger!: (value: { kind: string }) => void;
		const trigger = vi
			.fn(
				() =>
					new Promise<{ kind: string }>((resolve) => {
						resolveTrigger = resolve;
					}),
			)
			.mockImplementationOnce(
				() =>
					new Promise<{ kind: string }>((resolve) => {
						resolveTrigger = resolve;
					}),
			)
			.mockResolvedValueOnce({ kind: 'busy' });
		const scheduler = makeScheduler(trigger);
		scheduler.lifecycle.configure(true, 30);
		scheduler.lifecycle.setReady(true);
		await scheduler.fireNext();
		expect(scheduler.pending()[0]?.dueAt).toBe(2 * PERIOD);

		scheduler.setGuardIdle(false);
		await scheduler.fireNext(2 * PERIOD);
		expect(trigger).toHaveBeenCalledTimes(2);
		expect(scheduler.pending()).toHaveLength(0);

		scheduler.setNow(2 * PERIOD + 5 * 60_000);
		resolveTrigger({ kind: 'attempted' });
		await Promise.resolve();
		await Promise.resolve();
		expect(scheduler.pending()).toHaveLength(0);

		scheduler.setGuardIdle(true);
		expect(scheduler.pending()[0]?.dueAt).toBe(3 * PERIOD + 5 * 60_000);
	});

	it('ignores a stale callback after disable', async () => {
		const scheduler = makeScheduler();
		scheduler.lifecycle.configure(true, 30);
		scheduler.lifecycle.setReady(true);
		const callback = scheduler.pending()[0]?.callback;
		scheduler.lifecycle.configure(false, 30);
		scheduler.setNow(10 * PERIOD);
		callback?.();
		await Promise.resolve();

		expect(scheduler.trigger).not.toHaveBeenCalled();
		expect(scheduler.pending()).toHaveLength(0);
	});

	it('keeps cadence independent of wall-clock changes', () => {
		const scheduler = makeScheduler();
		const wallClock = vi.spyOn(Date, 'now').mockReturnValue(0);
		scheduler.lifecycle.configure(true, 30);
		scheduler.lifecycle.setReady(true);
		wallClock.mockReturnValue(1_000_000_000_000);
		scheduler.setNow(10 * 60_000);

		expect(scheduler.pending()[0]?.dueAt).toBe(PERIOD);
		wallClock.mockRestore();
	});

	it('ignores repeated invocation of a previously fired timer callback', async () => {
		const scheduler = makeScheduler();
		scheduler.lifecycle.configure(true, 30);
		scheduler.lifecycle.setReady(true);
		const callback = scheduler.pending()[0]?.callback;
		await scheduler.fireNext();
		callback?.();
		await Promise.resolve();

		expect(scheduler.trigger).toHaveBeenCalledTimes(1);
		expect(scheduler.pending()[0]?.dueAt).toBe(2 * PERIOD);
	});
});
