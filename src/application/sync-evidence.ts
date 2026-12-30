import { compareCanonicalTimestamps } from '../domain/activity';
import type { AutomaticSyncCondition } from '../domain/settings';
import type { SyncPersonExecution } from './sync-person';

export type ProviderSyncEvidence = Partial<
	Pick<SyncPersonExecution, 'providerWideStop' | 'providerObservation'>
>;

export function resolvedProviderConditions(
	evidence: readonly ProviderSyncEvidence[],
): readonly AutomaticSyncCondition[] {
	const validAttempts = evidence.filter(
		(item) =>
			item.providerObservation?.requestAttempted === true &&
			item.providerObservation.responseReceived === true &&
			item.providerObservation.policyValid === true,
	);
	if (validAttempts.length === 0) return [];
	const resolvesRateLimit =
		!evidence.some((item) => item.providerWideStop === 'rate-limit') &&
		!validAttempts.some(
			(item) =>
				item.providerObservation?.policy.rateLimitNotBefore !==
					undefined &&
				compareCanonicalTimestamps(
					item.providerObservation.policy.rateLimitNotBefore,
					item.providerObservation.observedAt,
				) > 0,
		);
	const resolvesIncompatibility = !evidence.some(
		(item) => item.providerWideStop === 'incompatibility',
	);
	return [
		...(resolvesRateLimit ? (['provider-rate-limit'] as const) : []),
		...(resolvesIncompatibility
			? (['provider-incompatibility'] as const)
			: []),
	];
}
