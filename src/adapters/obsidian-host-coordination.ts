import type { ApplicationMutationGuard } from '../application/mutation-guard';
import type { GitHubPolicyObservation } from '../application/github-identity';
import type { DevRadarSettingsV4 } from '../domain/settings';
import { createApplicationMutationGuard } from '../application/mutation-guard';

const HOST_COORDINATION_KEY = Symbol.for(
	'ferdihs.devradar.host-coordination.v1',
);

export type PendingProviderPolicy = {
	readonly rateLimitNotBefore?: string;
	readonly person?: Readonly<{
		githubAccountId: string;
		pollNotBefore: string;
	}>;
};

export type ObsidianHostCoordination = {
	readonly mutationGuard: ApplicationMutationGuard;
	nextLifecycleId: number;
	activeLifecycleId?: number;
	pendingProviderPolicy?: PendingProviderPolicy;
};

export type LifecycleToken = Readonly<{
	id: number;
	isCurrent: () => boolean;
	invalidate: () => void;
}>;

export function getObsidianHostCoordination(
	host: object,
): ObsidianHostCoordination {
	const hostRecord = host as Record<PropertyKey, unknown>;
	const existing = hostRecord[HOST_COORDINATION_KEY];
	if (isHostCoordination(existing)) {
		ensureGuardIdleSubscription(existing.mutationGuard);
		return existing;
	}
	if (existing !== undefined)
		throw new Error('DevRadar host coordination state is invalid');

	const coordination: ObsidianHostCoordination = {
		mutationGuard: createApplicationMutationGuard(),
		nextLifecycleId: 0,
	};
	Object.defineProperty(host, HOST_COORDINATION_KEY, {
		value: coordination,
		configurable: false,
		enumerable: false,
		writable: false,
	});
	return coordination;
}

function ensureGuardIdleSubscription(guard: ApplicationMutationGuard): void {
	const compatible = guard as unknown as {
		run: ApplicationMutationGuard['run'];
		tryRun: ApplicationMutationGuard['tryRun'];
		onIdle?: ApplicationMutationGuard['onIdle'];
	};
	if (typeof compatible.onIdle === 'function') return;
	compatible.onIdle = (callback) => {
		let subscribed = true;
		const checkAfterBarrier = (): void => {
			if (!subscribed) return;
			void compatible
				.run(async () => undefined)
				.then(() => {
					if (!subscribed) return;
					void compatible
						.tryRun(async () => {
							if (!subscribed) return;
							subscribed = false;
							try {
								callback();
							} catch {
								// Observers cannot reject the host mutation tail.
							}
						})
						.then((result) => {
							if (result.kind === 'busy') checkAfterBarrier();
						})
						.catch(() => undefined);
				})
				.catch(() => undefined);
		};
		checkAfterBarrier();
		return () => {
			subscribed = false;
		};
	};
}

export function beginHostLifecycle(
	coordination: ObsidianHostCoordination,
): LifecycleToken {
	const id = coordination.nextLifecycleId + 1;
	coordination.nextLifecycleId = id;
	coordination.activeLifecycleId = id;
	return {
		id,
		isCurrent: () => coordination.activeLifecycleId === id,
		invalidate: () => {
			if (coordination.activeLifecycleId === id)
				coordination.activeLifecycleId = undefined;
		},
	};
}

export function retainPendingProviderPolicy(
	coordination: ObsidianHostCoordination,
	githubAccountId: string | undefined,
	policy: GitHubPolicyObservation,
	nowMilliseconds = Date.now(),
): void {
	const current = coordination.pendingProviderPolicy;
	const rateLimitNotBefore = laterBoundary(
		current?.rateLimitNotBefore,
		policy.rateLimitNotBefore,
		nowMilliseconds,
	);
	let person = current?.person;
	if (
		githubAccountId !== undefined &&
		policy.pollNotBefore !== undefined &&
		isFutureCanonicalBoundary(policy.pollNotBefore, nowMilliseconds) &&
		(person === undefined || person.githubAccountId === githubAccountId)
	) {
		const pollNotBefore = laterBoundary(
			person?.pollNotBefore,
			policy.pollNotBefore,
			nowMilliseconds,
		);
		if (pollNotBefore !== undefined)
			person = { githubAccountId, pollNotBefore };
	}

	if (rateLimitNotBefore === undefined && person === undefined) return;
	coordination.pendingProviderPolicy = {
		...(rateLimitNotBefore === undefined ? {} : { rateLimitNotBefore }),
		...(person === undefined ? {} : { person }),
	};
}

export function hasPendingProviderPolicy(
	coordination: ObsidianHostCoordination,
	nowMilliseconds = Date.now(),
	githubAccountId?: string,
): boolean {
	const current = coordination.pendingProviderPolicy;
	if (!current) return false;
	const rateLimitNotBefore = futureBoundary(
		current.rateLimitNotBefore,
		nowMilliseconds,
	);
	const pollNotBefore = futureBoundary(
		current.person?.pollNotBefore,
		nowMilliseconds,
	);
	if (rateLimitNotBefore === undefined && pollNotBefore === undefined) {
		coordination.pendingProviderPolicy = undefined;
		return false;
	}
	coordination.pendingProviderPolicy = {
		...(rateLimitNotBefore === undefined ? {} : { rateLimitNotBefore }),
		...(pollNotBefore === undefined || current.person === undefined
			? {}
			: {
					person: {
						githubAccountId: current.person.githubAccountId,
						pollNotBefore,
					},
				}),
	};
	return (
		rateLimitNotBefore !== undefined ||
		(githubAccountId === undefined && pollNotBefore !== undefined) ||
		(current.person?.githubAccountId === githubAccountId &&
			pollNotBefore !== undefined)
	);
}

export function hasPendingGlobalProviderPolicy(
	coordination: ObsidianHostCoordination,
	nowMilliseconds = Date.now(),
): boolean {
	hasPendingProviderPolicy(coordination, nowMilliseconds);
	return coordination.pendingProviderPolicy?.rateLimitNotBefore !== undefined;
}

export function mergePendingProviderPolicy(
	coordination: ObsidianHostCoordination,
	settings: DevRadarSettingsV4,
	nowMilliseconds = Date.now(),
): DevRadarSettingsV4 | undefined {
	if (!hasPendingProviderPolicy(coordination, nowMilliseconds))
		return undefined;
	const pending = coordination.pendingProviderPolicy;
	if (!pending) return undefined;
	let candidate = settings;
	const rateLimitNotBefore = laterBoundary(
		settings.githubRequestPolicy?.rateLimitNotBefore,
		pending.rateLimitNotBefore,
		nowMilliseconds,
	);
	if (
		rateLimitNotBefore !== settings.githubRequestPolicy?.rateLimitNotBefore
	) {
		candidate = {
			...candidate,
			githubRequestPolicy: {
				...(candidate.githubRequestPolicy ?? {}),
				...(rateLimitNotBefore === undefined
					? {}
					: { rateLimitNotBefore }),
			},
		};
	}
	if (pending.person) {
		const personIndex = candidate.followedPeople.findIndex(
			(person) =>
				person.githubAccountId === pending.person?.githubAccountId,
		);
		const person = candidate.followedPeople[personIndex];
		if (person) {
			const pollNotBefore = laterBoundary(
				person.syncState.github.pollNotBefore,
				pending.person.pollNotBefore,
				nowMilliseconds,
			);
			if (pollNotBefore !== person.syncState.github.pollNotBefore) {
				const followedPeople = [...candidate.followedPeople];
				followedPeople[personIndex] = {
					...person,
					syncState: {
						...person.syncState,
						github: {
							...(pollNotBefore === undefined
								? {}
								: { pollNotBefore }),
						},
					},
				};
				candidate = { ...candidate, followedPeople };
			}
		}
	}
	return candidate === settings ? undefined : candidate;
}

export function clearPersistedProviderPolicy(
	coordination: ObsidianHostCoordination,
	settings: DevRadarSettingsV4,
	nowMilliseconds = Date.now(),
): void {
	const pending = coordination.pendingProviderPolicy;
	if (!pending) return;
	const rateLimitNotBefore = futureBoundary(
		pending.rateLimitNotBefore,
		nowMilliseconds,
	);
	const persistedRateLimit = settings.githubRequestPolicy?.rateLimitNotBefore;
	const keepRateLimit =
		rateLimitNotBefore !== undefined &&
		(persistedRateLimit === undefined ||
			persistedRateLimit < rateLimitNotBefore);
	const person = pending.person;
	const pollNotBefore = futureBoundary(
		person?.pollNotBefore,
		nowMilliseconds,
	);
	const persistedPerson = settings.followedPeople.find(
		(candidate) => candidate.githubAccountId === person?.githubAccountId,
	);
	const persistedPoll = persistedPerson?.syncState.github.pollNotBefore;
	const keepPerson =
		pollNotBefore !== undefined &&
		persistedPerson !== undefined &&
		(persistedPoll === undefined || persistedPoll < pollNotBefore);
	coordination.pendingProviderPolicy =
		!keepRateLimit && !keepPerson
			? undefined
			: {
					...(keepRateLimit ? { rateLimitNotBefore } : {}),
					...(keepPerson && person
						? {
								person: {
									githubAccountId: person.githubAccountId,
									pollNotBefore,
								},
							}
						: {}),
				};
}

function laterBoundary(
	first: string | undefined,
	second: string | undefined,
	nowMilliseconds: number,
): string | undefined {
	const candidates = [first, second].filter(
		(value): value is string =>
			value !== undefined &&
			isFutureCanonicalBoundary(value, nowMilliseconds),
	);
	candidates.sort((left, right) => Date.parse(left) - Date.parse(right));
	return candidates.at(-1);
}

function futureBoundary(
	value: string | undefined,
	nowMilliseconds: number,
): string | undefined {
	return value !== undefined &&
		isFutureCanonicalBoundary(value, nowMilliseconds)
		? value
		: undefined;
}

function isFutureCanonicalBoundary(
	value: string,
	nowMilliseconds: number,
): boolean {
	const instant = Date.parse(value);
	return (
		Number.isFinite(instant) &&
		new Date(instant).toISOString() === value &&
		instant > nowMilliseconds
	);
}

function isHostCoordination(value: unknown): value is ObsidianHostCoordination {
	if (!value || typeof value !== 'object') return false;
	const candidate = value as Partial<ObsidianHostCoordination>;
	return (
		candidate.mutationGuard !== undefined &&
		typeof candidate.mutationGuard.run === 'function' &&
		typeof candidate.mutationGuard.tryRun === 'function' &&
		typeof candidate.nextLifecycleId === 'number'
	);
}
