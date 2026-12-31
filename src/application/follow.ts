import {
	associatePersonNote,
	parsePersonNote,
	type PersonIdentity,
} from '../domain/person-note';
import {
	canonicalizeDraftNotePath,
	createEmptyPersonSyncState,
	validateCanonicalPluginTimestamp,
	type DevRadarSettingsV4,
	type FollowedPersonV1,
} from '../domain/settings';
import {
	isCanonicalGitHubUsername,
	isCanonicalPositiveDecimalString,
} from '../domain/primitives';

import type {
	GitHubIdentity,
	GitHubIdentityRequest,
	GitHubIdentityResult,
	GitHubPolicyObservation,
} from './github-identity';
import type { ApplicationMutationGuard } from './mutation-guard';
import type {
	AssociationTransform,
	NotePersistence,
	NotePreparationResult,
} from './note-persistence';
import type {
	SettingsAuthority,
	SettingsRuntimeState,
	SettingsSaveResult,
} from './settings';

export type FollowTrackingStartDraft =
	| { readonly mode: 'now' }
	| { readonly mode: 'available-recent' }
	| { readonly mode: 'from-date'; readonly at: string };

export type FollowDraft = {
	readonly username: string;
	readonly notePath: string;
	readonly trackingStart: FollowTrackingStartDraft;
};

export type FollowFailureReason =
	| 'invalid-input'
	| 'interrupted'
	| 'settings-not-ready'
	| 'identity'
	| 'duplicate'
	| 'note'
	| 'persistence'
	| 'internal';

export type FollowResult =
	| {
			readonly kind: 'followed';
			readonly identity: GitHubIdentity;
			readonly noteDisposition: 'created' | 'initialized' | 'reused';
	  }
	| { readonly kind: 'skipped'; readonly reason: 'provider-policy' }
	| { readonly kind: 'failed'; readonly reason: FollowFailureReason };

type FollowDependencies = {
	readonly settings: Pick<
		SettingsAuthority,
		'getSettingsState' | 'saveCandidateWithinMutation'
	>;
	readonly github: {
		readonly resolveIdentity: (
			input: GitHubIdentityRequest,
		) => Promise<GitHubIdentityResult>;
	};
	readonly notes: Pick<NotePersistence, 'prepareAssociation'>;
	readonly mutationGuard: ApplicationMutationGuard;
	readonly lifecycle?: Readonly<{ isCurrent: () => boolean }>;
	readonly now: () => string;
	readonly hasPendingGlobalProviderPolicy?: () => boolean;
	readonly retainGlobalProviderPolicy?: (notBefore: string) => void;
	readonly onPersistedGlobalProviderPolicy?: (
		settings: DevRadarSettingsV4,
	) => void;
};

type PreparedDraft = {
	readonly username: string;
	readonly notePath: string;
	readonly trackingStart: FollowTrackingStartDraft;
};

type PolicyMerge = {
	readonly settings: DevRadarSettingsV4;
	readonly material: boolean;
};

const failed = (reason: FollowFailureReason): FollowResult => ({
	kind: 'failed',
	reason,
});

export class FollowApplication {
	private pending = 0;

	constructor(private readonly dependencies: FollowDependencies) {}

	isPending(): boolean {
		return this.pending > 0;
	}

	async follow(draft: FollowDraft): Promise<FollowResult> {
		this.pending += 1;
		try {
			return await this.dependencies.mutationGuard.run(() =>
				this.execute(draft),
			);
		} catch {
			return failed('internal');
		} finally {
			this.pending -= 1;
		}
	}

	private async execute(draft: FollowDraft): Promise<FollowResult> {
		if (!this.isLifecycleCurrent()) return failed('interrupted');
		const state = this.dependencies.settings.getSettingsState();
		if (state.kind !== 'ready') return failed('settings-not-ready');

		const currentInstant = this.currentInstant();
		if (!currentInstant) return failed('internal');
		const prepared = prepareDraft(draft, currentInstant);
		if (!prepared.ok) return failed('invalid-input');
		if (isBlockedByPolicy(state, currentInstant))
			return { kind: 'skipped', reason: 'provider-policy' };
		if (this.dependencies.hasPendingGlobalProviderPolicy?.())
			return { kind: 'skipped', reason: 'provider-policy' };

		let identityResult: GitHubIdentityResult;
		try {
			identityResult = await this.dependencies.github.resolveIdentity({
				username: prepared.value.username,
				globalPolicy: state.settings.githubRequestPolicy,
				isLifecycleCurrent: () => this.isLifecycleCurrent(),
			});
		} catch {
			if (!this.isLifecycleCurrent()) return failed('interrupted');
			return failed('internal');
		}

		const policy = mergePolicy(state.settings, identityResult.policy);
		if (!this.isLifecycleCurrent()) return this.interruptWithPolicy(policy);
		if (identityResult.kind === 'interrupted')
			return this.interruptWithPolicy(policy);
		if (identityResult.kind === 'no-request')
			return { kind: 'skipped', reason: 'provider-policy' };

		if (identityResult.kind !== 'success')
			return this.finishPreAssociationFailure(policy, 'identity');

		const identity = identityResult.data;
		if (
			!isCanonicalGitHubUsername(identity.username) ||
			!isCanonicalPositiveDecimalString(identity.githubAccountId)
		)
			return this.finishPreAssociationFailure(policy, 'identity');

		const duplicate = hasDuplicateAssociation(
			state.settings.followedPeople,
			identity,
			prepared.value.notePath,
		);
		if (duplicate)
			return this.finishPreAssociationFailure(policy, 'duplicate');

		const personIdentity: PersonIdentity = {
			username: identity.username,
			githubId: identity.githubAccountId,
		};
		let noteResult: NotePreparationResult;
		try {
			noteResult = await this.dependencies.notes.prepareAssociation(
				prepared.value.notePath,
				personIdentity,
				associationTransform(personIdentity),
				() => this.isLifecycleCurrent(),
			);
		} catch {
			if (!this.isLifecycleCurrent())
				return this.interruptWithPolicy(policy);
			return this.finishPreAssociationFailure(policy, 'internal');
		}
		if (noteResult.kind === 'interrupted' || !this.isLifecycleCurrent())
			return this.interruptWithPolicy(policy);
		if (noteResult.kind === 'failed')
			return this.finishPreAssociationFailure(policy, 'note');

		const commitInstant = this.currentInstant();
		if (!commitInstant)
			return this.finishPreAssociationFailure(policy, 'internal');
		const candidate = addAssociation(
			policy.settings,
			identity,
			prepared.value,
			commitInstant,
		);

		const saveResult = await this.saveCandidate(candidate);
		if (saveResult.kind !== 'saved') {
			this.retainGlobalProviderPolicy(policy);
			return failed('persistence');
		}
		return {
			kind: 'followed',
			identity: {
				username: identity.username,
				githubAccountId: identity.githubAccountId,
			},
			noteDisposition: noteResult.kind,
		};
	}

	private isLifecycleCurrent(): boolean {
		return this.dependencies.lifecycle?.isCurrent() ?? true;
	}

	private async interruptWithPolicy(
		policy: PolicyMerge,
	): Promise<FollowResult> {
		this.retainGlobalProviderPolicy(policy);
		await this.persistLateGlobalProviderPolicy(
			policy.material
				? policy.settings.githubRequestPolicy?.rateLimitNotBefore
				: undefined,
		);
		return failed('interrupted');
	}

	private async persistLateGlobalProviderPolicy(
		observedBoundary: string | undefined,
	): Promise<void> {
		if (observedBoundary === undefined) return;
		const validated = validateCanonicalPluginTimestamp(observedBoundary);
		if (!validated.ok) return;
		try {
			const runtime = this.dependencies.settings.getSettingsState();
			if (runtime.kind !== 'ready') return;
			const currentBoundary =
				runtime.settings.githubRequestPolicy?.rateLimitNotBefore;
			if (
				currentBoundary !== undefined &&
				currentBoundary >= validated.value
			) {
				this.dependencies.onPersistedGlobalProviderPolicy?.(
					runtime.settings,
				);
				return;
			}
			const candidate: DevRadarSettingsV4 = {
				...runtime.settings,
				githubRequestPolicy: {
					...(runtime.settings.githubRequestPolicy ?? {}),
					rateLimitNotBefore: validated.value,
				},
			};
			const saved =
				await this.dependencies.settings.saveCandidateWithinMutation(
					candidate,
				);
			if (saved.kind !== 'saved') return;
			this.dependencies.onPersistedGlobalProviderPolicy?.(saved.settings);
		} catch {
			// The pending policy was retained before this best-effort save.
		}
	}

	private async finishPreAssociationFailure(
		policy: PolicyMerge,
		reason: FollowFailureReason,
	): Promise<FollowResult> {
		if (!policy.material) return failed(reason);
		const saved =
			(await this.saveCandidate(policy.settings)).kind === 'saved';
		if (!saved) this.retainGlobalProviderPolicy(policy);
		return saved ? failed(reason) : failed('persistence');
	}

	private retainGlobalProviderPolicy(policy: PolicyMerge): void {
		const notBefore =
			policy.settings.githubRequestPolicy?.rateLimitNotBefore;
		if (!policy.material || notBefore === undefined) return;
		try {
			this.dependencies.retainGlobalProviderPolicy?.(notBefore);
		} catch {
			// Keep the Follow result if host coordination is unavailable.
		}
	}

	private async saveCandidate(
		candidate: DevRadarSettingsV4,
	): Promise<SettingsSaveResult> {
		try {
			return await this.dependencies.settings.saveCandidateWithinMutation(
				candidate,
			);
		} catch {
			return { kind: 'internal-failure' };
		}
	}

	private currentInstant(): string | undefined {
		const result = validateCanonicalPluginTimestamp(
			this.dependencies.now(),
		);
		return result.ok ? result.value : undefined;
	}
}

function prepareDraft(
	draft: FollowDraft,
	currentInstant: string,
):
	| { readonly ok: true; readonly value: PreparedDraft }
	| { readonly ok: false } {
	if (!draft || typeof draft !== 'object') return { ok: false };
	if (!isCanonicalGitHubUsername(draft.username)) return { ok: false };
	const notePath = canonicalizeDraftNotePath(draft.notePath);
	if (!notePath.ok) return { ok: false };
	const trackingStart = draft.trackingStart;
	if (!trackingStart || typeof trackingStart !== 'object')
		return { ok: false };
	if (
		trackingStart.mode === 'available-recent' ||
		trackingStart.mode === 'now'
	)
		return {
			ok: true,
			value: {
				username: draft.username,
				notePath: notePath.value,
				trackingStart,
			},
		};
	if (trackingStart.mode !== 'from-date') return { ok: false };
	const at = validateCanonicalPluginTimestamp(trackingStart.at);
	if (!at.ok || at.value > currentInstant) return { ok: false };
	return {
		ok: true,
		value: {
			username: draft.username,
			notePath: notePath.value,
			trackingStart: { mode: 'from-date', at: at.value },
		},
	};
}

function isBlockedByPolicy(
	state: Extract<SettingsRuntimeState, { readonly kind: 'ready' }>,
	currentInstant: string,
): boolean {
	const boundary = state.settings.githubRequestPolicy?.rateLimitNotBefore;
	return boundary !== undefined && boundary > currentInstant;
}

function hasDuplicateAssociation(
	followedPeople: readonly FollowedPersonV1[],
	identity: GitHubIdentity,
	notePath: string,
): boolean {
	const username = identity.username.toLowerCase();
	const path = notePath.toLowerCase();
	return followedPeople.some(
		(person) =>
			person.username.toLowerCase() === username ||
			person.githubAccountId === identity.githubAccountId ||
			person.notePath.toLowerCase() === path,
	);
}

function mergePolicy(
	current: DevRadarSettingsV4,
	observation: GitHubPolicyObservation,
): PolicyMerge {
	const settings = cloneSettings(current);
	const currentBoundary = current.githubRequestPolicy?.rateLimitNotBefore;
	const observedBoundary = observation.rateLimitNotBefore;
	if (observedBoundary === undefined) return { settings, material: false };
	const boundary =
		currentBoundary === undefined || observedBoundary > currentBoundary
			? observedBoundary
			: currentBoundary;
	const material = boundary !== currentBoundary;
	if (material)
		return {
			settings: {
				...settings,
				githubRequestPolicy: {
					...(current.githubRequestPolicy ?? {}),
					rateLimitNotBefore: boundary,
				},
			},
			material: true,
		};
	return { settings, material };
}

function cloneSettings(current: DevRadarSettingsV4): DevRadarSettingsV4 {
	return {
		schemaVersion: 4,
		followedPeople: current.followedPeople.map((person) => ({
			...person,
			trackingStart:
				person.trackingStart.mode === 'available-recent'
					? { mode: 'available-recent' as const }
					: { ...person.trackingStart },
			syncState: {
				...person.syncState,
				seenEvents: person.syncState.seenEvents.map((event) => ({
					...event,
				})),
				github: { ...person.syncState.github },
			},
		})),
		...(current.githubRequestPolicy === undefined
			? {}
			: { githubRequestPolicy: { ...current.githubRequestPolicy } }),
		enabledActivityFamilies: [...current.enabledActivityFamilies],
		automaticSync: {
			...current.automaticSync,
			reportedUnresolvedConditions: [
				...current.automaticSync.reportedUnresolvedConditions,
			],
			...(current.automaticSync.lastAutomaticSync === undefined
				? {}
				: {
						lastAutomaticSync: {
							...current.automaticSync.lastAutomaticSync,
							conditions: [
								...current.automaticSync.lastAutomaticSync
									.conditions,
							],
							...(current.automaticSync.lastAutomaticSync.stop ===
							undefined
								? {}
								: {
										stop: {
											...current.automaticSync
												.lastAutomaticSync.stop,
										},
									}),
						},
					}),
		},
	};
}

function addAssociation(
	settings: DevRadarSettingsV4,
	identity: GitHubIdentity,
	draft: PreparedDraft,
	commitInstant: string,
): DevRadarSettingsV4 {
	const trackingStart =
		draft.trackingStart.mode === 'now'
			? { mode: 'from-now' as const, at: commitInstant }
			: draft.trackingStart.mode === 'available-recent'
				? { mode: 'available-recent' as const }
				: { mode: 'from-date' as const, at: draft.trackingStart.at };
	const person: FollowedPersonV1 = {
		username: identity.username,
		githubAccountId: identity.githubAccountId,
		notePath: draft.notePath,
		trackingStart,
		syncState: createEmptyPersonSyncState(),
	};
	settings.followedPeople.push(person);
	return settings;
}

export function associationTransform(
	identity: PersonIdentity,
): AssociationTransform {
	return (currentMarkdown) => {
		const parsed = parsePersonNote(currentMarkdown, identity);
		if (parsed.kind === 'invalid')
			return { kind: 'reject', error: parsed.error };
		if (parsed.kind === 'valid-section') return { kind: 'reuse' };
		const associated = associatePersonNote(currentMarkdown, identity, []);
		return associated.ok
			? { kind: 'initialize', markdown: associated.value.markdown }
			: { kind: 'reject', error: associated.error };
	};
}
