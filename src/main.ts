import {
	FuzzySuggestModal,
	normalizePath,
	Notice,
	Platform,
	Plugin,
	type App,
} from 'obsidian';
import {
	SettingsApplication,
	type SettingsRuntimeState,
} from './application/settings';
import type { ApplicationMutationGuard } from './application/mutation-guard';
import {
	beginHostLifecycle,
	clearPersistedProviderPolicy,
	hasPendingGlobalProviderPolicy,
	hasPendingProviderPolicy,
	getObsidianHostCoordination,
	mergePendingProviderPolicy,
	retainPendingProviderPolicy,
	type LifecycleToken,
} from './adapters/obsidian-host-coordination';
import { ProviderPolicyRecoveryApplication } from './application/provider-policy-recovery';
import { StartupSyncLifecycle } from './application/startup-sync-lifecycle';
import { PeriodicSyncLifecycle } from './application/periodic-sync-lifecycle';
import {
	AutomaticSyncCoordinator,
	type AutomaticSyncOrigin,
} from './application/automatic-sync';
import {
	SyncOneApplication,
	type SyncOneApplicationResult,
	type SyncOneFailureReason,
} from './application/sync-one';
import {
	SyncAllApplication,
	type SyncAllFailureReason,
	type SyncAllResult,
} from './application/sync-all';
import { SyncPersonExecutor } from './application/sync-person';
import {
	FollowApplication,
	type FollowDraft,
	type FollowResult,
	type FollowTrackingStartDraft,
} from './application/follow';
import {
	FollowManagementApplication,
	type NotePathChangeResult,
	type TrackingStartChangeResult,
	type UnfollowResult,
} from './application/follow-management';
import { GitHubAdapter } from './adapters/github';
import { createObsidianGitHubTransport } from './adapters/github-transport';
import { createObsidianNotePersistence } from './adapters/obsidian-notes';
import { ObsidianSettingsPersistence } from './adapters/obsidian-settings';
import { DevRadarSettingTab } from './settings';
import type { ActivityFamily } from './domain/activity';
import type { AutomaticSyncCondition } from './domain/settings';
import type { AutomaticNoticeGenerations } from './application/settings';

type SyncOnePickerItem = Readonly<{
	username: string;
	githubAccountId: string;
}>;

class SyncOnePicker extends FuzzySuggestModal<SyncOnePickerItem> {
	private selected = false;

	constructor(
		app: App,
		private readonly items: readonly SyncOnePickerItem[],
		private readonly onPick: (item: SyncOnePickerItem) => void,
		private readonly onCancel: () => void,
	) {
		super(app);
	}

	getItems(): SyncOnePickerItem[] {
		return [...this.items];
	}

	getItemText(item: SyncOnePickerItem): string {
		return `@${item.username}`;
	}

	onChooseItem(item: SyncOnePickerItem): void {
		this.selected = true;
		this.onPick({
			githubAccountId: item.githubAccountId,
			username: item.username,
		});
	}

	onClose(): void {
		queueMicrotask(() => {
			if (!this.selected) this.onCancel();
		});
	}
}

export default class DevRadarPlugin extends Plugin {
	private persistence!: ObsidianSettingsPersistence;
	private settingsApplication!: SettingsApplication;
	private providerPolicyRecoveryApplication!: ProviderPolicyRecoveryApplication;
	private followApplication!: FollowApplication;
	private followManagementApplication!: FollowManagementApplication;
	private syncOneApplication!: SyncOneApplication;
	private syncAllApplication!: SyncAllApplication;
	private automaticSyncCoordinator!: AutomaticSyncCoordinator;
	private startupSyncLifecycle?: StartupSyncLifecycle;
	private periodicSyncLifecycle?: PeriodicSyncLifecycle;
	private unsubscribeSettingsState?: () => void;
	private providerPolicyRecoveryCount = 0;
	private workspaceReady = false;
	private mutationGuard!: ApplicationMutationGuard;
	private lifecycle?: LifecycleToken;
	private syncPending = false;

	async onload(): Promise<void> {
		this.persistence = new ObsidianSettingsPersistence(
			{
				loadData: () => this.loadData(),
				hasData: () => {
					const pluginDir = this.manifest.dir;
					if (!pluginDir)
						throw new Error('Plugin directory is unavailable');
					return this.app.vault.adapter.exists(
						normalizePath(`${pluginDir}/data.json`),
					);
				},
				saveData: (data) => this.saveData(data),
			},
			() => new Date().toISOString(),
		);
		const hostCoordination = getObsidianHostCoordination(this.app);
		const lifecycle = beginHostLifecycle(hostCoordination);
		this.lifecycle = lifecycle;
		const mutationGuard = hostCoordination.mutationGuard;
		this.mutationGuard = mutationGuard;
		this.settingsApplication = new SettingsApplication(
			Platform.isMobile ? undefined : this.persistence,
			(message) => window.confirm(message),
			mutationGuard,
			lifecycle,
		);
		this.providerPolicyRecoveryApplication =
			new ProviderPolicyRecoveryApplication(
				this.settingsApplication,
				mutationGuard,
				{
					mergeInto: (settings) =>
						mergePendingProviderPolicy(hostCoordination, settings),
					clearPersisted: (settings) =>
						clearPersistedProviderPolicy(
							hostCoordination,
							settings,
						),
				},
			);
		await this.settingsApplication.load();
		await this.reconcileProviderPolicy();
		const github = new GitHubAdapter({
			pluginVersion: this.manifest.version,
			transport: createObsidianGitHubTransport(this.manifest.version),
		});
		const notes = createObsidianNotePersistence(
			this.app.vault,
			this.app.fileManager,
		);
		this.followApplication = new FollowApplication({
			settings: this.settingsApplication,
			github,
			notes,
			mutationGuard,
			lifecycle,
			now: () => new Date().toISOString(),
			hasPendingGlobalProviderPolicy: () =>
				hasPendingGlobalProviderPolicy(hostCoordination),
			retainGlobalProviderPolicy: (notBefore) =>
				retainPendingProviderPolicy(hostCoordination, undefined, {
					rateLimitNotBefore: notBefore,
				}),
			onPersistedGlobalProviderPolicy: (settings) =>
				clearPersistedProviderPolicy(hostCoordination, settings),
		});
		this.followManagementApplication = new FollowManagementApplication({
			settings: this.settingsApplication,
			notes,
			mutationGuard,
			lifecycle,
			confirmUnfollow: (message) => window.confirm(message),
			now: () => new Date().toISOString(),
		});
		const syncPersonExecutor = new SyncPersonExecutor({
			settings: this.settingsApplication,
			github,
			notes,
			now: () => new Date().toISOString(),
			isSupportedPlatform: () => !isMobilePlatform(),
			lifecycle,
			hasPendingProviderPolicy: (githubAccountId) =>
				hasPendingProviderPolicy(
					hostCoordination,
					Date.now(),
					githubAccountId,
				),
			hasPendingGlobalProviderPolicy: () =>
				hasPendingGlobalProviderPolicy(hostCoordination),
			retainProviderPolicy: (githubAccountId, policy) =>
				retainPendingProviderPolicy(
					hostCoordination,
					githubAccountId,
					policy,
				),
		});
		this.syncOneApplication = new SyncOneApplication(
			{
				settings: this.settingsApplication,
				github,
				notes,
				mutationGuard,
				now: () => new Date().toISOString(),
				isSupportedPlatform: () => !isMobilePlatform(),
			},
			syncPersonExecutor,
		);
		this.syncAllApplication = new SyncAllApplication({
			settings: this.settingsApplication,
			executor: syncPersonExecutor,
			mutationGuard,
			now: () => new Date().toISOString(),
			isSupportedPlatform: () => !isMobilePlatform(),
			lifecycle,
		});
		this.automaticSyncCoordinator = new AutomaticSyncCoordinator({
			settings: this.settingsApplication,
			syncAll: this.syncAllApplication,
			mutationGuard,
			lifecycle,
			now: () => new Date().toISOString(),
			isSupportedPlatform: () => !isMobilePlatform(),
		});
		this.periodicSyncLifecycle = new PeriodicSyncLifecycle({
			now: () => performance.now(),
			setTimer: (callback, delay) => window.setTimeout(callback, delay),
			clearTimer: (handle) => window.clearTimeout(handle as number),
			trigger: () => this.runAutomaticTrigger('periodic'),
			onGuardIdle: (callback) => mutationGuard.onIdle(callback),
		});
		this.unsubscribeSettingsState = this.settingsApplication.onStateChange(
			() => this.refreshAutomaticSyncLifecycles(),
		);
		const lifecycleDocument = activeDocument;
		this.registerDomEvent(lifecycleDocument, 'visibilitychange', () =>
			this.periodicSyncLifecycle?.setVisible(
				lifecycleDocument.visibilityState === 'visible',
			),
		);
		this.periodicSyncLifecycle.setVisible(
			lifecycleDocument.visibilityState === 'visible',
		);
		this.app.workspace.onLayoutReady(() => {
			this.workspaceReady = true;
			this.refreshAutomaticSyncLifecycles();
		});
		this.refreshAutomaticSyncLifecycles();
		this.addCommand({
			id: 'sync-one-followed-person',
			name: 'Sync one followed person',
			callback: () => this.startSyncOne(),
		});
		this.addCommand({
			id: 'sync-all-followed-people',
			name: 'Sync all followed people',
			callback: () => this.startSyncAll(),
		});
		this.addSettingTab(new DevRadarSettingTab(this.app, this, this));
		this.registerStartupSyncWhenReady();
	}

	onunload(): void {
		this.unsubscribeSettingsState?.();
		this.unsubscribeSettingsState = undefined;
		this.periodicSyncLifecycle?.invalidate();
		this.startupSyncLifecycle?.invalidate();
		this.lifecycle?.invalidate();
	}

	getSettingsState(): SettingsRuntimeState {
		return this.settingsApplication.getSettingsState();
	}

	isRecoveryActionPending(): boolean {
		return this.settingsApplication.isRecoveryActionPending();
	}

	async retrySettingsLoad(): Promise<void> {
		await this.settingsApplication.retrySettingsLoad();
		await this.reconcileProviderPolicy();
		this.refreshAutomaticSyncLifecycles();
		this.registerStartupSyncWhenReady();
	}

	async resetSettings(): Promise<void> {
		await this.settingsApplication.resetSettings();
		await this.reconcileProviderPolicy();
		this.refreshAutomaticSyncLifecycles();
		this.registerStartupSyncWhenReady();
	}

	private async reconcileProviderPolicy(): Promise<void> {
		this.providerPolicyRecoveryCount += 1;
		this.refreshAutomaticSyncLifecycles();
		try {
			await this.providerPolicyRecoveryApplication.reconcile();
		} finally {
			this.providerPolicyRecoveryCount -= 1;
			this.refreshAutomaticSyncLifecycles();
		}
	}

	private refreshAutomaticSyncLifecycles(): void {
		const lifecycle = this.periodicSyncLifecycle;
		if (!lifecycle) return;
		const state = this.settingsApplication.getSettingsState();
		if (state.kind === 'ready')
			lifecycle.configure(
				state.settings.automaticSync.periodicSyncEnabled,
				state.settings.automaticSync.periodicSyncIntervalMinutes,
			);
		lifecycle.setReady(
			this.workspaceReady &&
				this.lifecycle?.isCurrent() === true &&
				!isMobilePlatform() &&
				state.kind === 'ready' &&
				!this.settingsApplication.isRecoveryActionPending() &&
				this.providerPolicyRecoveryCount === 0 &&
				!hasPendingProviderPolicy(
					getObsidianHostCoordination(this.app),
				),
		);
	}

	async saveActivityFamilies(
		families: readonly ActivityFamily[],
	): Promise<import('./application/settings').SettingsSaveResult> {
		return this.settingsApplication.saveActivityFamilies(families);
	}

	async saveAutomaticPreferences(
		change: import('./application/settings').AutomaticSyncPreferenceChange,
	): Promise<import('./application/settings').SettingsSaveResult> {
		const result =
			await this.settingsApplication.saveAutomaticPreferences(change);
		if (result.kind === 'saved' && change.syncOnStartup !== undefined)
			this.startupSyncLifecycle?.setEnabled(change.syncOnStartup);
		return result;
	}

	isFollowPending(): boolean {
		return this.followApplication.isPending();
	}

	async follow(draft: FollowDraft): Promise<FollowResult> {
		return this.followApplication.follow(draft);
	}

	isFollowManagementPending(): boolean {
		return this.followManagementApplication.isPending();
	}

	async unfollow(githubAccountId: string): Promise<UnfollowResult> {
		return this.followManagementApplication.unfollow(githubAccountId);
	}

	async changeTrackingStart(
		githubAccountId: string,
		draft: FollowTrackingStartDraft,
	): Promise<TrackingStartChangeResult> {
		return this.followManagementApplication.changeTrackingStart(
			githubAccountId,
			draft,
		);
	}

	async changeNotePath(
		githubAccountId: string,
		draftPath: string,
	): Promise<NotePathChangeResult> {
		return this.followManagementApplication.changeNotePath(
			githubAccountId,
			draftPath,
		);
	}

	async triggerAutomaticSync(
		origin: AutomaticSyncOrigin,
	): Promise<import('./application/automatic-sync').AutomaticTriggerResult> {
		return this.automaticSyncCoordinator.trigger(origin);
	}

	private registerStartupSyncWhenReady(): void {
		if (!this.lifecycle?.isCurrent() || isMobilePlatform()) return;
		const state = this.settingsApplication.getSettingsState();
		if (state.kind !== 'ready') return;
		if (this.startupSyncLifecycle) {
			this.startupSyncLifecycle.setEnabled(
				state.settings.automaticSync.syncOnStartup,
			);
			return;
		}

		const startupSyncLifecycle = new StartupSyncLifecycle(
			{
				isCurrent: () => this.lifecycle?.isCurrent() ?? false,
				isReady: () =>
					this.settingsApplication.getSettingsState().kind ===
						'ready' &&
					!this.settingsApplication.isRecoveryActionPending() &&
					this.providerPolicyRecoveryCount === 0 &&
					!hasPendingProviderPolicy(
						getObsidianHostCoordination(this.app),
					),
				trigger: () => this.runAutomaticTrigger('startup'),
			},
			state.settings.automaticSync.syncOnStartup,
		);
		this.startupSyncLifecycle = startupSyncLifecycle;
		this.app.workspace.onLayoutReady(() =>
			startupSyncLifecycle.onWorkspaceReady(),
		);
	}

	private async runAutomaticTrigger(
		origin: AutomaticSyncOrigin,
	): Promise<import('./application/automatic-sync').AutomaticTriggerResult> {
		const result = await this.triggerAutomaticSync(origin);
		if (result.kind === 'attempted' && result.newConditions.length > 0)
			await this.releaseAutomaticNoticeClaim(
				result.noticeGenerations,
				result.noticeClaimId,
				result.newConditions,
			);
		return result;
	}

	async recordAutomaticNoticeShown(
		generations: AutomaticNoticeGenerations,
		claimId: number | undefined,
		conditions: readonly AutomaticSyncCondition[],
	): Promise<import('./application/settings').SettingsSaveResult> {
		return this.settingsApplication.recordAutomaticNoticeShown(
			generations,
			claimId,
			conditions,
		);
	}

	async releaseAutomaticNoticeClaim(
		generations: AutomaticNoticeGenerations,
		claimId: number | undefined,
		conditions: readonly AutomaticSyncCondition[],
	): Promise<void> {
		await this.settingsApplication.releaseAutomaticNoticeClaim(
			generations,
			claimId,
			conditions,
		);
	}

	private startSyncOne(): void {
		if (this.syncPending) {
			new Notice('A sync is already in progress.');
			return;
		}
		if (isMobilePlatform()) {
			new Notice('Sync one is unavailable on mobile.');
			return;
		}
		const state = this.settingsApplication.getSettingsState();
		if (state.kind !== 'ready') {
			new Notice('Sync one is unavailable until settings are ready.');
			return;
		}
		if (state.settings.followedPeople.length === 0) {
			new Notice('No followed people are available to sync.');
			return;
		}

		this.syncPending = true;
		const items = state.settings.followedPeople.map((person) => ({
			username: person.username,
			githubAccountId: person.githubAccountId,
		}));
		try {
			new SyncOnePicker(
				this.app,
				items,
				(item) => {
					void this.runSyncOne({
						githubAccountId: item.githubAccountId,
					});
				},
				() => {
					this.syncPending = false;
				},
			).open();
		} catch {
			this.syncPending = false;
			new Notice('Sync one failed unexpectedly.');
		}
	}

	private async runSyncOne(selection: {
		readonly githubAccountId: string;
	}): Promise<void> {
		try {
			const result = await this.syncOneApplication.syncOne(selection);
			showSyncOneResult(result);
		} catch {
			new Notice('Sync one failed unexpectedly.');
		} finally {
			this.syncPending = false;
		}
	}

	private startSyncAll(): void {
		if (this.syncPending) {
			new Notice('A sync is already in progress.');
			return;
		}
		if (isMobilePlatform()) {
			new Notice('Sync all is unavailable on mobile.');
			return;
		}
		const state = this.settingsApplication.getSettingsState();
		if (state.kind !== 'ready') {
			new Notice('Sync all is unavailable until settings are ready.');
			return;
		}
		if (state.settings.followedPeople.length === 0) {
			new Notice('No followed people are available to sync.');
			return;
		}

		this.syncPending = true;
		void this.runSyncAll();
	}

	private async runSyncAll(): Promise<void> {
		try {
			showSyncAllResult(await this.syncAllApplication.syncAll());
		} catch {
			new Notice('Sync all failed unexpectedly.');
		} finally {
			this.syncPending = false;
		}
	}
}

function isMobilePlatform(): boolean {
	return Platform.isMobileApp;
}

function showSyncOneResult(result: SyncOneApplicationResult): void {
	if (result.kind === 'interrupted') return;
	if (result.kind === 'busy') {
		new Notice('A sync is already in progress.');
		return;
	}
	if (result.kind === 'condition-tracking-failure') {
		const outcome = result.result;
		const summary =
			outcome.kind === 'updated'
				? "updated the person's note"
				: outcome.kind === 'unchanged'
					? 'found no changes'
					: outcome.kind === 'skipped'
						? 'was skipped because GitHub policy is active'
						: `failed: ${syncFailureDescription(outcome.reason)}`;
		new Notice(
			`Sync one ${summary}, but condition status could not be saved. Settings need recovery.`,
		);
		return;
	}
	if (result.kind === 'updated') {
		new Notice("Sync one updated the person's note.");
		return;
	}
	if (result.kind === 'unchanged') {
		new Notice('Sync one found no changes.');
		return;
	}
	if (result.kind === 'skipped') {
		new Notice('Sync one skipped: GitHub policy is active.');
		return;
	}
	const messages: Record<SyncOneFailureReason, string> = {
		'settings-not-ready':
			'Sync one is unavailable until settings are ready.',
		'unsupported-platform': 'Sync one is unavailable on mobile.',
		'invalid-selection': 'Sync one could not find the selected person.',
		configuration: 'Sync one could not use the current configuration.',
		provider: 'Sync one could not retrieve GitHub activity.',
		note: 'Sync one could not update the associated note.',
		persistence: 'Sync one could not save synchronization state.',
		internal: 'Sync one failed unexpectedly.',
	};
	new Notice(messages[result.reason]);
}

function showSyncAllResult(result: SyncAllResult): void {
	if (result.kind === 'interrupted') return;
	if (result.kind === 'busy') {
		new Notice('A sync is already in progress.');
		return;
	}
	if (result.kind === 'empty') {
		new Notice('No followed people are available to sync.');
		if (result.conditionTrackingFailure)
			new Notice(
				'Condition status could not be saved. Settings need recovery.',
			);
		return;
	}
	if (result.kind === 'failed') {
		new Notice(syncAllRunFailureMessage(result.reason));
		return;
	}

	const counts = {
		updated: 0,
		unchanged: 0,
		skipped:
			result.stop?.kind === 'provider-policy' ||
			result.stop?.kind === 'provider-rate-limit' ||
			result.stop?.kind === 'provider-incompatibility'
				? result.stop.skipped
				: 0,
		failed: 0,
	};
	const failures: string[] = [];
	for (const outcome of result.outcomes) {
		if (outcome.result.kind === 'failed') {
			counts.failed += 1;
			failures.push(
				`@${outcome.username} (${syncFailureDescription(outcome.result.reason)})`,
			);
		} else if (outcome.result.kind === 'skipped') {
			counts.skipped += 1;
		} else {
			counts[outcome.result.kind] += 1;
		}
	}

	const parts = [
		`Sync all finished: ${counts.updated} updated, ${counts.unchanged} unchanged, ${counts.skipped} skipped, ${counts.failed} failed.`,
	];
	if (failures.length > 0) parts.push(`Failures: ${failures.join('; ')}.`);
	if (result.stop?.kind === 'provider-policy' && result.stop.skipped > 0)
		parts.push(
			`${result.stop.skipped} remaining ${result.stop.skipped === 1 ? 'person was' : 'people were'} skipped because a GitHub provider policy is active.`,
		);
	if (result.stop?.kind === 'provider-rate-limit' && result.stop.skipped > 0)
		parts.push(
			`${result.stop.skipped} remaining ${result.stop.skipped === 1 ? 'person was' : 'people were'} skipped because GitHub reported a rate limit.`,
		);
	if (
		result.stop?.kind === 'provider-incompatibility' &&
		result.stop.skipped > 0
	)
		parts.push(
			`${result.stop.skipped} remaining ${result.stop.skipped === 1 ? 'person was' : 'people were'} skipped because a GitHub provider-wide incompatibility prevents further requests.`,
		);
	if (result.stop?.kind === 'settings-recovery')
		parts.push(
			`${result.stop.unattempted} ${result.stop.unattempted === 1 ? 'person was' : 'people were'} not attempted because settings need recovery.`,
		);
	if (result.stop?.kind === 'run-failure')
		parts.push(
			`${result.stop.unattempted} ${result.stop.unattempted === 1 ? 'person was' : 'people were'} not attempted because sync stopped: ${syncAllRunFailureMessage(result.stop.reason)}`,
		);
	if (result.conditionTrackingFailure)
		parts.push(
			'Condition status could not be saved. Settings need recovery.',
		);
	new Notice(parts.join(' '));
}

function syncAllRunFailureMessage(reason: SyncAllFailureReason): string {
	const messages: Record<SyncAllFailureReason, string> = {
		'unsupported-platform': 'Sync all is unavailable on mobile.',
		'settings-not-ready':
			'Sync all is unavailable until settings are ready.',
		configuration: 'Sync all could not use the current configuration.',
		internal: 'Sync all failed unexpectedly.',
	};
	return messages[reason];
}

function syncFailureDescription(reason: SyncOneFailureReason): string {
	const descriptions: Record<SyncOneFailureReason, string> = {
		'settings-not-ready': 'settings are not ready',
		'unsupported-platform': 'unavailable on mobile',
		'invalid-selection': 'person selection was invalid',
		configuration: 'configuration was invalid',
		provider: 'GitHub retrieval failed',
		note: 'the associated note could not be updated',
		persistence: 'sync state could not be saved',
		internal: 'unexpected error',
	};
	return descriptions[reason];
}
