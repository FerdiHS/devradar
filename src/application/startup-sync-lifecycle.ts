export type StartupSyncLifecycleDependencies = Readonly<{
	isCurrent: () => boolean;
	trigger: () => Promise<unknown>;
}>;

/** Coordinates the one startup opportunity with the host's workspace readiness. */
export class StartupSyncLifecycle {
	private readinessChecked = false;
	private invalidated = false;
	private enabledWhilePending: boolean;

	constructor(
		private readonly dependencies: StartupSyncLifecycleDependencies,
		enabled: boolean,
	) {
		this.enabledWhilePending = enabled;
	}

	setEnabled(enabled: boolean): void {
		if (this.readinessChecked || this.invalidated) return;
		this.enabledWhilePending = enabled;
	}

	onWorkspaceReady(): void {
		if (this.readinessChecked) return;
		this.readinessChecked = true;
		if (
			this.invalidated ||
			!this.enabledWhilePending ||
			!this.dependencies.isCurrent()
		)
			return;

		void this.dependencies.trigger().catch(() => undefined);
	}

	invalidate(): void {
		this.invalidated = true;
		this.enabledWhilePending = false;
	}
}
