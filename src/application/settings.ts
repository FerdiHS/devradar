import {
	createEmptySettingsV4,
	validatePersistedSettingsV4,
	type AutomaticSyncCondition,
	type AutomaticSyncResultStatus,
	type AutomaticSyncSettingsV1,
	type DevRadarSettingsV4,
	type SchemaV1ValidationError,
} from '../domain/settings';
import type { ActivityFamily } from '../domain/activity';
import type { ApplicationMutationGuard } from './mutation-guard';

export type SettingsRecoveryClassification =
	'ordinary-malformed' | 'future-schema' | 'unclassifiable';

export type SettingsRecoveryDiagnostic =
	| { readonly kind: 'read-failure' }
	| { readonly kind: 'write-failure' }
	| { readonly kind: 'internal-failure' }
	| { readonly kind: 'unsupported-platform' }
	| {
			readonly kind: 'validation';
			readonly classification: SettingsRecoveryClassification;
			readonly error: SchemaV1ValidationError;
	  };

export type SettingsLoadResult =
	| {
			readonly kind: 'loaded';
			readonly settings: DevRadarSettingsV4;
			readonly needsMigration: boolean;
	  }
	| {
			readonly kind: 'recovery';
			readonly diagnostic: SettingsRecoveryDiagnostic;
	  };

export type SettingsSaveResult =
	| { readonly kind: 'saved'; readonly settings: DevRadarSettingsV4 }
	| {
			readonly kind: 'candidate-validation-failure';
			readonly error: SchemaV1ValidationError;
	  }
	| { readonly kind: 'write-failure' }
	| { readonly kind: 'internal-failure' };

export type SettingsPersistence = {
	load(): Promise<SettingsLoadResult>;
	save(candidate: unknown): Promise<SettingsSaveResult>;
};

export type SettingsRuntimeState =
	| { readonly kind: 'ready'; readonly settings: DevRadarSettingsV4 }
	| {
			readonly kind: 'recovery';
			readonly diagnostic: SettingsRecoveryDiagnostic;
	  };

export type SettingsApplicationHost = {
	getSettingsState(): SettingsRuntimeState;
	isRecoveryActionPending(): boolean;
	retrySettingsLoad(): Promise<void>;
	resetSettings(): Promise<void>;
};

export type SettingsAuthority = SettingsApplicationHost & {
	getAutomaticNoticeGeneration(): number;
	saveCandidate(candidate: DevRadarSettingsV4): Promise<SettingsSaveResult>;
	saveCandidateWithinMutation(
		candidate: DevRadarSettingsV4,
	): Promise<SettingsSaveResult>;
	saveActivityFamilies(
		families: readonly ActivityFamily[],
	): Promise<SettingsSaveResult>;
	/** Applies a preference patch to the latest settings under the mutation guard, preserving runtime status; changing notice preference clears reported conditions. */
	saveAutomaticPreferences(
		change: AutomaticSyncPreferenceChange,
	): Promise<SettingsSaveResult>;
	applyAutomaticSyncUpdate(
		update: AutomaticSyncUpdate,
	): Promise<SettingsSaveResult>;
	applyAutomaticSyncUpdateWithinMutation(
		update: AutomaticSyncUpdate,
	): Promise<SettingsSaveResult>;
	applyResolvedConditionsWithinMutation(
		conditions: readonly AutomaticSyncCondition[],
	): Promise<SettingsSaveResult>;
	recordAutomaticNoticeShown(
		generation: number,
		conditions: readonly AutomaticSyncCondition[],
	): Promise<SettingsSaveResult>;
	updateAutomaticStatusInMemory(status: AutomaticSyncResultStatus): void;
};

export type AutomaticSyncPreferenceChange = Partial<
	Pick<
		AutomaticSyncSettingsV1,
		| 'syncOnStartup'
		| 'periodicSyncEnabled'
		| 'periodicSyncIntervalMinutes'
		| 'noticePreference'
	>
>;

export type AutomaticSyncUpdate = Readonly<{
	status: AutomaticSyncResultStatus;
	resolvedConditions: readonly AutomaticSyncCondition[];
	persistSameSequence?: boolean;
}>;

export function isResettableSettingsDiagnostic(
	diagnostic: SettingsRecoveryDiagnostic,
): boolean {
	return (
		diagnostic.kind === 'validation' &&
		diagnostic.classification === 'ordinary-malformed'
	);
}

export class SettingsApplication implements SettingsAuthority {
	private settingsState: SettingsRuntimeState = {
		kind: 'recovery',
		diagnostic: { kind: 'unsupported-platform' },
	};
	private recoveryAction?: Promise<void>;
	private automaticNoticeGeneration = 0;

	constructor(
		private readonly persistence: SettingsPersistence | undefined,
		private readonly confirmReset: (message: string) => boolean,
		private readonly mutationGuard: ApplicationMutationGuard,
		private readonly lifecycle?: Readonly<{ isCurrent: () => boolean }>,
	) {}

	async load(): Promise<void> {
		const persistence = this.persistence;
		if (!persistence) return;
		await this.mutationGuard.run(() =>
			this.loadWithinMutation(persistence),
		);
	}

	getSettingsState(): SettingsRuntimeState {
		return this.settingsState;
	}

	getAutomaticNoticeGeneration(): number {
		return this.automaticNoticeGeneration;
	}

	async saveCandidate(
		candidate: DevRadarSettingsV4,
	): Promise<SettingsSaveResult> {
		return this.mutationGuard.run(() =>
			this.saveCandidateWithinMutation(candidate),
		);
	}

	async saveCandidateWithinMutation(
		candidate: DevRadarSettingsV4,
	): Promise<SettingsSaveResult> {
		if (!this.persistence) return { kind: 'internal-failure' };
		try {
			const result = await this.persistence.save(candidate);
			if (result.kind === 'saved') {
				const current = this.settingsState;
				const currentStatus =
					current.kind === 'ready'
						? current.settings.automaticSync.lastAutomaticSync
						: undefined;
				const savedStatus =
					result.settings.automaticSync.lastAutomaticSync;
				const settings =
					currentStatus !== undefined &&
					(currentStatus.triggerSequence ?? -1) >
						(savedStatus?.triggerSequence ?? -1)
						? {
								...result.settings,
								automaticSync: {
									...result.settings.automaticSync,
									lastAutomaticSync: currentStatus,
								},
							}
						: result.settings;
				if (
					current.kind === 'ready' &&
					automaticNoticeStateChanged(
						current.settings.automaticSync,
						settings.automaticSync,
					)
				)
					this.automaticNoticeGeneration += 1;
				this.settingsState = { kind: 'ready', settings };
				return settings === result.settings
					? result
					: { kind: 'saved', settings };
			}
			this.settingsState = toRuntimeStateFromSave(result);
			return result;
		} catch {
			const result: SettingsSaveResult = { kind: 'internal-failure' };
			this.settingsState = toRuntimeStateFromSave(result);
			return result;
		}
	}

	async saveActivityFamilies(
		families: readonly ActivityFamily[],
	): Promise<SettingsSaveResult> {
		return this.mutationGuard.run(() => {
			if (this.settingsState.kind !== 'ready')
				return Promise.resolve({ kind: 'internal-failure' as const });
			const candidate: DevRadarSettingsV4 = {
				...this.settingsState.settings,
				enabledActivityFamilies: [...families],
			};
			return this.saveCandidateWithinMutation(candidate);
		});
	}

	async saveAutomaticPreferences(
		change: AutomaticSyncPreferenceChange,
	): Promise<SettingsSaveResult> {
		return this.mutationGuard.run(() => {
			if (this.settingsState.kind !== 'ready')
				return Promise.resolve({ kind: 'internal-failure' as const });
			const current = this.settingsState.settings.automaticSync;
			const noticeChanged =
				change.noticePreference !== undefined &&
				change.noticePreference !== current.noticePreference;
			const candidate: DevRadarSettingsV4 = {
				...this.settingsState.settings,
				automaticSync: {
					...current,
					...(change.syncOnStartup === undefined
						? {}
						: { syncOnStartup: change.syncOnStartup }),
					...(change.periodicSyncEnabled === undefined
						? {}
						: { periodicSyncEnabled: change.periodicSyncEnabled }),
					...(change.periodicSyncIntervalMinutes === undefined
						? {}
						: {
								periodicSyncIntervalMinutes:
									change.periodicSyncIntervalMinutes,
							}),
					...(change.noticePreference === undefined
						? {}
						: { noticePreference: change.noticePreference }),
					...(noticeChanged
						? { reportedUnresolvedConditions: [] }
						: {}),
				},
			};
			return this.saveCandidateWithinMutation(candidate);
		});
	}

	async applyAutomaticSyncUpdate(
		update: AutomaticSyncUpdate,
	): Promise<SettingsSaveResult> {
		return this.mutationGuard.run(() =>
			this.applyAutomaticSyncUpdateWithinMutation(update),
		);
	}

	async applyAutomaticSyncUpdateWithinMutation(
		update: AutomaticSyncUpdate,
	): Promise<SettingsSaveResult> {
		if (this.settingsState.kind !== 'ready')
			return { kind: 'internal-failure' };
		const current = this.settingsState.settings;
		const automaticSync = current.automaticSync;
		const currentSequence =
			automaticSync.lastAutomaticSync?.triggerSequence ?? -1;
		const statusIsNewer =
			currentSequence < update.status.triggerSequence ||
			(update.persistSameSequence === true &&
				currentSequence === update.status.triggerSequence);
		const resolved = new Set(update.resolvedConditions);
		const reportedUnresolvedConditions =
			automaticSync.reportedUnresolvedConditions.filter(
				(condition) => !resolved.has(condition),
			);
		if (
			!statusIsNewer &&
			reportedUnresolvedConditions.length ===
				automaticSync.reportedUnresolvedConditions.length
		)
			return { kind: 'saved', settings: current };

		const candidate: DevRadarSettingsV4 = {
			...current,
			automaticSync: {
				...automaticSync,
				...(statusIsNewer ? { lastAutomaticSync: update.status } : {}),
				reportedUnresolvedConditions,
			},
		};
		if (
			!validatePersistedSettingsV4(candidate, new Date().toISOString()).ok
		)
			return { kind: 'internal-failure' };
		return this.saveCandidateWithinMutation(candidate);
	}

	async applyResolvedConditionsWithinMutation(
		conditions: readonly AutomaticSyncCondition[],
	): Promise<SettingsSaveResult> {
		if (this.settingsState.kind !== 'ready')
			return { kind: 'internal-failure' };
		if (conditions.length > 0) this.automaticNoticeGeneration += 1;
		const current = this.settingsState.settings;
		const resolved = new Set(conditions);
		const reportedUnresolvedConditions =
			current.automaticSync.reportedUnresolvedConditions.filter(
				(condition) => !resolved.has(condition),
			);
		if (
			reportedUnresolvedConditions.length ===
			current.automaticSync.reportedUnresolvedConditions.length
		)
			return { kind: 'saved', settings: current };
		return this.saveCandidateWithinMutation({
			...current,
			automaticSync: {
				...current.automaticSync,
				reportedUnresolvedConditions,
			},
		});
	}

	async recordAutomaticNoticeShown(
		generation: number,
		conditions: readonly AutomaticSyncCondition[],
	): Promise<SettingsSaveResult> {
		return this.mutationGuard.run(async () => {
			if (this.lifecycle && !this.lifecycle.isCurrent())
				return { kind: 'internal-failure' };
			if (this.settingsState.kind !== 'ready')
				return { kind: 'internal-failure' };
			const current = this.settingsState.settings;
			if (generation !== this.automaticNoticeGeneration)
				return { kind: 'saved', settings: current };
			const reportedUnresolvedConditions = [
				...new Set([
					...current.automaticSync.reportedUnresolvedConditions,
					...conditions,
				]),
			];
			if (
				reportedUnresolvedConditions.length ===
				current.automaticSync.reportedUnresolvedConditions.length
			)
				return { kind: 'saved', settings: current };
			return this.saveCandidateWithinMutation({
				...current,
				automaticSync: {
					...current.automaticSync,
					reportedUnresolvedConditions,
				},
			});
		});
	}

	updateAutomaticStatusInMemory(status: AutomaticSyncResultStatus): void {
		if (this.settingsState.kind !== 'ready') return;
		const automaticSync = this.settingsState.settings.automaticSync;
		if (
			(automaticSync.lastAutomaticSync?.triggerSequence ?? -1) >=
			status.triggerSequence
		)
			return;
		if (
			!sameConditions(
				automaticSync.lastAutomaticSync?.conditions ?? [],
				status.conditions,
			)
		)
			this.automaticNoticeGeneration += 1;
		this.settingsState = {
			kind: 'ready',
			settings: {
				...this.settingsState.settings,
				automaticSync: {
					...automaticSync,
					lastAutomaticSync: status,
				},
			},
		};
	}

	isRecoveryActionPending(): boolean {
		return this.recoveryAction !== undefined;
	}

	async retrySettingsLoad(): Promise<void> {
		const persistence = this.persistence;
		if (!persistence) return;
		await this.runRecoveryAction(() =>
			this.mutationGuard.run(() => this.loadWithinMutation(persistence)),
		);
	}

	async resetSettings(): Promise<void> {
		if (
			!this.persistence ||
			this.settingsState.kind !== 'recovery' ||
			!isResettableSettingsDiagnostic(this.settingsState.diagnostic)
		)
			return;
		if (!this.confirmReset(RESET_WARNING)) return;
		const persistence = this.persistence;

		await this.runRecoveryAction(() =>
			this.mutationGuard.run(async () => {
				const result = await persistence.save(createEmptySettingsV4());
				this.settingsState = toRuntimeStateFromSave(result);
			}),
		);
	}

	private runRecoveryAction(action: () => Promise<void>): Promise<void> {
		if (this.recoveryAction) return this.recoveryAction;
		const actionPromise = action().finally(() => {
			if (this.recoveryAction === actionPromise)
				this.recoveryAction = undefined;
		});
		this.recoveryAction = actionPromise;
		return actionPromise;
	}

	private async loadWithinMutation(
		persistence: SettingsPersistence,
	): Promise<void> {
		this.automaticNoticeGeneration += 1;
		try {
			const result = await persistence.load();
			if (result.kind !== 'loaded') {
				this.settingsState = toRuntimeState(result);
				return;
			}
			if (!result.needsMigration) {
				this.settingsState = toRuntimeState(result);
				return;
			}
			const migrated = await persistence.save(result.settings);
			this.settingsState = toRuntimeStateFromSave(migrated);
		} catch {
			this.settingsState = {
				kind: 'recovery',
				diagnostic: { kind: 'internal-failure' },
			};
		}
	}
}

const RESET_WARNING =
	'DevRadar settings are malformed. Reset them?\n\n' +
	'This will replace the persisted DevRadar settings with a fresh empty value; ' +
	'discard followed-person configuration and synchronization history, deduplication state, ' +
	'and provider-policy state stored in those settings; ' +
	'you will need to follow people again afterward; ' +
	'leave all existing notes untouched; make no GitHub requests; and not delete, rename, ' +
	'move, or overwrite any notes; existing DevRadar activity remains in those notes. ' +
	'Cancel leaves the persisted settings unchanged.';

function automaticNoticeStateChanged(
	previous: AutomaticSyncSettingsV1,
	next: AutomaticSyncSettingsV1,
): boolean {
	return (
		previous.noticePreference !== next.noticePreference ||
		!sameConditions(
			previous.reportedUnresolvedConditions,
			next.reportedUnresolvedConditions,
		) ||
		!sameConditions(
			previous.lastAutomaticSync?.conditions ?? [],
			next.lastAutomaticSync?.conditions ?? [],
		)
	);
}

function sameConditions(
	left: readonly AutomaticSyncCondition[],
	right: readonly AutomaticSyncCondition[],
): boolean {
	return (
		left.length === right.length &&
		left.every((condition, index) => condition === right[index])
	);
}

function toRuntimeState(result: SettingsLoadResult): SettingsRuntimeState {
	return result.kind === 'loaded'
		? { kind: 'ready', settings: result.settings }
		: { kind: 'recovery', diagnostic: result.diagnostic };
}

function toRuntimeStateFromSave(
	result: SettingsSaveResult,
): SettingsRuntimeState {
	if (result.kind === 'saved')
		return { kind: 'ready', settings: result.settings };
	if (result.kind === 'write-failure')
		return { kind: 'recovery', diagnostic: { kind: 'write-failure' } };
	if (result.kind === 'internal-failure')
		return { kind: 'recovery', diagnostic: { kind: 'internal-failure' } };
	return { kind: 'recovery', diagnostic: { kind: 'internal-failure' } };
}
