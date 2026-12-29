import type { ApplicationMutationGuard } from './mutation-guard';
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
			const admission = await this.dependencies.mutationGuard.tryRun(() =>
				this.personExecutor.execute(selection),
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
