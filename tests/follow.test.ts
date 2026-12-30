import { describe, expect, it, vi } from 'vitest';
import { FollowApplication, type FollowDraft } from '../src/application/follow';
import {
	GitHubAdapter,
	type GitHubTransportResponse,
} from '../src/adapters/github';
import {
	clearPersistedProviderPolicy,
	getObsidianHostCoordination,
	hasPendingGlobalProviderPolicy,
	retainPendingProviderPolicy,
} from '../src/adapters/obsidian-host-coordination';
import {
	createApplicationMutationGuard,
	type ApplicationMutationGuard,
} from '../src/application/mutation-guard';
import type {
	GitHubIdentity,
	GitHubIdentityResult,
} from '../src/application/github-identity';
import type { NotePreparationResult } from '../src/application/note-persistence';
import type {
	DevRadarSettingsV4,
	FollowedPersonV1,
	PersonSyncState,
} from '../src/domain/settings';
import { createDefaultAutomaticSyncSettings } from '../src/domain/settings';
import { ACTIVITY_FAMILIES } from '../src/domain/activity';

import {
	SettingsApplication,
	type SettingsPersistence,
	type SettingsRuntimeState,
	type SettingsSaveResult,
} from '../src/application/settings';

const NOW = '2026-08-28T00:00:00.000Z';
const OBSERVED_BOUNDARY = '2026-08-28T01:00:00.000Z';

function syncState(): PersonSyncState {
	return {
		lastAttemptAt: '2026-08-27T10:00:00.000Z',
		lastSuccessfulSyncAt: '2026-08-27T11:00:00.000Z',
		seenEvents: [{ id: '100', createdAt: '2026-08-20T10:00:00.000Z' }],
		github: { pollNotBefore: '2026-08-27T12:00:00.000Z' },
	};
}

function person(
	username = 'existing',
	githubAccountId = '7',
	notePath = 'People/existing.md',
): FollowedPersonV1 {
	return {
		username,
		githubAccountId,
		notePath,
		trackingStart: {
			mode: 'from-date',
			at: '2026-08-01T00:00:00.000Z',
		},
		syncState: syncState(),
	};
}

function settings(
	followedPeople: FollowedPersonV1[] = [person()],
): DevRadarSettingsV4 {
	return {
		schemaVersion: 4,
		followedPeople,
		enabledActivityFamilies: [...ACTIVITY_FAMILIES],
		automaticSync: createDefaultAutomaticSyncSettings(),
		githubRequestPolicy: {
			rateLimitNotBefore: '2026-08-27T00:00:00.000Z',
		},
	};
}

function draft(
	trackingStart: FollowDraft['trackingStart'] = { mode: 'available-recent' },
): FollowDraft {
	return {
		username: 'octocat',
		notePath: 'People/octocat.md',
		trackingStart,
	};
}

function identity(): GitHubIdentity {
	return { username: 'octocat', githubAccountId: '42' };
}

function identitySuccess(
	policy: GitHubIdentityResult['policy'] = {},
): GitHubIdentityResult {
	return {
		kind: 'success',
		requestAttempted: true,
		data: identity(),
		policy,
	};
}

function identityFailure(
	kind: 'person-failure' | 'provider-failure',
	policy: GitHubIdentityResult['policy'] = {},
): GitHubIdentityResult {
	return {
		kind,
		requestAttempted: true,
		policy,
	};
}

function fakeSettings(
	initial: DevRadarSettingsV4,
	save: (candidate: DevRadarSettingsV4) => SettingsSaveResult = (
		candidate,
	) => ({
		kind: 'saved',
		settings: candidate,
	}),
) {
	let state: SettingsRuntimeState = { kind: 'ready', settings: initial };
	const savedCandidates: DevRadarSettingsV4[] = [];
	const saveCandidate = vi.fn(async (candidate: DevRadarSettingsV4) => {
		savedCandidates.push(candidate);
		const result = save(candidate);
		state =
			result.kind === 'saved'
				? { kind: 'ready', settings: result.settings }
				: { kind: 'recovery', diagnostic: { kind: 'write-failure' } };
		return result;
	});
	return {
		getSettingsState: () => state,
		saveCandidate,
		saveCandidateWithinMutation: saveCandidate,
		savedCandidates,
	};
}

function fakeNotes(
	outcome: 'created' | 'transform' | 'failed' | 'reused' = 'created',
	markdown = '',
) {
	let currentMarkdown = markdown;
	const prepareAssociation = vi.fn(
		async (
			_path: string,
			_identity: { username: string; githubId: string },
			transform: (
				currentMarkdown: string,
			) =>
				| { kind: 'reuse' }
				| { kind: 'initialize'; markdown: string }
				| { kind: 'reject'; error: unknown },
		): Promise<NotePreparationResult> => {
			if (outcome === 'failed')
				return { kind: 'failed', error: { kind: 'create-failure' } };
			if (outcome === 'created') return { kind: 'created' };
			if (outcome === 'reused') return { kind: 'reused' };
			const decision = transform(currentMarkdown);
			if (decision.kind === 'reject')
				return {
					kind: 'failed',
					error: {
						kind: 'transform-rejection',
						error: decision.error as never,
					},
				};
			if (decision.kind === 'initialize')
				currentMarkdown = decision.markdown;
			return {
				kind: decision.kind === 'reuse' ? 'reused' : 'initialized',
			};
		},
	);
	return { prepareAssociation, getCurrentMarkdown: () => currentMarkdown };
}

function fakeGitHub(result: GitHubIdentityResult) {
	return { resolveIdentity: vi.fn(async () => result) };
}

function followApp(
	initial: DevRadarSettingsV4,
	result: GitHubIdentityResult,
	options: {
		notes?: ReturnType<typeof fakeNotes>;
		save?: (candidate: DevRadarSettingsV4) => SettingsSaveResult;
		mutationGuard?: ApplicationMutationGuard;
		lifecycle?: Readonly<{ isCurrent: () => boolean }>;
		hasPendingGlobalProviderPolicy?: () => boolean;
		retainGlobalProviderPolicy?: (notBefore: string) => void;
		onPersistedGlobalProviderPolicy?: (
			settings: DevRadarSettingsV4,
		) => void;
	} = {},
) {
	const settingsPort = fakeSettings(initial, options.save);
	const github = fakeGitHub(result);
	const notes = options.notes ?? fakeNotes();
	const app = new FollowApplication({
		settings: settingsPort,
		github,
		notes,
		mutationGuard:
			options.mutationGuard ?? createApplicationMutationGuard(),
		lifecycle: options.lifecycle,
		now: () => NOW,
		hasPendingGlobalProviderPolicy: options.hasPendingGlobalProviderPolicy,
		retainGlobalProviderPolicy: options.retainGlobalProviderPolicy,
		onPersistedGlobalProviderPolicy:
			options.onPersistedGlobalProviderPolicy,
	});
	return { app, settingsPort, github, notes };
}

describe('FollowApplication', () => {
	it.each([
		['identity', 'saved'],
		['identity', 'write-failure'],
		['note-completion', 'saved'],
		['note-completion', 'write-failure'],
		['note-exception', 'saved'],
		['note-exception', 'write-failure'],
	] as const)(
		'persists a rate-limit boundary after unload during %s with %s persistence',
		async (unloadStage, saveKind) => {
			const initial = settings();
			const hostCoordination = getObsidianHostCoordination({});
			let current = true;
			const saves: DevRadarSettingsV4[] = [];
			const persistence: SettingsPersistence = {
				load: async () => ({
					kind: 'loaded',
					settings: initial,
					needsMigration: false,
				}),
				save: async (value) => {
					const candidate = value as DevRadarSettingsV4;
					saves.push(candidate);
					return saveKind === 'saved'
						? { kind: 'saved', settings: candidate }
						: { kind: 'write-failure' };
				},
			};
			const settingsApplication = new SettingsApplication(
				persistence,
				() => true,
				hostCoordination.mutationGuard,
			);
			await settingsApplication.load();
			const github = new GitHubAdapter({
				pluginVersion: '0.2.0-test',
				transport: async (): Promise<GitHubTransportResponse> => {
					if (unloadStage === 'identity') {
						current = false;
						return {
							status: 429,
							headers: { 'retry-after': '600' },
							json: { message: 'rate limited' },
						};
					}
					return {
						status: 200,
						headers: {
							'x-ratelimit-remaining': '0',
							'x-ratelimit-reset': String(
								(Date.parse(NOW) + 600_000) / 1000,
							),
						},
						json: {
							login: 'octocat',
							id: 42,
							type: 'User',
						},
					};
				},
				now: () => Date.parse(NOW),
			});
			const notes = fakeNotes();
			if (unloadStage !== 'identity')
				notes.prepareAssociation.mockImplementation(async () => {
					current = false;
					if (unloadStage === 'note-exception')
						throw new Error('note preparation ended after unload');
					return { kind: 'created' };
				});
			const app = new FollowApplication({
				settings: settingsApplication,
				github,
				notes,
				mutationGuard: hostCoordination.mutationGuard,
				lifecycle: { isCurrent: () => current },
				now: () => NOW,
				retainGlobalProviderPolicy: (notBefore) =>
					retainPendingProviderPolicy(
						hostCoordination,
						undefined,
						{ rateLimitNotBefore: notBefore },
						Date.parse(NOW),
					),
				onPersistedGlobalProviderPolicy: (saved) =>
					clearPersistedProviderPolicy(
						hostCoordination,
						saved,
						Date.parse(NOW),
					),
			});

			await expect(app.follow(draft())).resolves.toEqual({
				kind: 'failed',
				reason: 'interrupted',
			});
			expect(notes.prepareAssociation).toHaveBeenCalledTimes(
				unloadStage === 'identity' ? 0 : 1,
			);
			expect(saves).toHaveLength(1);
			expect(saves[0]?.followedPeople).toEqual(initial.followedPeople);
			const boundary = new Date(Date.parse(NOW) + 600_000).toISOString();
			expect(saves[0]?.githubRequestPolicy?.rateLimitNotBefore).toBe(
				boundary,
			);
			expect(
				hasPendingGlobalProviderPolicy(
					hostCoordination,
					Date.parse(NOW),
				),
			).toBe(saveKind === 'write-failure');
		},
	);

	it('stops after identity returns following lifecycle invalidation', async () => {
		let current = true;
		const view = followApp(settings(), identitySuccess(), {
			lifecycle: { isCurrent: () => current },
		});
		view.github.resolveIdentity.mockImplementation(async () => {
			current = false;
			return identitySuccess();
		});

		await expect(view.app.follow(draft())).resolves.toEqual({
			kind: 'failed',
			reason: 'interrupted',
		});
		expect(view.notes.prepareAssociation).not.toHaveBeenCalled();
		expect(view.settingsPort.saveCandidate).not.toHaveBeenCalled();
	});

	it('does not save Follow settings when lifecycle ends during note preparation', async () => {
		let current = true;
		const notes = fakeNotes();
		notes.prepareAssociation.mockImplementation(async () => {
			current = false;
			return { kind: 'created' };
		});
		const view = followApp(settings(), identitySuccess(), {
			notes,
			lifecycle: { isCurrent: () => current },
		});

		await expect(view.app.follow(draft())).resolves.toEqual({
			kind: 'failed',
			reason: 'interrupted',
		});
		expect(notes.prepareAssociation).toHaveBeenCalledOnce();
		expect(view.settingsPort.saveCandidate).not.toHaveBeenCalled();
	});

	it('persists a complete candidate and activates only after saving', async () => {
		const base = settings();
		const initial = {
			...base,
			automaticSync: {
				...base.automaticSync,
				syncOnStartup: true,
				periodicSyncIntervalMinutes: 240 as const,
				reportedUnresolvedConditions: ['person-failure' as const],
			},
		};
		const view = followApp(
			initial,
			identitySuccess({ rateLimitNotBefore: OBSERVED_BOUNDARY }),
		);

		const result = await view.app.follow(draft({ mode: 'now' }));

		expect(result).toEqual({
			kind: 'followed',
			identity: {
				username: 'octocat',
				githubAccountId: '42',
			},
			noteDisposition: 'created',
		});
		expect(view.settingsPort.saveCandidate).toHaveBeenCalledTimes(1);
		const candidate = view.settingsPort.savedCandidates[0];
		expect(candidate?.githubRequestPolicy).toEqual({
			rateLimitNotBefore: OBSERVED_BOUNDARY,
		});
		expect(candidate?.followedPeople).toHaveLength(2);
		expect(candidate?.automaticSync).toEqual(initial.automaticSync);
		expect(candidate?.followedPeople.at(-1)?.trackingStart).toEqual({
			mode: 'from-now',
			at: NOW,
		});
		expect(candidate?.followedPeople[0]).not.toBe(
			initial.followedPeople[0],
		);
		expect(candidate?.followedPeople[0]?.syncState).toEqual(
			initial.followedPeople[0]?.syncState,
		);
		expect(candidate?.followedPeople[0]?.syncState).not.toBe(
			initial.followedPeople[0]?.syncState,
		);
	});

	it('serializes Follow with a settings recovery reload', async () => {
		const initial = settings();
		let loadCount = 0;
		let releaseIdentity!: () => void;
		const identityBlocked = new Promise<void>((resolve) => {
			releaseIdentity = resolve;
		});
		const persistence: SettingsPersistence = {
			load: async () => {
				loadCount += 1;
				return {
					kind: 'loaded',
					settings: initial,
					needsMigration: false,
				};
			},
			save: async (value) => ({
				kind: 'saved',
				settings: value as DevRadarSettingsV4,
			}),
		};
		const guard = createApplicationMutationGuard();
		const settingsApplication = new SettingsApplication(
			persistence,
			() => true,
			guard,
		);
		await settingsApplication.load();
		const github = {
			resolveIdentity: vi.fn(async () => {
				await identityBlocked;
				return identitySuccess();
			}),
		};
		const app = new FollowApplication({
			settings: settingsApplication,
			github,
			notes: fakeNotes(),
			mutationGuard: guard,
			now: () => NOW,
		});

		const follow = app.follow(draft());
		const retry = settingsApplication.retrySettingsLoad();
		await Promise.resolve();
		expect(loadCount).toBe(1);

		releaseIdentity();
		const [followResult] = await Promise.all([follow, retry]);

		expect(followResult.kind).toBe('followed');
		expect(loadCount).toBe(2);
	});

	it('persists policy only after a duplicate association', async () => {
		const initial = settings([person('octocat', '42', 'People/old.md')]);
		const view = followApp(
			initial,
			identitySuccess({ rateLimitNotBefore: OBSERVED_BOUNDARY }),
		);

		const result = await view.app.follow(draft());

		expect(result).toEqual({ kind: 'failed', reason: 'duplicate' });
		expect(view.notes.prepareAssociation).not.toHaveBeenCalled();
		expect(view.settingsPort.savedCandidates).toHaveLength(1);
		expect(view.settingsPort.savedCandidates[0]?.followedPeople).toEqual(
			initial.followedPeople,
		);
		expect(
			view.settingsPort.savedCandidates[0]?.githubRequestPolicy,
		).toEqual({
			rateLimitNotBefore: OBSERVED_BOUNDARY,
		});
	});

	it.each([
		['account ID', person('other', '42', 'People/other.md')],
		['note path', person('other', '7', 'People/octocat.md')],
	] as const)(
		'rejects duplicate %s before note preparation',
		async (_kind, existing) => {
			const view = followApp(settings([existing]), identitySuccess());

			const result = await view.app.follow(draft());

			expect(result).toEqual({ kind: 'failed', reason: 'duplicate' });
			expect(view.notes.prepareAssociation).not.toHaveBeenCalled();
			expect(view.settingsPort.saveCandidate).not.toHaveBeenCalled();
		},
	);

	it('persists policy only after note preparation fails', async () => {
		const notes = fakeNotes('failed');
		const view = followApp(
			settings(),
			identitySuccess({ rateLimitNotBefore: OBSERVED_BOUNDARY }),
			{ notes },
		);

		const result = await view.app.follow(draft());

		expect(result).toEqual({ kind: 'failed', reason: 'note' });
		expect(view.settingsPort.savedCandidates).toHaveLength(1);
		expect(view.settingsPort.savedCandidates[0]?.followedPeople).toEqual(
			settings().followedPeople,
		);
	});

	it.each(['person-failure', 'provider-failure'] as const)(
		'persists policy before returning a failed identity result (%s)',
		async (kind) => {
			const view = followApp(
				settings(),
				identityFailure(kind, {
					rateLimitNotBefore: OBSERVED_BOUNDARY,
				}),
			);

			const result = await view.app.follow(draft());

			expect(result).toEqual({ kind: 'failed', reason: 'identity' });
			expect(view.settingsPort.savedCandidates).toHaveLength(1);
			expect(
				view.settingsPort.savedCandidates[0]?.followedPeople,
			).toEqual(settings().followedPeople);
			expect(view.notes.prepareAssociation).not.toHaveBeenCalled();
		},
	);

	it('gives policy-only persistence failure precedence for failed identity', async () => {
		const retainGlobalProviderPolicy = vi.fn();
		const view = followApp(
			settings(),
			identityFailure('person-failure', {
				rateLimitNotBefore: OBSERVED_BOUNDARY,
			}),
			{
				save: () => ({ kind: 'write-failure' }),
				retainGlobalProviderPolicy,
			},
		);

		const result = await view.app.follow(draft());

		expect(result).toEqual({ kind: 'failed', reason: 'persistence' });
		expect(view.settingsPort.getSettingsState().kind).toBe('recovery');
		expect(view.notes.prepareAssociation).not.toHaveBeenCalled();
		expect(retainGlobalProviderPolicy).toHaveBeenCalledWith(
			OBSERVED_BOUNDARY,
		);
	});

	it('does not request GitHub again while settings recovery is active', async () => {
		const view = followApp(
			settings(),
			identityFailure('person-failure', {
				rateLimitNotBefore: OBSERVED_BOUNDARY,
			}),
			{ save: () => ({ kind: 'write-failure' }) },
		);

		const first = await view.app.follow(draft());
		const second = await view.app.follow(draft());

		expect(first).toEqual({ kind: 'failed', reason: 'persistence' });
		expect(second).toEqual({
			kind: 'failed',
			reason: 'settings-not-ready',
		});
		expect(view.github.resolveIdentity).toHaveBeenCalledTimes(1);
	});

	it('gives policy-only persistence failure precedence for duplicate failure', async () => {
		const view = followApp(
			settings([person('octocat', '42', 'People/old.md')]),
			identitySuccess({ rateLimitNotBefore: OBSERVED_BOUNDARY }),
			{ save: () => ({ kind: 'write-failure' }) },
		);

		const result = await view.app.follow(draft());

		expect(result).toEqual({ kind: 'failed', reason: 'persistence' });
		expect(view.settingsPort.getSettingsState().kind).toBe('recovery');
		expect(view.notes.prepareAssociation).not.toHaveBeenCalled();
	});

	it('does not create a policy-only save without a material observation', async () => {
		const view = followApp(settings(), identitySuccess());

		const result = await view.app.follow(draft());

		expect(result.kind).toBe('followed');
		expect(view.settingsPort.saveCandidate).toHaveBeenCalledTimes(1);
		expect(
			view.settingsPort.savedCandidates[0]?.githubRequestPolicy,
		).toEqual(settings().githubRequestPolicy);
	});

	it('leaves the candidate inactive when the final save fails', async () => {
		const retainGlobalProviderPolicy = vi.fn();
		const view = followApp(
			settings(),
			identitySuccess({ rateLimitNotBefore: OBSERVED_BOUNDARY }),
			{
				save: () => ({ kind: 'write-failure' }),
				retainGlobalProviderPolicy,
			},
		);

		const result = await view.app.follow(draft());

		expect(result).toEqual({ kind: 'failed', reason: 'persistence' });
		expect(view.settingsPort.getSettingsState().kind).toBe('recovery');
		expect(
			view.settingsPort.savedCandidates[0]?.followedPeople,
		).toHaveLength(2);
		expect(view.notes.prepareAssociation).toHaveBeenCalledTimes(1);
		expect(view.settingsPort.saveCandidate).toHaveBeenCalledTimes(1);
		expect(retainGlobalProviderPolicy).toHaveBeenCalledWith(
			OBSERVED_BOUNDARY,
		);
	});

	it('reloads after final-save failure and reuses the prepared section', async () => {
		const initial = settings();
		const guard = createApplicationMutationGuard();
		let loadCount = 0;
		let saveCount = 0;
		const savedCandidates: DevRadarSettingsV4[] = [];
		const persistence: SettingsPersistence = {
			load: async () => {
				loadCount += 1;
				return {
					kind: 'loaded',
					settings: initial,
					needsMigration: false,
				};
			},
			save: async (candidate) => {
				saveCount += 1;
				savedCandidates.push(candidate as DevRadarSettingsV4);
				if (saveCount === 1) return { kind: 'write-failure' };
				return {
					kind: 'saved',
					settings: candidate as DevRadarSettingsV4,
				};
			},
		};
		const settingsApplication = new SettingsApplication(
			persistence,
			() => true,
			guard,
		);
		await settingsApplication.load();
		const notes = fakeNotes('transform');
		const github = fakeGitHub(identitySuccess());
		const app = new FollowApplication({
			settings: settingsApplication,
			github,
			notes,
			mutationGuard: guard,
			now: () => NOW,
		});

		const first = await app.follow(draft());
		const preparedMarkdown = notes.getCurrentMarkdown();

		expect(first).toEqual({ kind: 'failed', reason: 'persistence' });
		expect(settingsApplication.getSettingsState().kind).toBe('recovery');
		expect(preparedMarkdown).toContain(
			'devradar:begin github="octocat" github-id="42"',
		);
		expect(savedCandidates[0]?.followedPeople).toHaveLength(2);

		await settingsApplication.retrySettingsLoad();
		expect(loadCount).toBe(2);
		expect(settingsApplication.getSettingsState()).toEqual({
			kind: 'ready',
			settings: initial,
		});

		const second = await app.follow(draft());

		expect(second).toMatchObject({
			kind: 'followed',
			identity: { username: 'octocat', githubAccountId: '42' },
			noteDisposition: 'reused',
		});
		expect(notes.getCurrentMarkdown()).toBe(preparedMarkdown);
		const finalState = settingsApplication.getSettingsState();
		if (finalState.kind !== 'ready')
			throw new Error('expected ready state');
		expect(finalState.settings.followedPeople).toHaveLength(2);
		expect(
			finalState.settings.followedPeople.filter(
				(person) => person.username === 'octocat',
			),
		).toHaveLength(1);
		expect(saveCount).toBe(2);
		expect(github.resolveIdentity).toHaveBeenCalledTimes(2);
	});

	it('reuses a valid same-person managed section without erasing it', async () => {
		const managed =
			'<!-- devradar:begin github="octocat" github-id="42" -->\n' +
			'## DevRadar activity\n\n- retained\n' +
			'<!-- devradar:end github="octocat" github-id="42" -->';
		const notes = fakeNotes('transform', managed);
		const view = followApp(settings(), identitySuccess(), { notes });

		const result = await view.app.follow(draft());

		expect(result).toMatchObject({
			kind: 'followed',
			noteDisposition: 'reused',
		});
		expect(view.notes.getCurrentMarkdown()).toBe(managed);
	});

	it('re-follows an unfollowed person by reusing existing activity without duplication', async () => {
		const managed =
			'<!-- devradar:begin github="octocat" github-id="42" -->\n' +
			'## DevRadar activity\n\n- retained canonical activity\n' +
			'<!-- devradar:end github="octocat" github-id="42" -->';
		const notes = fakeNotes('transform', managed);
		const view = followApp(settings([]), identitySuccess(), { notes });

		const result = await view.app.follow(draft());

		expect(result).toMatchObject({
			kind: 'followed',
			noteDisposition: 'reused',
		});
		expect(view.notes.getCurrentMarkdown()).toBe(managed);
	});

	it('initializes a marker-free existing note without erasing its content', async () => {
		const notes = fakeNotes('transform', '# Existing content\n');
		const view = followApp(settings(), identitySuccess(), { notes });

		const result = await view.app.follow(draft());

		expect(result).toMatchObject({
			kind: 'followed',
			noteDisposition: 'initialized',
		});
		expect(view.notes.getCurrentMarkdown()).toContain('# Existing content');
		expect(view.notes.getCurrentMarkdown()).toContain(
			'devradar:begin github="octocat" github-id="42"',
		);
	});

	it('fails closed on a foreign managed section without association', async () => {
		const foreign =
			'<!-- devradar:begin github="other" github-id="99" -->\n' +
			'content\n' +
			'<!-- devradar:end github="other" github-id="99" -->';
		const notes = fakeNotes('transform', foreign);
		const view = followApp(settings(), identitySuccess(), { notes });

		const result = await view.app.follow(draft());

		expect(result).toEqual({ kind: 'failed', reason: 'note' });
		expect(view.settingsPort.saveCandidate).not.toHaveBeenCalled();
		expect(view.notes.getCurrentMarkdown()).toBe(foreign);
	});

	it('returns skipped without requesting GitHub when the policy blocks it', async () => {
		const blocked = {
			...settings(),
			githubRequestPolicy: {
				rateLimitNotBefore: '2026-08-29T00:00:00.000Z',
			},
		};
		const view = followApp(blocked, identitySuccess());

		const result = await view.app.follow(draft());

		expect(result).toEqual({ kind: 'skipped', reason: 'provider-policy' });
		expect(view.github.resolveIdentity).not.toHaveBeenCalled();
		expect(view.notes.prepareAssociation).not.toHaveBeenCalled();
	});

	it('does not request GitHub when a global policy is pending in host state', async () => {
		const view = followApp(settings(), identitySuccess(), {
			hasPendingGlobalProviderPolicy: () => true,
		});

		const result = await view.app.follow(draft());

		expect(result).toEqual({ kind: 'skipped', reason: 'provider-policy' });
		expect(view.github.resolveIdentity).not.toHaveBeenCalled();
		expect(view.notes.prepareAssociation).not.toHaveBeenCalled();
	});

	it('validates input before requesting GitHub', async () => {
		const view = followApp(settings(), identitySuccess());

		const result = await view.app.follow({
			...draft(),
			username: 'bad user',
		});

		expect(result).toEqual({ kind: 'failed', reason: 'invalid-input' });
		expect(view.github.resolveIdentity).not.toHaveBeenCalled();
		expect(view.notes.prepareAssociation).not.toHaveBeenCalled();
	});

	it.each([
		null,
		{ ...draft(), trackingStart: null },
		{ ...draft(), trackingStart: { mode: 'unknown' } },
	])(
		'rejects malformed runtime drafts before requesting GitHub',
		async (input) => {
			const view = followApp(settings(), identitySuccess());

			const result = await view.app.follow(input as FollowDraft);

			expect(result).toEqual({ kind: 'failed', reason: 'invalid-input' });
			expect(view.github.resolveIdentity).not.toHaveBeenCalled();
			expect(view.notes.prepareAssociation).not.toHaveBeenCalled();
		},
	);

	it.each([
		{
			name: 'a non-markdown note path',
			draft: { ...draft(), notePath: 'People/octocat' },
		},
		{
			name: 'a future tracking date',
			draft: draft({ mode: 'from-date', at: '2026-08-29T00:00:00.000Z' }),
		},
	])('rejects %s before requesting GitHub', async ({ draft: input }) => {
		const view = followApp(settings(), identitySuccess());

		const result = await view.app.follow(input);

		expect(result).toEqual({ kind: 'failed', reason: 'invalid-input' });
		expect(view.github.resolveIdentity).not.toHaveBeenCalled();
	});

	it.each([
		{ mode: 'now' as const },
		{ mode: 'available-recent' as const },
		{ mode: 'from-date' as const, at: '2026-08-01T00:00:00.000Z' },
	])('supports tracking-start mode %o', async (trackingStart) => {
		const view = followApp(settings(), identitySuccess());

		const result = await view.app.follow(draft(trackingStart));

		expect(result.kind).toBe('followed');
	});
});
