import type { DevRadarSettingsV4 } from '../domain/settings';
import type { ApplicationMutationGuard } from './mutation-guard';
import type { SettingsAuthority } from './settings';

export type PendingProviderPolicyStore = Readonly<{
	mergeInto(settings: DevRadarSettingsV4): DevRadarSettingsV4 | undefined;
	clearPersisted(settings: DevRadarSettingsV4): void;
}>;

export type ProviderPolicyRecoverySettings = Pick<
	SettingsAuthority,
	| 'getSettingsState'
	| 'applyResolvedConditionsWithinMutation'
	| 'saveCandidateWithinMutation'
>;

/** Reconciles host-lifetime provider observations with durable settings. */
export class ProviderPolicyRecoveryApplication {
	constructor(
		private readonly settings: ProviderPolicyRecoverySettings,
		private readonly mutationGuard: ApplicationMutationGuard,
		private readonly pendingPolicy: PendingProviderPolicyStore,
	) {}

	async reconcile(): Promise<void> {
		await this.mutationGuard.run(async () => {
			const current = this.settings.getSettingsState();
			if (current.kind !== 'ready') return;

			const merged = this.pendingPolicy.mergeInto(current.settings);
			if (!merged) {
				this.pendingPolicy.clearPersisted(current.settings);
				await this.settings.applyResolvedConditionsWithinMutation([
					'settings-recovery',
				]);
				return;
			}

			const candidate: DevRadarSettingsV4 = {
				...merged,
				automaticSync: {
					...merged.automaticSync,
					reportedUnresolvedConditions:
						merged.automaticSync.reportedUnresolvedConditions.filter(
							(condition) => condition !== 'settings-recovery',
						),
				},
			};
			const saved =
				await this.settings.saveCandidateWithinMutation(candidate);
			if (saved.kind === 'saved')
				this.pendingPolicy.clearPersisted(saved.settings);
		});
	}
}
