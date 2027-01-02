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

const AUTOMATIC_SYNC_CONDITIONS: readonly AutomaticSyncCondition[] = [
	'person-failure',
	'provider-rate-limit',
	'provider-incompatibility',
	'settings-recovery',
];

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
	onStateChange(listener: (state: SettingsRuntimeState) => void): () => void;
	getAutomaticNoticeGenerations(): AutomaticNoticeGenerations;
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
	claimAutomaticNoticeConditionsWithinMutation(
		generations: AutomaticNoticeGenerations,
		conditions: readonly AutomaticSyncCondition[],
	): Readonly<{
		claimId?: number;
		conditions: readonly AutomaticSyncCondition[];
	}>;
	recordAutomaticNoticeShown(
		generations: AutomaticNoticeGenerations,
		claimId: number | undefined,
		conditions: readonly AutomaticSyncCondition[],
	): Promise<SettingsSaveResult>;
	releaseAutomaticNoticeClaim(
		generations: AutomaticNoticeGenerations,
		claimId: number | undefined,
		conditions: readonly AutomaticSyncCondition[],
	): Promise<void>;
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

export type AutomaticNoticeGenerations = Readonly<
	Record<AutomaticSyncCondition, number>
>;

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
	private settingsStateListeners = new Set<
		(state: SettingsRuntimeState) => void
	>();
	private recoveryAction?: Promise<void>;
	private pendingAutomaticNoticeClaims = new Map<
		AutomaticSyncCondition,
		number
	>();
	private nextAutomaticNoticeClaimId = 0;
	private automaticNoticeGenerations: Record<AutomaticSyncCondition, number> =
		{
			'person-failure': 0,
			'provider-rate-limit': 0,
			'provider-incompatibility': 0,
			'settings-recovery': 0,
		};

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

	onStateChange(listener: (state: SettingsRuntimeState) => void): () => void {
		this.settingsStateListeners.add(listener);
		return () => this.settingsStateListeners.delete(listener);
	}

	private setSettingsState(state: SettingsRuntimeState): void {
		this.settingsState = state;
		for (const listener of this.settingsStateListeners) {
			try {
				listener(state);
			} catch {
				// State observers must not change the outcome of a settings operation.
			}
		}
	}

	getAutomaticNoticeGenerations(): AutomaticNoticeGenerations {
		return { ...this.automaticNoticeGenerations };
	}

	claimAutomaticNoticeConditionsWithinMutation(
		generations: AutomaticNoticeGenerations,
		conditions: readonly AutomaticSyncCondition[],
	): Readonly<{
		claimId?: number;
		conditions: readonly AutomaticSyncCondition[];
	}> {
		if (this.settingsState.kind !== 'ready') return { conditions: [] };
		const reported = new Set(
			this.settingsState.settings.automaticSync
				.reportedUnresolvedConditions,
		);
		const claimed = conditions.filter((condition) => {
			if (
				generations[condition] !==
					this.automaticNoticeGenerations[condition] ||
				reported.has(condition) ||
				this.pendingAutomaticNoticeClaims.has(condition)
			)
				return false;
			return true;
		});
		if (claimed.length === 0) return { conditions: [] };
		const claimId = ++this.nextAutomaticNoticeClaimId;
		for (const condition of claimed)
			this.pendingAutomaticNoticeClaims.set(condition, claimId);
		return { claimId, conditions: claimed };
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
				if (current.kind === 'ready') {
					const previous = current.settings.automaticSync;
					const next = settings.automaticSync;
					if (previous.noticePreference !== next.noticePreference)
						this.advanceAutomaticNoticeGenerations(
							AUTOMATIC_SYNC_CONDITIONS,
						);
					else
						this.advanceAutomaticNoticeGenerations(
							changedConditions(
								previous.reportedUnresolvedConditions,
								next.reportedUnresolvedConditions,
							),
						);
				}
				this.setSettingsState({ kind: 'ready', settings });
				return settings === result.settings
					? result
					: { kind: 'saved', settings };
			}
			this.setSettingsState(toRuntimeStateFromSave(result));
			return result;
		} catch {
			const result: SettingsSaveResult = { kind: 'internal-failure' };
			this.setSettingsState(toRuntimeStateFromSave(result));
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
		) {
			this.advanceAutomaticNoticeGenerations(update.resolvedConditions);
			return { kind: 'saved', settings: current };
		}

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
		const saved = await this.saveCandidateWithinMutation(candidate);
		if (saved.kind === 'saved')
			this.advanceAutomaticNoticeGenerations(update.resolvedConditions);
		return saved;
	}

	async applyResolvedConditionsWithinMutation(
		conditions: readonly AutomaticSyncCondition[],
	): Promise<SettingsSaveResult> {
		if (this.settingsState.kind !== 'ready')
			return { kind: 'internal-failure' };
		const current = this.settingsState.settings;
		const resolved = new Set(conditions);
		const reportedUnresolvedConditions =
			current.automaticSync.reportedUnresolvedConditions.filter(
				(condition) => !resolved.has(condition),
			);
		if (
			reportedUnresolvedConditions.length ===
			current.automaticSync.reportedUnresolvedConditions.length
		) {
			this.advanceAutomaticNoticeGenerations(conditions);
			return { kind: 'saved', settings: current };
		}
		const saved = await this.saveCandidateWithinMutation({
			...current,
			automaticSync: {
				...current.automaticSync,
				reportedUnresolvedConditions,
			},
		});
		if (saved.kind === 'saved')
			this.advanceAutomaticNoticeGenerations(conditions);
		return saved;
	}

	async recordAutomaticNoticeShown(
		generations: AutomaticNoticeGenerations,
		claimId: number | undefined,
		conditions: readonly AutomaticSyncCondition[],
	): Promise<SettingsSaveResult> {
		return this.mutationGuard.run(async () => {
			if (this.lifecycle && !this.lifecycle.isCurrent())
				return { kind: 'internal-failure' };
			if (this.settingsState.kind !== 'ready')
				return { kind: 'internal-failure' };
			const current = this.settingsState.settings;
			const currentConditions = conditions.filter(
				(condition) =>
					claimId !== undefined &&
					this.pendingAutomaticNoticeClaims.get(condition) ===
						claimId &&
					generations[condition] ===
						this.automaticNoticeGenerations[condition],
			);
			if (currentConditions.length === 0)
				return { kind: 'saved', settings: current };
			const reportedUnresolvedConditions = [
				...new Set([
					...current.automaticSync.reportedUnresolvedConditions,
					...currentConditions,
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

	async releaseAutomaticNoticeClaim(
		generations: AutomaticNoticeGenerations,
		claimId: number | undefined,
		conditions: readonly AutomaticSyncCondition[],
	): Promise<void> {
		await this.mutationGuard.run(async () => {
			if (
				claimId === undefined ||
				(this.lifecycle && !this.lifecycle.isCurrent())
			)
				return;
			for (const condition of conditions)
				if (
					this.pendingAutomaticNoticeClaims.get(condition) ===
						claimId &&
					generations[condition] ===
						this.automaticNoticeGenerations[condition]
				)
					this.pendingAutomaticNoticeClaims.delete(condition);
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
		this.setSettingsState({
			kind: 'ready',
			settings: {
				...this.settingsState.settings,
				automaticSync: {
					...automaticSync,
					lastAutomaticSync: status,
				},
			},
		});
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
				this.setSettingsState(toRuntimeStateFromSave(result));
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
		this.advanceAutomaticNoticeGenerations(AUTOMATIC_SYNC_CONDITIONS);
		try {
			const result = await persistence.load();
			if (result.kind !== 'loaded') {
				this.setSettingsState(toRuntimeState(result));
				return;
			}
			if (!result.needsMigration) {
				this.setSettingsState(toRuntimeState(result));
				return;
			}
			const migrated = await persistence.save(result.settings);
			this.setSettingsState(toRuntimeStateFromSave(migrated));
		} catch {
			this.setSettingsState({
				kind: 'recovery',
				diagnostic: { kind: 'internal-failure' },
			});
		}
	}

	private advanceAutomaticNoticeGenerations(
		conditions: readonly AutomaticSyncCondition[],
	): void {
		for (const condition of new Set(conditions)) {
			this.automaticNoticeGenerations[condition] += 1;
			this.pendingAutomaticNoticeClaims.delete(condition);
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

function changedConditions(
	left: readonly AutomaticSyncCondition[],
	right: readonly AutomaticSyncCondition[],
): AutomaticSyncCondition[] {
	return [...new Set([...left, ...right])].filter(
		(condition) => left.includes(condition) !== right.includes(condition),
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
