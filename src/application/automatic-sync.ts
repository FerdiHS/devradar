import {
	validateCanonicalPluginTimestamp,
	type AutomaticSyncCondition,
	type AutomaticSyncResultStatus,
	type AutomaticSyncSettingsV1,
	type CanonicalPluginTimestamp,
} from '../domain/settings';
import { compareCanonicalTimestamps } from '../domain/activity';
import type { ApplicationMutationGuard } from './mutation-guard';
import type {
	AutomaticNoticeGenerations,
	SettingsAuthority,
	SettingsRuntimeState,
} from './settings';
import type {
	SyncAllApplication,
	SyncAllResult,
	SyncAllStop,
} from './sync-all';
import { resolvedProviderConditions } from './sync-evidence';
import type { SyncLifecycle } from './sync-person';

export type AutomaticSyncOrigin = 'startup' | 'periodic';

export type AutomaticTriggerResult =
	| Readonly<{
			kind: 'attempted';
			status: AutomaticSyncResultStatus;
			noticePreference: AutomaticSyncSettingsV1['noticePreference'];
			newConditions: readonly AutomaticSyncCondition[];
			noticeGenerations: AutomaticNoticeGenerations;
			noticeClaimId?: number;
	  }>
	| Readonly<{ kind: 'busy'; status: AutomaticSyncResultStatus }>
	| Readonly<{
			kind: 'skipped';
			reason: 'empty' | 'provider-policy';
			status: AutomaticSyncResultStatus;
	  }>
	| Readonly<{
			kind: 'not-attempted';
			reason:
				| 'disabled'
				| 'unsupported-platform'
				| 'settings-recovery'
				| 'interrupted';
	  }>
	| Readonly<{ kind: 'failed'; reason: 'persistence' | 'internal' }>;

export type AutomaticSyncDependencies = {
	readonly settings: Pick<
		SettingsAuthority,
		| 'getSettingsState'
		| 'applyAutomaticSyncUpdateWithinMutation'
		| 'claimAutomaticNoticeConditionsWithinMutation'
		| 'getAutomaticNoticeGenerations'
		| 'updateAutomaticStatusInMemory'
	>;
	readonly syncAll: Pick<SyncAllApplication, 'syncAllWithinMutation'>;
	readonly mutationGuard: ApplicationMutationGuard;
	readonly lifecycle: SyncLifecycle;
	readonly now: () => string;
	readonly isSupportedPlatform: () => boolean;
};

type TriggerExecutionResult =
	| AutomaticTriggerResult
	| Readonly<{ kind: 'disabled' }>
	| Readonly<{ kind: 'recovery' }>
	| Readonly<{ kind: 'interrupted' }>
	| Readonly<{ kind: 'unsupported-platform' }>
	| Readonly<{ kind: 'internal' }>
	| Readonly<{ kind: 'persistence' }>
	| Readonly<{ kind: 'sync-busy' }>;

type CompletedSyncAllResult = Extract<
	SyncAllResult,
	{ readonly kind: 'empty' | 'failed' | 'completed' }
>;

export class AutomaticSyncCoordinator {
	private sequence = 0;
	private pendingBusyStatus?: AutomaticSyncResultStatus;
	private busyFlushQueued = false;

	constructor(private readonly dependencies: AutomaticSyncDependencies) {
		this.seedSequence();
	}

	async trigger(
		origin: AutomaticSyncOrigin,
	): Promise<AutomaticTriggerResult> {
		if (!this.dependencies.lifecycle.isCurrent())
			return { kind: 'not-attempted', reason: 'interrupted' };
		const triggerSequence = this.nextSequence();
		if (!this.dependencies.isSupportedPlatform())
			return { kind: 'not-attempted', reason: 'unsupported-platform' };

		const initial = this.readySettings();
		if (!initial)
			return { kind: 'not-attempted', reason: 'settings-recovery' };
		if (!isEnabled(initial, origin))
			return { kind: 'not-attempted', reason: 'disabled' };

		let admission:
			| Readonly<{ kind: 'busy' }>
			| Readonly<{ kind: 'acquired'; value: TriggerExecutionResult }>;
		try {
			admission =
				await this.dependencies.mutationGuard.tryRun<TriggerExecutionResult>(
					async () => {
						if (!this.dependencies.lifecycle.isCurrent())
							return { kind: 'interrupted' as const };
						if (!this.dependencies.isSupportedPlatform())
							return { kind: 'unsupported-platform' as const };
						const current = this.readySettings();
						if (!current) return { kind: 'recovery' as const };
						if (!isEnabled(current, origin))
							return { kind: 'disabled' as const };

						const startedAt = this.currentInstant();
						if (!startedAt) return { kind: 'internal' as const };
						const result =
							await this.dependencies.syncAll.syncAllWithinMutation();
						if (result.kind === 'interrupted')
							return { kind: 'interrupted' as const };
						if (!this.dependencies.lifecycle.isCurrent())
							return { kind: 'interrupted' as const };
						if (result.kind === 'busy')
							return { kind: 'sync-busy' as const };
						const completedAt = this.currentInstant();
						const status = mapSyncAllResultToStatus(
							result,
							origin,
							triggerSequence,
							startedAt,
							completedAt,
						);
						if (!status) return { kind: 'internal' as const };
						const update = {
							status,
							resolvedConditions: resolvedConditions(
								result,
								status,
							),
						};
						const saved =
							await this.dependencies.settings.applyAutomaticSyncUpdateWithinMutation(
								update,
							);
						if (saved.kind !== 'saved')
							return { kind: 'persistence' as const };
						if (!this.dependencies.lifecycle.isCurrent())
							return { kind: 'interrupted' as const };
						if (result.kind === 'empty')
							return {
								kind: 'skipped' as const,
								reason: 'empty' as const,
								status,
							};
						if (
							result.kind === 'completed' &&
							status.result === 'skipped' &&
							result.outcomes.every(
								(outcome) =>
									outcome.result.kind === 'skipped' &&
									outcome.providerObservation
										?.requestAttempted !== true,
							)
						)
							return {
								kind: 'skipped' as const,
								reason: 'provider-policy' as const,
								status,
							};
						const noticePreference =
							current.settings.automaticSync.noticePreference;
						const noticeGenerations =
							this.dependencies.settings.getAutomaticNoticeGenerations();
						const noticeClaim =
							noticePreference === 'disabled'
								? { conditions: [] as const }
								: this.dependencies.settings.claimAutomaticNoticeConditionsWithinMutation(
										noticeGenerations,
										status.conditions,
									);
						return {
							kind: 'attempted' as const,
							status,
							noticePreference,
							newConditions: noticeClaim.conditions,
							noticeGenerations,
							...(noticeClaim.claimId === undefined
								? {}
								: { noticeClaimId: noticeClaim.claimId }),
						};
					},
				);
		} catch {
			return { kind: 'failed', reason: 'internal' };
		}

		if (admission.kind === 'busy') {
			const observedAt = this.currentInstant();
			if (!observedAt) return { kind: 'failed', reason: 'internal' };
			const status: AutomaticSyncResultStatus = {
				observedAt,
				triggerSequence,
				trigger: origin,
				result: 'busy',
				updatedCount: 0,
				unchangedCount: 0,
				failedCount: 0,
				skippedCount: 0,
				conditions: [],
			};
			this.queueBusyStatus(status);
			return { kind: 'busy', status };
		}

		if (admission.value.kind === 'interrupted')
			return { kind: 'not-attempted', reason: 'interrupted' };
		if (admission.value.kind === 'disabled')
			return { kind: 'not-attempted', reason: 'disabled' };
		if (admission.value.kind === 'recovery')
			return { kind: 'not-attempted', reason: 'settings-recovery' };
		if (admission.value.kind === 'unsupported-platform')
			return { kind: 'not-attempted', reason: 'unsupported-platform' };
		if (admission.value.kind === 'internal')
			return { kind: 'failed', reason: 'internal' };
		if (admission.value.kind === 'persistence')
			return { kind: 'failed', reason: 'persistence' };
		if (admission.value.kind === 'sync-busy') {
			const observedAt = this.currentInstant();
			if (!observedAt) return { kind: 'failed', reason: 'internal' };
			const status: AutomaticSyncResultStatus = {
				observedAt,
				triggerSequence,
				trigger: origin,
				result: 'busy',
				updatedCount: 0,
				unchangedCount: 0,
				failedCount: 0,
				skippedCount: 0,
				conditions: [],
			};
			this.queueBusyStatus(status);
			return { kind: 'busy', status };
		}
		return admission.value;
	}

	private queueBusyStatus(status: AutomaticSyncResultStatus): void {
		this.dependencies.settings.updateAutomaticStatusInMemory(status);
		this.pendingBusyStatus = status;
		if (this.busyFlushQueued) return;
		this.busyFlushQueued = true;
		void this.dependencies.mutationGuard
			.run(async () => {
				while (
					this.pendingBusyStatus !== undefined &&
					this.dependencies.lifecycle.isCurrent()
				) {
					const latest = this.pendingBusyStatus;
					this.pendingBusyStatus = undefined;
					await this.dependencies.settings.applyAutomaticSyncUpdateWithinMutation(
						{
							status: latest,
							resolvedConditions: [],
							persistSameSequence: true,
						},
					);
				}
			})
			.catch(() => undefined)
			.finally(() => {
				this.pendingBusyStatus = undefined;
				this.busyFlushQueued = false;
			});
	}

	private readySettings():
		Extract<SettingsRuntimeState, { readonly kind: 'ready' }> | undefined {
		try {
			const state = this.dependencies.settings.getSettingsState();
			return state.kind === 'ready' ? state : undefined;
		} catch {
			return undefined;
		}
	}

	private seedSequence(): void {
		const current = this.readySettings();
		this.sequence =
			current?.settings.automaticSync.lastAutomaticSync
				?.triggerSequence ?? 0;
	}

	private nextSequence(): number {
		const persisted =
			this.readySettings()?.settings.automaticSync.lastAutomaticSync
				?.triggerSequence ?? 0;
		this.sequence = Math.max(this.sequence, persisted) + 1;
		return this.sequence;
	}

	private currentInstant(): CanonicalPluginTimestamp | undefined {
		const result = validateCanonicalPluginTimestamp(
			this.dependencies.now(),
		);
		return result.ok ? result.value : undefined;
	}
}

export function mapSyncAllResultToStatus(
	result: CompletedSyncAllResult,
	origin: AutomaticSyncOrigin,
	triggerSequence: number,
	observedAt: CanonicalPluginTimestamp,
	now: CanonicalPluginTimestamp | undefined,
): AutomaticSyncResultStatus | undefined {
	if (result.kind === 'empty')
		return {
			observedAt,
			triggerSequence,
			trigger: origin,
			result: 'empty',
			updatedCount: 0,
			unchangedCount: 0,
			failedCount: 0,
			skippedCount: 0,
			conditions: [],
		};
	if (result.kind === 'failed')
		return {
			observedAt,
			triggerSequence,
			trigger: origin,
			result: 'failed',
			updatedCount: 0,
			unchangedCount: 0,
			failedCount: 0,
			skippedCount: 0,
			stop: { kind: 'run-failure', reason: result.reason },
			conditions: [],
		};

	const updatedCount = result.outcomes.filter(
		(outcome) => outcome.result.kind === 'updated',
	).length;
	const unchangedCount = result.outcomes.filter(
		(outcome) => outcome.result.kind === 'unchanged',
	).length;
	const failedOutcomes = result.outcomes.filter(
		(outcome) => outcome.result.kind === 'failed',
	);
	const failedCount = failedOutcomes.length;
	const skippedOutcomes = result.outcomes.filter(
		(outcome) => outcome.result.kind === 'skipped',
	).length;
	const policies = result.outcomes.flatMap((outcome) =>
		outcome.providerObservation?.policyValid === true
			? [outcome.providerObservation.policy]
			: [],
	);
	const providerPolicyBlocked = result.outcomes.some(
		(outcome) => outcome.providerPolicyBlocked === true,
	);
	const allPeopleSkippedByPolicy =
		result.outcomes.length > 0 &&
		result.outcomes.every(
			(outcome) =>
				outcome.result.kind === 'skipped' &&
				outcome.providerObservation?.requestAttempted !== true,
		);
	const hasRateLimit =
		result.outcomes.some(
			(outcome) => outcome.providerWideStop === 'rate-limit',
		) ||
		result.outcomes.some(
			(outcome) =>
				outcome.providerObservation?.requestAttempted === true &&
				outcome.providerObservation.policyValid === true &&
				outcome.providerObservation.policy.rateLimitNotBefore !==
					undefined &&
				compareCanonicalTimestamps(
					outcome.providerObservation.policy.rateLimitNotBefore,
					outcome.providerObservation.observedAt,
				) > 0,
		);
	const hasIncompatibility = result.outcomes.some(
		(outcome) => outcome.providerWideStop === 'incompatibility',
	);
	const hasPersonFailure = failedOutcomes.some(
		(outcome) =>
			outcome.providerWideStop !== 'rate-limit' &&
			outcome.providerWideStop !== 'incompatibility',
	);
	const conditions: AutomaticSyncCondition[] = [];
	if (hasPersonFailure) conditions.push('person-failure');
	if (hasRateLimit) conditions.push('provider-rate-limit');
	if (hasIncompatibility) conditions.push('provider-incompatibility');
	if (result.stop?.kind === 'settings-recovery')
		conditions.push('settings-recovery');

	let stop = mapStop(result.stop);
	if (
		(providerPolicyBlocked || allPeopleSkippedByPolicy) &&
		stop === undefined
	)
		stop = { kind: 'provider-policy', skippedCount: 0 };
	const providerStop = result.outcomes.find(
		(outcome) =>
			outcome.providerWideStop === 'rate-limit' ||
			outcome.providerWideStop === 'incompatibility',
	);
	if (
		providerStop &&
		(stop === undefined ||
			stop.kind === 'provider-policy' ||
			stop.kind === 'provider-rate-limit' ||
			stop.kind === 'provider-incompatibility')
	) {
		const kind =
			providerStop.providerWideStop === 'rate-limit'
				? 'provider-rate-limit'
				: 'provider-incompatibility';
		const skippedCount =
			stop?.kind === 'provider-policy' ||
			stop?.kind === 'provider-rate-limit' ||
			stop?.kind === 'provider-incompatibility'
				? stop.skippedCount
				: 0;
		stop = { kind, skippedCount };
	}
	if (
		hasRateLimit &&
		(stop === undefined || stop.kind === 'provider-policy')
	) {
		stop = {
			kind: 'provider-rate-limit',
			skippedCount:
				stop?.kind === 'provider-policy' ? stop.skippedCount : 0,
		};
	}
	if (
		stop &&
		'kind' in stop &&
		stop.kind.startsWith('provider') &&
		(stop.kind !== 'provider-incompatibility' ||
			conditions.includes('provider-rate-limit'))
	) {
		const nextPermittedAt = latestFutureBoundary(policies, now);
		if (nextPermittedAt !== undefined) stop = { ...stop, nextPermittedAt };
	}

	const providerSkippedCount =
		stop !== undefined &&
		(stop.kind === 'provider-policy' ||
			stop.kind === 'provider-rate-limit' ||
			stop.kind === 'provider-incompatibility')
			? (stop.skippedCount ?? 0)
			: 0;
	const skippedCount = skippedOutcomes + providerSkippedCount;
	const unattemptedCount =
		stop?.kind === 'settings-recovery' || stop?.kind === 'run-failure'
			? stop.unattemptedCount
			: 0;
	const successfulCount = updatedCount + unchangedCount;
	const hasRunStop =
		stop?.kind === 'settings-recovery' || stop?.kind === 'run-failure';
	const runResult: AutomaticSyncResultStatus['result'] =
		successfulCount > 0 && (failedCount > 0 || hasRunStop)
			? 'partial'
			: failedCount > 0 || hasRunStop
				? 'failed'
				: updatedCount > 0
					? 'updated'
					: unchangedCount > 0
						? 'unchanged'
						: 'skipped';
	return {
		observedAt,
		triggerSequence,
		trigger: origin,
		result: runResult,
		updatedCount,
		unchangedCount,
		failedCount,
		skippedCount,
		unattemptedCount,
		...(stop === undefined ? {} : { stop }),
		conditions,
	};
}

function mapStop(
	stop: SyncAllStop | undefined,
): AutomaticSyncResultStatus['stop'] {
	if (!stop) return undefined;
	switch (stop.kind) {
		case 'provider-policy':
			return { kind: 'provider-policy', skippedCount: stop.skipped };
		case 'provider-rate-limit':
			return { kind: 'provider-rate-limit', skippedCount: stop.skipped };
		case 'provider-incompatibility':
			return {
				kind: 'provider-incompatibility',
				skippedCount: stop.skipped,
			};
		case 'settings-recovery':
			return {
				kind: 'settings-recovery',
				unattemptedCount: stop.unattempted,
			};
		case 'run-failure':
			return {
				kind: 'run-failure',
				reason: stop.reason,
				unattemptedCount: stop.unattempted,
			};
	}
}

function latestFutureBoundary(
	policies: readonly Readonly<{
		rateLimitNotBefore?: string;
		pollNotBefore?: string;
	}>[],
	now: CanonicalPluginTimestamp | undefined,
): string | undefined {
	if (!now) return undefined;
	const boundaries = policies
		.flatMap((policy) => [policy.rateLimitNotBefore, policy.pollNotBefore])
		.filter(
			(boundary): boundary is string =>
				boundary !== undefined && boundary > now,
		);
	return boundaries.sort().at(-1);
}

function resolvedConditions(
	result: CompletedSyncAllResult,
	status: AutomaticSyncResultStatus,
): readonly AutomaticSyncCondition[] {
	const resolved: AutomaticSyncCondition[] = ['settings-recovery'];
	if (
		result.kind === 'empty' ||
		(result.kind === 'completed' &&
			result.stop === undefined &&
			result.outcomes.length > 0 &&
			result.outcomes.every(
				(outcome) =>
					outcome.result.kind === 'updated' ||
					outcome.result.kind === 'unchanged',
			))
	)
		resolved.push('person-failure');
	if (result.kind === 'completed')
		resolved.push(
			...resolvedProviderConditions(result.outcomes).filter(
				(condition) => !status.conditions.includes(condition),
			),
		);
	return resolved;
}

function isEnabled(
	state: Extract<SettingsRuntimeState, { readonly kind: 'ready' }>,
	origin: AutomaticSyncOrigin,
): boolean {
	return origin === 'startup'
		? state.settings.automaticSync.syncOnStartup
		: state.settings.automaticSync.periodicSyncEnabled;
}
