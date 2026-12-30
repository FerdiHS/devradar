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
	| Readonly<{
			kind: 'condition-tracking-failure';
			result: SyncOneResult;
	  }>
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
						try {
							const saved =
								await this.dependencies.settings.applyResolvedConditionsWithinMutation?.(
									resolved,
								);
							if (
								saved &&
								saved.kind !== 'saved' &&
								!(
									saved.kind === 'internal-failure' &&
									execution.result.kind === 'failed' &&
									execution.result.reason ===
										'settings-not-ready'
								)
							)
								return {
									kind: 'condition-tracking-failure' as const,
									result: execution.result,
								};
						} catch {
							return {
								kind: 'condition-tracking-failure' as const,
								result: execution.result,
							};
						}
					}
					return execution;
				},
			);
			if (admission.kind === 'busy') return { kind: 'busy' };
			if (
				'kind' in admission.value &&
				admission.value.kind === 'condition-tracking-failure'
			)
				return admission.value;
			if (
				'interrupted' in admission.value &&
				admission.value.interrupted !== undefined
			)
				return { kind: 'interrupted' };
			return admission.value.result;
		} catch {
			return { kind: 'failed', reason: 'internal' };
		}
	}
}
