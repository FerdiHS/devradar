export type StartupSyncLifecycleDependencies = Readonly<{
	isCurrent: () => boolean;
	isReady: () => boolean;
	trigger: () => Promise<unknown>;
}>;

/** Coordinates the one startup opportunity with the host's workspace readiness. */
export class StartupSyncLifecycle {
	private readinessChecked = false;
	private invalidated = false;
	private workspaceReady = false;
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
		this.tryStart();
	}

	onWorkspaceReady(): void {
		this.workspaceReady = true;
		this.tryStart();
	}

	private tryStart(): void {
		if (
			this.readinessChecked ||
			this.invalidated ||
			!this.workspaceReady ||
			!this.dependencies.isReady()
		)
			return;

		this.readinessChecked = true;
		if (!this.enabledWhilePending || !this.dependencies.isCurrent()) return;
		void this.dependencies.trigger().catch(() => undefined);
	}

	invalidate(): void {
		this.invalidated = true;
		this.enabledWhilePending = false;
	}
}
