import type { ApplicationMutationGuard } from './mutation-guard';
import type { AutomaticSyncCondition } from '../domain/settings';
import type { SettingsAuthority } from './settings';
import { resolvedProviderConditions } from './sync-evidence';
import {
	SyncPersonExecutor,
	type SyncOneResult,
	type SyncOneSelection,
	type SyncPersonDependencies,
} from './sync-person';

export type {
	SyncOneFailureReason,
	SyncOneProviderResult,
	SyncOneResult,
	SyncOneSelection,
} from './sync-person';

export type SyncOneDependencies = SyncPersonDependencies & {
	readonly mutationGuard: ApplicationMutationGuard;
	readonly settings: SyncPersonDependencies['settings'] &
		Partial<
			Pick<SettingsAuthority, 'applyResolvedConditionsWithinMutation'>
		>;
};

export type SyncOneApplicationResult =
	| SyncOneResult
	| Readonly<{ kind: 'interrupted' }>
	| Readonly<{ kind: 'busy' }>;

export class SyncOneApplication {
	private readonly personExecutor: SyncPersonExecutor;

	constructor(
		private readonly dependencies: SyncOneDependencies,
		personExecutor?: SyncPersonExecutor,
	) {
		this.personExecutor =
			personExecutor ?? new SyncPersonExecutor(dependencies);
	}

	async syncOne(
		selection: SyncOneSelection,
	): Promise<SyncOneApplicationResult> {
		try {
			const admission = await this.dependencies.mutationGuard.tryRun(
				async () => {
					const execution =
						await this.personExecutor.execute(selection);
					if (execution.interrupted === undefined) {
						const resolved: AutomaticSyncCondition[] = [
							'settings-recovery',
						];
						resolved.push(
							...resolvedProviderConditions([execution]),
						);
						await this.dependencies.settings.applyResolvedConditionsWithinMutation?.(
							resolved,
						);
					}
					return execution;
				},
			);
			if (admission.kind === 'busy') return { kind: 'busy' };
			return admission.value.interrupted === undefined
				? admission.value.result
				: { kind: 'interrupted' };
		} catch {
			return { kind: 'failed', reason: 'internal' };
		}
	}
}
