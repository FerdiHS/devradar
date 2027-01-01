type PeriodicSyncTriggerResult = Readonly<{ kind: string }>;

export type PeriodicSyncLifecycleDependencies = Readonly<{
	now: () => number;
	setTimer: (callback: () => void, delayMilliseconds: number) => unknown;
	clearTimer: (handle: unknown) => void;
	trigger: () => Promise<PeriodicSyncTriggerResult>;
	onGuardIdle: (callback: () => void) => () => void;
}>;

const MILLISECONDS_PER_MINUTE = 60_000;

/** Owns the one periodic timer for the current ready, visible plugin lifecycle. */
export class PeriodicSyncLifecycle {
	private enabled = false;
	private intervalMinutes = 60;
	private ready = false;
	private visible = true;
	private invalidated = false;
	private generation = 0;
	private timer?: unknown;
	private unsubscribeFromIdle?: () => void;

	constructor(
		private readonly dependencies: PeriodicSyncLifecycleDependencies,
	) {}

	configure(enabled: boolean, intervalMinutes: 30 | 60 | 120 | 240): void {
		if (
			this.enabled === enabled &&
			this.intervalMinutes === intervalMinutes
		)
			return;
		this.enabled = enabled;
		this.intervalMinutes = intervalMinutes;
		this.restartIfActive();
	}

	setReady(ready: boolean): void {
		if (this.ready === ready) return;
		this.ready = ready;
		this.restartIfActive();
	}

	setVisible(visible: boolean): void {
		if (this.visible === visible) return;
		this.visible = visible;
		this.restartIfActive();
	}

	invalidate(): void {
		if (this.invalidated) return;
		this.invalidated = true;
		this.cancelPendingWork();
	}

	private restartIfActive(): void {
		this.cancelPendingWork();
		if (!this.isActive()) return;
		this.armAt(this.dependencies.now() + this.intervalMilliseconds());
	}

	private armAt(dueAt: number): void {
		this.cancelTimer();
		const generation = ++this.generation;
		this.timer = this.dependencies.setTimer(
			() => void this.onTimer(generation, dueAt),
			Math.max(0, dueAt - this.dependencies.now()),
		);
	}

	private async onTimer(generation: number, dueAt: number): Promise<void> {
		if (generation !== this.generation || !this.isActive()) return;
		this.timer = undefined;
		const callbackStartedAt = this.dependencies.now();
		if (callbackStartedAt < dueAt) {
			this.armAt(dueAt);
			return;
		}

		let result: PeriodicSyncTriggerResult;
		try {
			result = await this.dependencies.trigger();
		} catch {
			result = { kind: 'failed' };
		}
		if (generation !== this.generation || !this.isActive()) return;
		if (result.kind === 'not-attempted') return;
		if (result.kind === 'busy') {
			this.armAfterGuardIdle(generation);
			return;
		}

		const interval = this.intervalMilliseconds();
		const nextDueAt = firstFutureDeadline(
			dueAt + interval,
			callbackStartedAt,
			interval,
		);
		const completedAt = this.dependencies.now();
		this.armAt(
			completedAt >= nextDueAt ? completedAt + interval : nextDueAt,
		);
	}

	private armAfterGuardIdle(generation: number): void {
		let completedSynchronously = false;
		const unsubscribe = this.dependencies.onGuardIdle(() => {
			completedSynchronously = true;
			this.unsubscribeFromIdle = undefined;
			if (generation !== this.generation || !this.isActive()) return;
			this.armAt(this.dependencies.now() + this.intervalMilliseconds());
		});
		if (!completedSynchronously) this.unsubscribeFromIdle = unsubscribe;
	}

	private isActive(): boolean {
		return !this.invalidated && this.enabled && this.ready && this.visible;
	}

	private intervalMilliseconds(): number {
		return this.intervalMinutes * MILLISECONDS_PER_MINUTE;
	}

	private cancelPendingWork(): void {
		this.generation += 1;
		this.cancelTimer();
		this.unsubscribeFromIdle?.();
		this.unsubscribeFromIdle = undefined;
	}

	private cancelTimer(): void {
		if (this.timer === undefined) return;
		this.dependencies.clearTimer(this.timer);
		this.timer = undefined;
	}
}

function firstFutureDeadline(
	candidate: number,
	now: number,
	interval: number,
): number {
	if (candidate > now) return candidate;
	return (
		candidate + (Math.floor((now - candidate) / interval) + 1) * interval
	);
}
