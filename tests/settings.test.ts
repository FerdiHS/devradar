import { describe, expect, it } from 'vitest';
import {
	SettingsApplication,
	type SettingsPersistence,
	type SettingsRuntimeState,
} from '../src/application/settings';
import { createApplicationMutationGuard } from '../src/application/mutation-guard';
import { ACTIVITY_FAMILIES } from '../src/domain/activity';
import {
	canonicalizeDraftNotePath,
	createEmptyPersonSyncState,
	createEmptySettingsV4,
	createEmptySettingsV1,
	createDefaultAutomaticSyncSettings,
	migrateSettingsV1ToV3,
	parsePersistedSettings,
	type DevRadarSettingsV4,
	validateCanonicalPluginTimestamp,
	validatePersistedSettingsV1,
	validatePersistedSettingsV2,
	validatePersistedSettingsV4,
} from '../src/domain/settings';

const NOW = '2026-08-20T12:00:00.000Z';
const PROVIDER_TIME = '2026-08-19T12:00:00Z';

function validPerson(overrides: Record<string, unknown> = {}) {
	return {
		username: 'octocat',
		githubAccountId: '583231',
		notePath: 'People/octocat.md',
		trackingStart: { mode: 'from-date', at: '2026-08-01T00:00:00.000Z' },
		syncState: {
			seenEvents: [{ id: '123', createdAt: PROVIDER_TIME }],
			github: {},
		},
		...overrides,
	};
}

function validSettings(overrides: Record<string, unknown> = {}) {
	return {
		schemaVersion: 1,
		followedPeople: [validPerson()],
		...overrides,
	};
}

function withoutField(
	input: Record<string, unknown>,
	field: string,
): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(input).filter(([key]) => key !== field),
	);
}

function expectFailure(
	input: unknown,
	code: string,
	path: string,
	currentInstant = NOW,
	expectedMessage?: string,
) {
	const result = validatePersistedSettingsV1(input, currentInstant);
	expect(result).toMatchObject({
		ok: false,
		error: { code, path },
	});
	if (result.ok) throw new Error('expected validation failure');
	expect(result.error.message).toBeTruthy();
	expect(Object.keys(result.error).sort()).toEqual([
		'code',
		'message',
		'path',
	]);
	if (expectedMessage !== undefined)
		expect(result.error.message).toBe(expectedMessage);
	return result.error;
}

function validSettingsV2(overrides: Record<string, unknown> = {}) {
	return {
		schemaVersion: 2,
		followedPeople: [validPerson()],
		enabledActivityFamilies: ['push', 'pull-request', 'issue'],
		...overrides,
	};
}

function validSettingsV4(automaticOverrides: Record<string, unknown> = {}) {
	return {
		schemaVersion: 4,
		followedPeople: [],
		enabledActivityFamilies: [...ACTIVITY_FAMILIES],
		automaticSync: {
			syncOnStartup: true,
			periodicSyncEnabled: false,
			periodicSyncIntervalMinutes: 240,
			noticePreference: 'all-results',
			reportedUnresolvedConditions: [],
			...automaticOverrides,
		},
	};
}

function expectV2Failure(
	input: unknown,
	code: string,
	path: string,
	currentInstant = NOW,
) {
	const result = validatePersistedSettingsV2(input, currentInstant);
	expect(result).toMatchObject({
		ok: false,
		error: { code, path },
	});
	if (result.ok) throw new Error('expected validation failure');
	expect(result.error.message).toBeTruthy();
	return result.error;
}

describe('settings schema migration', () => {
	it('migrates V1 losslessly and adds the canonical default selection', () => {
		const person = validPerson({
			syncState: {
				lastAttemptAt: '2026-08-20T10:00:00.000Z',
				lastSuccessfulSyncAt: '2026-08-20T11:00:00.000Z',
				seenEvents: [{ id: '123', createdAt: PROVIDER_TIME }],
				github: { pollNotBefore: '2026-08-20T13:00:00.000Z' },
			},
		});
		const input = validSettings({
			followedPeople: [person],
			githubRequestPolicy: {
				rateLimitNotBefore: '2026-08-21T00:00:00.000Z',
			},
		});
		const parsed = parsePersistedSettings(input, NOW);

		expect(parsed).toEqual({
			ok: true,
			value: {
				settings: {
					...input,
					schemaVersion: 4,
					enabledActivityFamilies: ['push', 'pull-request', 'issue'],
					automaticSync: createDefaultAutomaticSyncSettings(),
				},
				needsMigration: true,
			},
		});
		if (!parsed.ok) throw new Error('expected successful migration');
		expect(parsed.value.settings).not.toBe(input);
		expect(parsed.value.settings.followedPeople).not.toBe(
			input.followedPeople,
		);
	});

	it('migrates the known empty object but does not treat absent data as a migration', () => {
		expect(parsePersistedSettings({}, NOW)).toEqual({
			ok: true,
			value: {
				settings: {
					schemaVersion: 4,
					followedPeople: [],
					enabledActivityFamilies: ['push', 'pull-request', 'issue'],
					automaticSync: createDefaultAutomaticSyncSettings(),
				},
				needsMigration: true,
			},
		});
		expect(parsePersistedSettings(undefined, NOW)).toEqual({
			ok: true,
			value: {
				settings: {
					schemaVersion: 4,
					followedPeople: [],
					enabledActivityFamilies: ['push', 'pull-request', 'issue'],
					automaticSync: createDefaultAutomaticSyncSettings(),
				},
				needsMigration: false,
			},
		});
	});

	it('keeps migration helper output independent from the V1 input', () => {
		const input = validatePersistedSettingsV1(validSettings(), NOW);
		if (!input.ok) throw new Error('expected valid V1 settings');

		const migrated = migrateSettingsV1ToV3(input.value);
		migrated.followedPeople[0]?.syncState.seenEvents.push({
			id: '456',
			createdAt: PROVIDER_TIME,
		});

		expect(
			input.value.followedPeople[0]?.syncState.seenEvents,
		).toHaveLength(1);
	});
});

describe('schema-v4 settings construction', () => {
	it('constructs fresh V4 settings with automation disabled and original families enabled', () => {
		const settings = createEmptySettingsV4();
		const secondSettings = createEmptySettingsV4();

		expect(settings).toEqual({
			schemaVersion: 4,
			followedPeople: [],
			enabledActivityFamilies: ['push', 'pull-request', 'issue'],
			automaticSync: createDefaultAutomaticSyncSettings(),
		});
		expect(settings).not.toBe(secondSettings);
		expect(settings.enabledActivityFamilies).not.toBe(
			secondSettings.enabledActivityFamilies,
		);
	});

	it('rejects unknown, duplicate, and non-canonical V3 family selections', () => {
		const settings = {
			schemaVersion: 3,
			followedPeople: [],
			enabledActivityFamilies: [...ACTIVITY_FAMILIES],
		};
		const cases = [
			{
				families: ['release'],
				code: 'invalid-activity-family',
				path: '/enabledActivityFamilies/0',
			},
			{
				families: ['comment', 'comment'],
				code: 'duplicate-activity-family',
				path: '/enabledActivityFamilies/1',
			},
			{
				families: ['comment', 'pull-request-review'],
				code: 'noncanonical-activity-family-order',
				path: '/enabledActivityFamilies',
			},
		];

		for (const testCase of cases) {
			expect(
				parsePersistedSettings(
					{ ...settings, enabledActivityFamilies: testCase.families },
					NOW,
				),
			).toMatchObject({
				ok: false,
				error: { code: testCase.code, path: testCase.path },
			});
		}
	});
});

describe('schema-v4 automatic settings validation', () => {
	it('accepts a bounded automatic result and preserves disabled interval preferences', () => {
		const settings = validSettingsV4({
			periodicSyncIntervalMinutes: 120,
			lastAutomaticSync: {
				observedAt: NOW,
				triggerSequence: 0,
				trigger: 'periodic',
				result: 'updated',
				updatedCount: 1,
				unchangedCount: 0,
				failedCount: 0,
				skippedCount: 0,
				unattemptedCount: 0,
				conditions: [],
			},
		});

		expect(validatePersistedSettingsV4(settings, NOW)).toMatchObject({
			ok: true,
			value: {
				automaticSync: {
					periodicSyncEnabled: false,
					periodicSyncIntervalMinutes: 120,
					lastAutomaticSync: { updatedCount: 1 },
				},
			},
		});
	});

	it('rejects invalid preferences, duplicate conditions, and inconsistent statuses', () => {
		const cases: Array<{ value: Record<string, unknown>; path: string }> = [
			{
				value: { periodicSyncIntervalMinutes: 45 },
				path: '/automaticSync/periodicSyncIntervalMinutes',
			},
			{
				value: {
					reportedUnresolvedConditions: [
						'person-failure',
						'person-failure',
					],
				},
				path: '/automaticSync/reportedUnresolvedConditions/1',
			},
			{
				value: {
					lastAutomaticSync: {
						observedAt: NOW,
						triggerSequence: 0,
						trigger: 'periodic',
						result: 'updated',
						updatedCount: 0,
						unchangedCount: 0,
						failedCount: 0,
						skippedCount: 0,
						unattemptedCount: 0,
						conditions: [],
					},
				},
				path: '/automaticSync/lastAutomaticSync',
			},
		];
		for (const testCase of cases) {
			const automaticSync = {
				...validSettingsV4().automaticSync,
				...testCase.value,
			};
			expect(
				validatePersistedSettingsV4(
					{ ...validSettingsV4(), automaticSync },
					NOW,
				),
			).toMatchObject({ ok: false, error: { path: testCase.path } });
		}
	});

	it('rejects unsafe counts and provider stop fields that contradict the status', () => {
		const baseStatus = {
			observedAt: '2026-08-21T12:00:00.000Z',
			triggerSequence: Number.MAX_SAFE_INTEGER,
			trigger: 'periodic',
			result: 'skipped',
			updatedCount: 0,
			unchangedCount: 0,
			failedCount: 0,
			skippedCount: 1,
			unattemptedCount: 0,
			conditions: ['provider-rate-limit'],
			stop: {
				kind: 'provider-rate-limit',
				skippedCount: 1,
				nextPermittedAt: '2026-08-19T12:00:00.000Z',
			},
		};
		const missingUnattemptedCount = { ...baseStatus };
		Reflect.deleteProperty(missingUnattemptedCount, 'unattemptedCount');
		expect(
			validatePersistedSettingsV4(
				validSettingsV4({ lastAutomaticSync: baseStatus }),
				NOW,
			),
		).toMatchObject({ ok: true });
		for (const status of [
			{ ...baseStatus, triggerSequence: Number.MAX_SAFE_INTEGER + 1 },
			{ ...baseStatus, skippedCount: -1 },
			{ ...baseStatus, conditions: [] },
			missingUnattemptedCount,
			{
				...baseStatus,
				stop: { kind: 'provider-rate-limit', skippedCount: 2 },
			},
		]) {
			expect(
				validatePersistedSettingsV4(
					validSettingsV4({ lastAutomaticSync: status }),
					NOW,
				),
			).toMatchObject({ ok: false });
		}
	});

	it('accepts per-person polling skips without a provider-wide stop', () => {
		expect(
			validatePersistedSettingsV4(
				validSettingsV4({
					lastAutomaticSync: {
						observedAt: NOW,
						triggerSequence: 1,
						trigger: 'periodic',
						result: 'skipped',
						updatedCount: 0,
						unchangedCount: 0,
						failedCount: 0,
						skippedCount: 2,
						unattemptedCount: 0,
						conditions: [],
					},
				}),
				NOW,
			),
		).toMatchObject({ ok: true });
	});

	it('requires a person-failure condition when a person failed', () => {
		const status = {
			observedAt: NOW,
			triggerSequence: 1,
			trigger: 'periodic',
			result: 'partial',
			updatedCount: 1,
			unchangedCount: 0,
			failedCount: 1,
			skippedCount: 0,
			unattemptedCount: 0,
			conditions: ['person-failure'],
		};
		expect(
			validatePersistedSettingsV4(
				validSettingsV4({ lastAutomaticSync: status }),
				NOW,
			),
		).toMatchObject({ ok: true });
		expect(
			validatePersistedSettingsV4(
				validSettingsV4({
					lastAutomaticSync: { ...status, conditions: [] },
				}),
				NOW,
			),
		).toMatchObject({ ok: false });
		expect(
			validatePersistedSettingsV4(
				validSettingsV4({
					lastAutomaticSync: {
						...status,
						result: 'updated',
						updatedCount: 1,
						failedCount: 0,
						conditions: ['person-failure'],
					},
				}),
				NOW,
			),
		).toMatchObject({ ok: false });
	});

	it('does not classify a provider-wide failure as a person failure', () => {
		expect(
			validatePersistedSettingsV4(
				validSettingsV4({
					lastAutomaticSync: {
						observedAt: NOW,
						triggerSequence: 1,
						trigger: 'periodic',
						result: 'failed',
						updatedCount: 0,
						unchangedCount: 0,
						failedCount: 1,
						skippedCount: 0,
						unattemptedCount: 0,
						stop: {
							kind: 'provider-rate-limit',
							skippedCount: 0,
						},
						conditions: ['provider-rate-limit'],
					},
				}),
				NOW,
			),
		).toMatchObject({ ok: true });
	});

	it('accepts provider-incompatibility failures without a person-failure condition', () => {
		expect(
			validatePersistedSettingsV4(
				validSettingsV4({
					lastAutomaticSync: {
						observedAt: NOW,
						triggerSequence: 1,
						trigger: 'periodic',
						result: 'failed',
						updatedCount: 0,
						unchangedCount: 0,
						failedCount: 1,
						skippedCount: 0,
						unattemptedCount: 0,
						stop: {
							kind: 'provider-incompatibility',
							skippedCount: 0,
							nextPermittedAt: '2026-08-21T12:00:00.000Z',
						},
						conditions: [
							'provider-incompatibility',
							'provider-rate-limit',
						],
					},
				}),
				NOW,
			),
		).toMatchObject({ ok: true });
	});

	it('requires a failure count for provider incompatibility but not rate-limit evidence', () => {
		const status = {
			observedAt: NOW,
			triggerSequence: 1,
			trigger: 'periodic',
			result: 'updated',
			updatedCount: 1,
			unchangedCount: 0,
			failedCount: 0,
			skippedCount: 0,
			unattemptedCount: 0,
			stop: {
				kind: 'provider-incompatibility',
				skippedCount: 0,
			},
			conditions: ['provider-incompatibility'],
		};
		for (const inconsistent of [
			status,
			{
				...status,
				result: 'skipped',
				updatedCount: 0,
				skippedCount: 1,
				stop: {
					kind: 'provider-incompatibility',
					skippedCount: 1,
				},
			},
		])
			expect(
				validatePersistedSettingsV4(
					validSettingsV4({ lastAutomaticSync: inconsistent }),
					NOW,
				),
			).toMatchObject({ ok: false });

		expect(
			validatePersistedSettingsV4(
				validSettingsV4({
					lastAutomaticSync: {
						...status,
						stop: {
							kind: 'provider-rate-limit',
							skippedCount: 0,
						},
						conditions: ['provider-rate-limit'],
					},
				}),
				NOW,
			),
		).toMatchObject({ ok: true });
	});

	it('requires person-failure when aggregate failures exceed one provider failure', () => {
		const status = {
			observedAt: NOW,
			triggerSequence: 1,
			trigger: 'periodic',
			result: 'failed',
			updatedCount: 0,
			unchangedCount: 0,
			failedCount: 2,
			skippedCount: 0,
			unattemptedCount: 0,
			stop: {
				kind: 'provider-incompatibility',
				skippedCount: 0,
			},
			conditions: ['provider-incompatibility'],
		};
		expect(
			validatePersistedSettingsV4(
				validSettingsV4({ lastAutomaticSync: status }),
				NOW,
			),
		).toMatchObject({ ok: false });
		expect(
			validatePersistedSettingsV4(
				validSettingsV4({
					lastAutomaticSync: {
						...status,
						conditions: [
							'person-failure',
							'provider-incompatibility',
						],
					},
				}),
				NOW,
			),
		).toMatchObject({ ok: true });
	});

	it('rejects malformed and future V4 settings without repairing them', () => {
		const valid = validSettingsV4();
		expect(
			validatePersistedSettingsV4(
				{
					...valid,
					automaticSync: { ...valid.automaticSync, extra: true },
				},
				NOW,
			),
		).toMatchObject({ ok: false, error: { code: 'unexpected-field' } });
		expect(
			validatePersistedSettingsV4({ ...valid, schemaVersion: 5 }, NOW),
		).toMatchObject({
			ok: false,
			error: { code: 'unsupported-schema-version' },
		});
	});
});

describe('schema-v2 persisted validation', () => {
	it('accepts canonical V2 values and allows an empty family selection', () => {
		expect(
			validatePersistedSettingsV2(validSettingsV2(), NOW),
		).toMatchObject({
			ok: true,
		});
		expect(
			validatePersistedSettingsV2(
				validSettingsV2({ enabledActivityFamilies: [] }),
				NOW,
			),
		).toMatchObject({ ok: true });
	});

	it('rejects V2-only fields in V1 and requires the V2 filter field', () => {
		expectFailure(
			validSettings({ enabledActivityFamilies: [...ACTIVITY_FAMILIES] }),
			'unexpected-field',
			'/enabledActivityFamilies',
		);
		expectV2Failure(
			withoutField(validSettingsV2(), 'enabledActivityFamilies'),
			'missing-field',
			'/enabledActivityFamilies',
		);
	});

	it('rejects unknown, duplicate, and non-canonical family selections', () => {
		expectV2Failure(
			validSettingsV2({ enabledActivityFamilies: ['release'] }),
			'invalid-activity-family',
			'/enabledActivityFamilies/0',
		);
		expectV2Failure(
			validSettingsV2({ enabledActivityFamilies: ['push', 'push'] }),
			'duplicate-activity-family',
			'/enabledActivityFamilies/1',
		);
		expectV2Failure(
			validSettingsV2({ enabledActivityFamilies: ['issue', 'push'] }),
			'noncanonical-activity-family-order',
			'/enabledActivityFamilies',
		);
		for (const family of ['pull-request-review', 'comment']) {
			expectV2Failure(
				validSettingsV2({ enabledActivityFamilies: [family] }),
				'invalid-activity-family',
				'/enabledActivityFamilies/0',
			);
		}
	});

	it('migrates V2 follow and provider state to V4 with its selected families', () => {
		const person = validPerson({
			syncState: {
				lastAttemptAt: '2026-08-20T10:00:00.000Z',
				lastSuccessfulSyncAt: '2026-08-20T11:00:00.000Z',
				seenEvents: [{ id: '123', createdAt: PROVIDER_TIME }],
				github: { pollNotBefore: '2026-08-20T13:00:00.000Z' },
			},
		});
		const input = validSettingsV2({
			followedPeople: [person],
			githubRequestPolicy: {
				rateLimitNotBefore: '2026-08-21T00:00:00.000Z',
			},
			enabledActivityFamilies: ['pull-request', 'issue'],
		});
		expect(parsePersistedSettings(input, NOW)).toEqual({
			ok: true,
			value: {
				needsMigration: true,
				settings: {
					schemaVersion: 4,
					followedPeople: [person],
					githubRequestPolicy: {
						rateLimitNotBefore: '2026-08-21T00:00:00.000Z',
					},
					enabledActivityFamilies: ['pull-request', 'issue'],
					automaticSync: createDefaultAutomaticSyncSettings(),
				},
			},
		});
		const currentV3 = {
			schemaVersion: 3,
			followedPeople: [],
			enabledActivityFamilies: ['pull-request-review', 'comment'],
		};
		expect(parsePersistedSettings(currentV3, NOW)).toEqual({
			ok: true,
			value: {
				settings: {
					...currentV3,
					schemaVersion: 4,
					automaticSync: createDefaultAutomaticSyncSettings(),
				},
				needsMigration: true,
			},
		});
		expect(parsePersistedSettings({ schemaVersion: 5 }, NOW)).toMatchObject(
			{
				ok: false,
				error: {
					code: 'unsupported-schema-version',
					path: '/schemaVersion',
				},
			},
		);
		expect(parsePersistedSettings({ schemaVersion: 3 }, NOW)).toMatchObject(
			{
				ok: false,
				error: { code: 'missing-field', path: '/followedPeople' },
			},
		);
	});
});

describe('schema-v1 settings construction', () => {
	it('constructs fresh canonical empty values', () => {
		const settings = createEmptySettingsV1();
		const secondSettings = createEmptySettingsV1();
		const state = createEmptyPersonSyncState();
		const secondState = createEmptyPersonSyncState();

		expect(settings).toEqual({ schemaVersion: 1, followedPeople: [] });
		expect(state).toEqual({ seenEvents: [], github: {} });
		expect(settings).not.toBe(secondSettings);
		expect(settings.followedPeople).not.toBe(secondSettings.followedPeople);
		expect(state).not.toBe(secondState);
		expect(state.seenEvents).not.toBe(secondState.seenEvents);
		expect(state.github).not.toBe(secondState.github);
	});

	it('maps only the explicit absence values to empty settings', () => {
		expect(validatePersistedSettingsV1(undefined, NOW)).toEqual({
			ok: true,
			value: createEmptySettingsV1(),
		});
		expect(validatePersistedSettingsV1({}, NOW)).toEqual({
			ok: true,
			value: createEmptySettingsV1(),
		});
		expectFailure(null, 'invalid-type', '');
		expectFailure({ legacy: true }, 'unexpected-field', '/legacy');
	});
});

describe('schema-v1 persisted validation', () => {
	it('accepts only canonical UTC millisecond plugin timestamps', () => {
		expect(
			validateCanonicalPluginTimestamp('2026-08-20T12:00:00.000Z'),
		).toMatchObject({ ok: true });
		for (const input of [
			'2026-08-20T12:00:00Z',
			'2026-08-20T12:00:00.1Z',
			'2026-08-20T13:00:00.000+01:00',
		])
			expect(validateCanonicalPluginTimestamp(input)).toMatchObject({
				ok: false,
				error: { code: 'noncanonical-plugin-timestamp' },
			});
	});

	it('reconstructs fresh data without mutation or aliases', () => {
		const input = validSettings();
		const original = JSON.parse(JSON.stringify(input)) as typeof input;
		const result = validatePersistedSettingsV1(input, NOW);

		expect(result.ok).toBe(true);
		if (!result.ok) throw new Error('expected successful validation');
		expect(result.value).toEqual(input);
		expect(input).toEqual(original);
		expect(result.value).not.toBe(input);
		expect(result.value.followedPeople).not.toBe(input.followedPeople);
		expect(result.value.followedPeople[0]?.syncState).not.toBe(
			(input.followedPeople[0] as { syncState: unknown }).syncState,
		);
		result.value.followedPeople[0]?.syncState.seenEvents.push({
			id: '456',
			createdAt: PROVIDER_TIME,
		});
		expect(input.followedPeople[0]?.syncState.seenEvents).toHaveLength(1);
	});

	it('strips accepted null prototypes during reconstruction', () => {
		const input = Object.assign(
			Object.create(null) as Record<string, unknown>,
			validSettings({
				followedPeople: [
					Object.assign(
						Object.create(null) as Record<string, unknown>,
						validPerson(),
					),
				],
			}),
		);
		const result = validatePersistedSettingsV1(input, NOW);

		expect(result.ok).toBe(true);
		if (!result.ok) throw new Error('expected successful validation');
		expect(Object.getPrototypeOf(result.value)).toBe(Object.prototype);
		expect(Object.getPrototypeOf(result.value.followedPeople[0])).toBe(
			Object.prototype,
		);
	});

	it('preserves followed-person and seen-event order', () => {
		const input = validSettings({
			followedPeople: [
				validPerson({
					username: 'first',
					githubAccountId: '1',
					notePath: 'People/first.md',
					syncState: {
						seenEvents: [
							{ id: '10', createdAt: PROVIDER_TIME },
							{ id: '11', createdAt: PROVIDER_TIME },
						],
						github: {},
					},
				}),
				validPerson({
					username: 'second',
					githubAccountId: '2',
					notePath: 'People/second.md',
				}),
			],
		});
		const result = validatePersistedSettingsV1(input, NOW);
		if (!result.ok) throw new Error('expected successful validation');
		expect(
			result.value.followedPeople.map((person) => person.username),
		).toEqual(['first', 'second']);
		expect(
			result.value.followedPeople[0]?.syncState.seenEvents.map(
				(event) => event.id,
			),
		).toEqual(['10', '11']);
	});

	it('uses strict schema and deterministic first-failure ordering', () => {
		expectFailure(
			{ schemaVersion: 1, followedPeople: [], z: true, a: true },
			'unexpected-field',
			'/a',
		);
		expectFailure({ something: true }, 'unexpected-field', '/something');
		expectFailure({ schemaVersion: 1 }, 'missing-field', '/followedPeople');
		expectFailure(
			{ schemaVersion: '1', followedPeople: [] },
			'invalid-schema-version',
			'/schemaVersion',
		);
		expectFailure(
			{ schemaVersion: 2, followedPeople: [] },
			'unsupported-schema-version',
			'/schemaVersion',
		);
		expectFailure(
			validSettings({ followedPeople: [validPerson({ extra: true })] }),
			'unexpected-field',
			'/followedPeople/0/extra',
		);
		expectFailure(
			{ schemaVersion: 1, followedPeople: [], 'a/b': true },
			'unexpected-field',
			'/a~1b',
		);
		expectFailure(
			{ schemaVersion: 1, followedPeople: [], 'a~b': true },
			'unexpected-field',
			'/a~0b',
		);
		expectFailure(
			{ schemaVersion: 1, followedPeople: [], ['\u0000']: true },
			'unexpected-field',
			'/\u0000',
		);
		const withUnexpectedFieldAndThrowingGetter = validSettings({
			followedPeople: [],
		}) as Record<string, unknown>;
		Object.defineProperty(
			withUnexpectedFieldAndThrowingGetter,
			'schemaVersion',
			{
				enumerable: true,
				get: () => {
					throw new Error('schemaVersion should not be read');
				},
			},
		);
		withUnexpectedFieldAndThrowingGetter.z = true;
		expectFailure(
			withUnexpectedFieldAndThrowingGetter,
			'unexpected-field',
			'/z',
		);
		const withHiddenUnknownField = validSettings() as Record<
			string,
			unknown
		>;
		Object.defineProperty(withHiddenUnknownField, 'hidden', {
			value: true,
			enumerable: false,
		});
		expectFailure(withHiddenUnknownField, 'unexpected-field', '/hidden');
	});

	it('rejects unsafe values and present undefined fields', () => {
		expectFailure(1n, 'invalid-type', '');
		expectFailure(
			validSettings({ followedPeople: undefined }),
			'invalid-type',
			'/followedPeople',
		);
		const symbolKey = Symbol('extra');
		const withSymbol = validSettings() as Record<PropertyKey, unknown>;
		withSymbol[symbolKey] = true;
		expectFailure(withSymbol, 'invalid-type', '');
		const withGetter = validSettings() as Record<string, unknown>;
		Object.defineProperty(withGetter, 'schemaVersion', {
			enumerable: true,
			get: () => true,
		});
		expectFailure(withGetter, 'invalid-type', '/schemaVersion');
	});

	it('returns structured errors for revoked proxies', () => {
		const root = Proxy.revocable({}, {});
		root.revoke();
		expectFailure(root.proxy, 'invalid-type', '');

		const followedPeople = Proxy.revocable([], {});
		followedPeople.revoke();
		expectFailure(
			{ schemaVersion: 1, followedPeople: followedPeople.proxy },
			'invalid-type',
			'/followedPeople',
		);
	});

	it('does not read through live proxy traps after inspection', () => {
		const input = new Proxy(
			{ schemaVersion: 1, followedPeople: [] },
			{
				get(target, property) {
					if (property === 'schemaVersion') throw new Error('trap');
					return target[property as keyof typeof target];
				},
			},
		);
		expect(validatePersistedSettingsV1(input, NOW)).toEqual({
			ok: true,
			value: createEmptySettingsV1(),
		});

		const followedPeople = new Proxy([], {
			get() {
				throw new Error('trap');
			},
		});
		expectFailure(
			{ schemaVersion: 1, followedPeople },
			'invalid-type',
			'/followedPeople',
		);
	});

	it('validates known fields in schema order before reading later fields', () => {
		const earlierSemanticFailure = {
			schemaVersion: '1',
			followedPeople: [],
		} as Record<string, unknown>;
		Object.defineProperty(earlierSemanticFailure, 'followedPeople', {
			enumerable: true,
			get: () => {
				throw new Error('followedPeople should not be read');
			},
		});
		expectFailure(
			earlierSemanticFailure,
			'invalid-schema-version',
			'/schemaVersion',
		);

		const missingRequiredField = {};
		Object.defineProperty(missingRequiredField, 'schemaVersion', {
			enumerable: true,
			get: () => {
				throw new Error('schemaVersion should not be read');
			},
		});
		expectFailure(missingRequiredField, 'missing-field', '/followedPeople');
	});

	it('does not treat non-enumerable own fields as legacy absence', () => {
		const input = {};
		Object.defineProperty(input, 'schemaVersion', { value: 1 });

		expectFailure(input, 'missing-field', '/schemaVersion');
	});
});

describe('schema-v1 field validation', () => {
	it('validates identity and persisted paths without coercion', () => {
		expectFailure(
			validSettings({
				followedPeople: [validPerson({ username: 'octo--cat' })],
			}),
			'invalid-username',
			'/followedPeople/0/username',
		);
		expectFailure(
			validSettings({
				followedPeople: [validPerson({ githubAccountId: 583231 })],
			}),
			'invalid-github-account-id',
			'/followedPeople/0/githubAccountId',
		);
		expectFailure(
			validSettings({
				followedPeople: [
					validPerson({ notePath: 'People\\octocat.md' }),
				],
			}),
			'noncanonical-note-path',
			'/followedPeople/0/notePath',
		);
		expectFailure(
			validSettings({
				followedPeople: [
					validPerson({ notePath: 'People/octocat.txt' }),
				],
			}),
			'invalid-note-path',
			'/followedPeople/0/notePath',
		);
	});

	it('validates plugin and provider timestamp canonicality', () => {
		const fullState = validatePersistedSettingsV1(
			validSettings({
				githubRequestPolicy: {
					rateLimitNotBefore: '2026-08-20T12:00:00.100Z',
				},
				followedPeople: [
					validPerson({
						trackingStart: {
							mode: 'from-now',
							at: '2026-08-20T12:00:00.100Z',
						},
						syncState: {
							lastAttemptAt: '2026-08-20T12:00:00.100Z',
							lastSuccessfulSyncAt: '2026-08-20T12:00:00.200Z',
							seenEvents: [
								{
									id: '1',
									createdAt: '2026-08-19T12:00:00.1234Z',
								},
							],
							github: {
								pollNotBefore: '2026-08-20T12:00:00.300Z',
							},
						},
					}),
				],
			}),
			NOW,
		);
		expect(fullState.ok).toBe(true);
		expectFailure(
			validSettings(),
			'invalid-plugin-timestamp',
			'',
			'not-a-timestamp',
		);
		expectFailure(
			validSettings({
				followedPeople: [
					validPerson({
						syncState: {
							seenEvents: [
								{ id: '01', createdAt: PROVIDER_TIME },
							],
							github: {},
						},
					}),
				],
			}),
			'invalid-provider-event-id',
			'/followedPeople/0/syncState/seenEvents/0/id',
		);
		expectFailure(
			validSettings({
				followedPeople: [
					validPerson({
						trackingStart: {
							mode: 'from-date',
							at: '2026-08-01T00:00:00Z',
						},
					}),
				],
			}),
			'noncanonical-plugin-timestamp',
			'/followedPeople/0/trackingStart/at',
		);
		expectFailure(
			validSettings({
				followedPeople: [
					validPerson({
						syncState: {
							seenEvents: [
								{
									id: '1',
									createdAt: '2026-08-19T12:00:00.000Z',
								},
							],
							github: {},
						},
					}),
				],
			}),
			'noncanonical-provider-timestamp',
			'/followedPeople/0/syncState/seenEvents/0/createdAt',
		);
		expectFailure(
			validSettings({
				followedPeople: [
					validPerson({
						syncState: {
							seenEvents: [
								{ id: '1', createdAt: 'not-a-timestamp' },
							],
							github: {},
						},
					}),
				],
			}),
			'invalid-provider-timestamp',
			'/followedPeople/0/syncState/seenEvents/0/createdAt',
		);
	});

	it('validates global policy boundaries and strict shape', () => {
		for (const rateLimitNotBefore of [
			'2026-08-19T12:00:00.000Z',
			'2026-08-21T12:00:00.000Z',
		]) {
			expect(
				validatePersistedSettingsV1(
					validSettings({
						githubRequestPolicy: { rateLimitNotBefore },
					}),
					NOW,
				),
			).toMatchObject({ ok: true });
		}
		expect(
			validatePersistedSettingsV1(
				validSettings({ githubRequestPolicy: {} }),
				NOW,
			),
		).toMatchObject({ ok: true });
		expectFailure(
			validSettings({
				githubRequestPolicy: { rateLimitNotBefore: 'not-a-timestamp' },
			}),
			'invalid-plugin-timestamp',
			'/githubRequestPolicy/rateLimitNotBefore',
		);
		expectFailure(
			validSettings({ githubRequestPolicy: { extra: true } }),
			'unexpected-field',
			'/githubRequestPolicy/extra',
		);
	});

	it('validates tracking-start variants and the injected current instant', () => {
		for (const trackingStart of [
			{ mode: 'available-recent' },
			{ mode: 'from-now', at: NOW },
			{ mode: 'from-date', at: NOW },
		]) {
			const result = validatePersistedSettingsV1(
				validSettings({
					followedPeople: [validPerson({ trackingStart })],
				}),
				NOW,
			);
			expect(result.ok).toBe(true);
		}
		expectFailure(
			validSettings({
				followedPeople: [
					validPerson({
						trackingStart: {
							mode: 'from-date',
							at: '2026-08-21T00:00:00.000Z',
						},
					}),
				],
			}),
			'future-from-date',
			'/followedPeople/0/trackingStart/at',
		);
		expectFailure(
			validSettings({
				followedPeople: [
					validPerson({ trackingStart: { mode: 'later' } }),
				],
			}),
			'invalid-tracking-start',
			'/followedPeople/0/trackingStart/mode',
		);
	});

	it('keeps structured validation messages stable', () => {
		const cases: Array<[unknown, string, string, string]> = [
			[null, 'invalid-type', '', 'object has an invalid type'],
			[
				{ legacy: true },
				'unexpected-field',
				'/legacy',
				'unexpected field',
			],
			[
				{ schemaVersion: 1 },
				'missing-field',
				'/followedPeople',
				'required field followedPeople is missing',
			],
			[
				{ schemaVersion: '1', followedPeople: [] },
				'invalid-schema-version',
				'/schemaVersion',
				'schema version is invalid',
			],
			[
				{ schemaVersion: 2, followedPeople: [] },
				'unsupported-schema-version',
				'/schemaVersion',
				'schema version is unsupported',
			],
			[
				validSettings({
					followedPeople: [validPerson({ username: 'octo--cat' })],
				}),
				'invalid-username',
				'/followedPeople/0/username',
				'username is invalid',
			],
			[
				validSettings({
					followedPeople: [validPerson({ githubAccountId: 583231 })],
				}),
				'invalid-github-account-id',
				'/followedPeople/0/githubAccountId',
				'GitHub account ID is invalid',
			],
			[
				validSettings({
					followedPeople: [
						validPerson({ notePath: 'People/octocat.txt' }),
					],
				}),
				'invalid-note-path',
				'/followedPeople/0/notePath',
				'note path is invalid',
			],
			[
				validSettings({
					followedPeople: [
						validPerson({ notePath: 'People\\octocat.md' }),
					],
				}),
				'noncanonical-note-path',
				'/followedPeople/0/notePath',
				'note path is not canonical',
			],
			[
				validSettings({
					githubRequestPolicy: {
						rateLimitNotBefore: 'not-a-timestamp',
					},
				}),
				'invalid-plugin-timestamp',
				'/githubRequestPolicy/rateLimitNotBefore',
				'plugin timestamp is invalid',
			],
			[
				validSettings({
					followedPeople: [
						validPerson({
							trackingStart: {
								mode: 'from-date',
								at: '2026-08-01T00:00:00Z',
							},
						}),
					],
				}),
				'noncanonical-plugin-timestamp',
				'/followedPeople/0/trackingStart/at',
				'plugin timestamp is not canonical',
			],
			[
				validSettings({
					followedPeople: [
						validPerson({
							syncState: {
								seenEvents: [
									{
										id: '1',
										createdAt: 'not-a-timestamp',
									},
								],
								github: {},
							},
						}),
					],
				}),
				'invalid-provider-timestamp',
				'/followedPeople/0/syncState/seenEvents/0/createdAt',
				'provider timestamp is invalid',
			],
			[
				validSettings({
					followedPeople: [
						validPerson({
							syncState: {
								seenEvents: [
									{
										id: '1',
										createdAt: '2026-08-19T12:00:00.000Z',
									},
								],
								github: {},
							},
						}),
					],
				}),
				'noncanonical-provider-timestamp',
				'/followedPeople/0/syncState/seenEvents/0/createdAt',
				'provider timestamp is not canonical',
			],
			[
				validSettings({
					followedPeople: [
						validPerson({ trackingStart: { mode: 'later' } }),
					],
				}),
				'invalid-tracking-start',
				'/followedPeople/0/trackingStart/mode',
				'tracking start mode is invalid',
			],
			[
				validSettings({
					followedPeople: [
						validPerson({
							trackingStart: {
								mode: 'from-date',
								at: '2026-08-21T00:00:00.000Z',
							},
						}),
					],
				}),
				'future-from-date',
				'/followedPeople/0/trackingStart/at',
				'from-date cannot be in the future',
			],
			[
				validSettings({
					followedPeople: [
						validPerson({
							syncState: {
								seenEvents: [
									{ id: '01', createdAt: PROVIDER_TIME },
								],
								github: {},
							},
						}),
					],
				}),
				'invalid-provider-event-id',
				'/followedPeople/0/syncState/seenEvents/0/id',
				'provider event ID is invalid',
			],
			[
				validSettings({
					followedPeople: [
						validPerson(),
						validPerson({
							username: 'OCTOCAT',
							githubAccountId: '2',
						}),
					],
				}),
				'duplicate-username',
				'/followedPeople/1/username',
				'duplicate username',
			],
			[
				validSettings({
					followedPeople: [
						validPerson(),
						validPerson({
							username: 'two',
							githubAccountId: '583231',
						}),
					],
				}),
				'duplicate-github-account-id',
				'/followedPeople/1/githubAccountId',
				'duplicate GitHub account ID',
			],
			[
				validSettings({
					followedPeople: [
						validPerson(),
						validPerson({
							username: 'two',
							githubAccountId: '2',
							notePath: 'people/OCTOCAT.md',
						}),
					],
				}),
				'duplicate-note-path',
				'/followedPeople/1/notePath',
				'duplicate note path',
			],
			[
				validSettings({
					followedPeople: [
						validPerson({
							syncState: {
								seenEvents: [
									{ id: '1', createdAt: PROVIDER_TIME },
									{ id: '1', createdAt: PROVIDER_TIME },
								],
								github: {},
							},
						}),
					],
				}),
				'duplicate-seen-event-id',
				'/followedPeople/0/syncState/seenEvents/1/id',
				'duplicate provider event ID',
			],
		];

		for (const [input, code, path, message] of cases)
			expectFailure(input, code, path, NOW, message);
	});
});

describe('schema-v1 uniqueness and nested state validation', () => {
	it('checks duplicate seen IDs after all local event validation', () => {
		const person = validPerson({
			syncState: {
				seenEvents: [
					{ id: '1', createdAt: PROVIDER_TIME },
					{ id: '1', createdAt: PROVIDER_TIME },
				],
				github: {},
			},
		});
		expectFailure(
			validSettings({ followedPeople: [person] }),
			'duplicate-seen-event-id',
			'/followedPeople/0/syncState/seenEvents/1/id',
		);
	});

	it('defers uniqueness until local validation completes', () => {
		const cases: Array<[unknown, string, string]> = [
			[
				validSettings({
					followedPeople: [
						validPerson({
							syncState: {
								seenEvents: [
									{ id: '1', createdAt: PROVIDER_TIME },
									{ id: '1', createdAt: PROVIDER_TIME },
									{ id: '3', createdAt: 'not-a-timestamp' },
								],
								github: {},
							},
						}),
					],
				}),
				'invalid-provider-timestamp',
				'/followedPeople/0/syncState/seenEvents/2/createdAt',
			],
			[
				validSettings({
					followedPeople: [
						validPerson(),
						validPerson({
							username: 'OCTOCAT',
							githubAccountId: '2',
							notePath: 'People/two.md',
						}),
						validPerson({
							username: 'invalid username',
							githubAccountId: '3',
							notePath: 'People/three.md',
						}),
					],
				}),
				'invalid-username',
				'/followedPeople/2/username',
			],
			[
				validSettings({
					followedPeople: [
						validPerson(),
						validPerson({
							username: 'OCTOCAT',
							githubAccountId: '2',
							notePath: 'People/two.md',
						}),
					],
					githubRequestPolicy: {
						rateLimitNotBefore: 'not-a-timestamp',
					},
				}),
				'invalid-plugin-timestamp',
				'/githubRequestPolicy/rateLimitNotBefore',
			],
		];

		for (const [input, code, path] of cases)
			expectFailure(input, code, path);
	});

	it('rejects non-canonical enumerable array keys', () => {
		const seenEvents = Object.assign(
			[
				{ id: '1', createdAt: PROVIDER_TIME },
				{ id: '2', createdAt: PROVIDER_TIME },
			],
			{ '01': true },
		);
		expectFailure(
			validSettings({
				followedPeople: [
					validPerson({
						syncState: { seenEvents, github: {} },
					}),
				],
			}),
			'unexpected-field',
			'/followedPeople/0/syncState/seenEvents/01',
		);
	});

	it('validates array items in stored index order', () => {
		const people = [
			validPerson({ username: 'octo--cat' }),
			validPerson({
				username: 'second',
				githubAccountId: '2',
				notePath: 'People/second.md',
			}),
		];
		Object.defineProperty(people, '1', {
			enumerable: true,
			get: () => {
				throw new Error('person 1 should not be read yet');
			},
		});
		expectFailure(
			validSettings({ followedPeople: people }),
			'invalid-username',
			'/followedPeople/0/username',
		);

		const seenEvents: Array<{ id: string; createdAt: string }> = [];
		seenEvents.length = 2;
		seenEvents[0] = { id: '01', createdAt: PROVIDER_TIME };
		expectFailure(
			validSettings({
				followedPeople: [
					validPerson({
						syncState: { seenEvents, github: {} },
					}),
				],
			}),
			'invalid-provider-event-id',
			'/followedPeople/0/syncState/seenEvents/0/id',
		);
	});

	it('rejects wrong container types at every persisted level', () => {
		const cases: Array<[unknown, string, string]> = [
			[
				validSettings({ followedPeople: {} }),
				'/followedPeople',
				'array has an invalid type',
			],
			[
				validSettings({ followedPeople: [null] }),
				'/followedPeople/0',
				'object has an invalid type',
			],
			[
				validSettings({
					followedPeople: [validPerson({ trackingStart: null })],
				}),
				'/followedPeople/0/trackingStart',
				'object has an invalid type',
			],
			[
				validSettings({
					followedPeople: [validPerson({ syncState: null })],
				}),
				'/followedPeople/0/syncState',
				'object has an invalid type',
			],
			[
				validSettings({
					followedPeople: [
						validPerson({
							syncState: { seenEvents: null, github: {} },
						}),
					],
				}),
				'/followedPeople/0/syncState/seenEvents',
				'array has an invalid type',
			],
			[
				validSettings({
					followedPeople: [
						validPerson({
							syncState: { seenEvents: [null], github: {} },
						}),
					],
				}),
				'/followedPeople/0/syncState/seenEvents/0',
				'object has an invalid type',
			],
			[
				validSettings({
					followedPeople: [
						validPerson({
							syncState: { seenEvents: [], github: null },
						}),
					],
				}),
				'/followedPeople/0/syncState/github',
				'object has an invalid type',
			],
			[
				validSettings({ githubRequestPolicy: null }),
				'/githubRequestPolicy',
				'object has an invalid type',
			],
		];

		for (const [input, path, message] of cases)
			expectFailure(input, 'invalid-type', path, NOW, message);
	});

	it('rejects missing required fields at every persisted level', () => {
		const cases: Array<[unknown, string, string]> = [
			[
				validSettings({
					followedPeople: [withoutField(validPerson(), 'username')],
				}),
				'/followedPeople/0/username',
				'required field username is missing',
			],
			[
				validSettings({
					followedPeople: [
						withoutField(validPerson(), 'githubAccountId'),
					],
				}),
				'/followedPeople/0/githubAccountId',
				'required field githubAccountId is missing',
			],
			[
				validSettings({
					followedPeople: [withoutField(validPerson(), 'notePath')],
				}),
				'/followedPeople/0/notePath',
				'required field notePath is missing',
			],
			[
				validSettings({
					followedPeople: [
						withoutField(validPerson(), 'trackingStart'),
					],
				}),
				'/followedPeople/0/trackingStart',
				'required field trackingStart is missing',
			],
			[
				validSettings({
					followedPeople: [withoutField(validPerson(), 'syncState')],
				}),
				'/followedPeople/0/syncState',
				'required field syncState is missing',
			],
			[
				validSettings({
					followedPeople: [
						validPerson({
							trackingStart: withoutField(
								{ mode: 'from-date', at: NOW },
								'mode',
							),
						}),
					],
				}),
				'/followedPeople/0/trackingStart/mode',
				'required field mode is missing',
			],
			[
				validSettings({
					followedPeople: [
						validPerson({
							trackingStart: { mode: 'from-date' },
						}),
					],
				}),
				'/followedPeople/0/trackingStart/at',
				'required field at is missing',
			],
			[
				validSettings({
					followedPeople: [
						validPerson({
							syncState: withoutField(
								{ seenEvents: [], github: {} },
								'seenEvents',
							),
						}),
					],
				}),
				'/followedPeople/0/syncState/seenEvents',
				'required field seenEvents is missing',
			],
			[
				validSettings({
					followedPeople: [
						validPerson({ syncState: { seenEvents: [] } }),
					],
				}),
				'/followedPeople/0/syncState/github',
				'required field github is missing',
			],
			[
				validSettings({
					followedPeople: [
						validPerson({
							syncState: {
								seenEvents: [
									withoutField(
										{ id: '1', createdAt: PROVIDER_TIME },
										'id',
									),
								],
								github: {},
							},
						}),
					],
				}),
				'/followedPeople/0/syncState/seenEvents/0/id',
				'required field id is missing',
			],
			[
				validSettings({
					followedPeople: [
						validPerson({
							syncState: {
								seenEvents: [
									withoutField(
										{ id: '1', createdAt: PROVIDER_TIME },
										'createdAt',
									),
								],
								github: {},
							},
						}),
					],
				}),
				'/followedPeople/0/syncState/seenEvents/0/createdAt',
				'required field createdAt is missing',
			],
		];

		for (const [input, path, message] of cases)
			expectFailure(input, 'missing-field', path, NOW, message);
	});

	it('reports missing nested fields in schema order', () => {
		expectFailure(
			validSettings({
				followedPeople: [
					validPerson({ syncState: { seenEvents: [] } }),
				],
			}),
			'missing-field',
			'/followedPeople/0/syncState/github',
		);
	});

	it('rejects unexpected fields at every persisted object level', () => {
		const cases: Array<[unknown, string]> = [
			[
				validSettings({
					followedPeople: [
						validPerson({
							trackingStart: {
								mode: 'from-now',
								at: NOW,
								extra: true,
							},
						}),
					],
				}),
				'/followedPeople/0/trackingStart/extra',
			],
			[
				validSettings({
					followedPeople: [
						validPerson({
							syncState: {
								lastAttemptAt: NOW,
								seenEvents: [
									{ id: '1', createdAt: PROVIDER_TIME },
								],
								github: {},
								extra: true,
							},
						}),
					],
				}),
				'/followedPeople/0/syncState/extra',
			],
			[
				validSettings({
					followedPeople: [
						validPerson({
							syncState: {
								seenEvents: [
									{
										id: '1',
										createdAt: PROVIDER_TIME,
										extra: true,
									},
								],
								github: {},
							},
						}),
					],
				}),
				'/followedPeople/0/syncState/seenEvents/0/extra',
			],
			[
				validSettings({
					followedPeople: [
						validPerson({
							syncState: {
								seenEvents: [
									{ id: '1', createdAt: PROVIDER_TIME },
								],
								github: { extra: true },
							},
						}),
					],
				}),
				'/followedPeople/0/syncState/github/extra',
			],
		];

		for (const [input, path] of cases)
			expectFailure(input, 'unexpected-field', path);
	});

	it('reports nested unexpected fields before known-field validation', () => {
		expectFailure(
			validSettings({
				followedPeople: [
					validPerson({
						trackingStart: { mode: 'later', ['\u0000']: true },
					}),
				],
			}),
			'unexpected-field',
			'/followedPeople/0/trackingStart/\u0000',
		);
	});

	it('checks dataset uniqueness in the documented order', () => {
		expectFailure(
			validSettings({
				followedPeople: [
					validPerson({ notePath: 'People/one.md' }),
					validPerson({
						username: 'OCTOCAT',
						githubAccountId: '2',
						notePath: 'People/two.md',
					}),
				],
			}),
			'duplicate-username',
			'/followedPeople/1/username',
		);
		expectFailure(
			validSettings({
				followedPeople: [
					validPerson({ notePath: 'People/one.md' }),
					validPerson({
						username: 'two',
						githubAccountId: '583231',
						notePath: 'People/two.md',
					}),
				],
			}),
			'duplicate-github-account-id',
			'/followedPeople/1/githubAccountId',
		);
		expectFailure(
			validSettings({
				followedPeople: [
					validPerson({ username: 'one', notePath: 'People/one.md' }),
					validPerson({
						username: 'two',
						githubAccountId: '2',
						notePath: 'people/ONE.md',
					}),
				],
			}),
			'duplicate-note-path',
			'/followedPeople/1/notePath',
		);
	});
});

describe('draft note-path canonicalization', () => {
	it('normalizes only permitted harmless syntax', () => {
		expect(canonicalizeDraftNotePath('People\\\\./octocat.md')).toEqual({
			ok: true,
			value: 'People/octocat.md',
		});
		expect(canonicalizeDraftNotePath('People//octocat.md')).toEqual({
			ok: true,
			value: 'People/octocat.md',
		});
	});

	it('rejects prohibited raw path forms before normalization', () => {
		for (const path of [
			'',
			'/People/octocat.md',
			'\\\\server\\share\\octocat.md',
			'C:foo.md',
			'C:/foo.md',
			'C:\\foo.md',
			'People/../octocat.md',
			'People/octocat.md/',
			'People/octocat.MD',
			`People/octocat${String.fromCharCode(0)}.md`,
		]) {
			const result = canonicalizeDraftNotePath(path);
			expect(result).toMatchObject({
				ok: false,
				error: { code: 'invalid-note-path' },
			});
		}
	});
});

describe('SettingsApplication candidate saves', () => {
	function candidate(): DevRadarSettingsV4 {
		return {
			schemaVersion: 4,
			followedPeople: [],
			enabledActivityFamilies: [...ACTIVITY_FAMILIES],
			automaticSync: createDefaultAutomaticSyncSettings(),
			githubRequestPolicy: {
				rateLimitNotBefore: '2026-08-21T00:00:00.000Z',
			},
		};
	}

	function application(
		persistence: SettingsPersistence,
	): SettingsApplication {
		return new SettingsApplication(
			persistence,
			() => true,
			createApplicationMutationGuard(),
		);
	}

	it('makes a saved complete candidate authoritative after persistence', async () => {
		const initial = createEmptySettingsV4();
		const next = candidate();
		const persistence: SettingsPersistence = {
			load: async () => ({
				kind: 'loaded',
				settings: initial,
				needsMigration: false,
			}),
			save: async (value) => ({
				kind: 'saved',
				settings: value as DevRadarSettingsV4,
			}),
		};
		const settings = application(persistence);
		await settings.load();

		const result = await settings.saveCandidate(next);

		expect(result).toEqual({ kind: 'saved', settings: next });
		expect(settings.getSettingsState()).toEqual({
			kind: 'ready',
			settings: next,
		});
	});

	it('enters recovery without exposing a failed candidate', async () => {
		const initial = createEmptySettingsV4();
		const next = candidate();
		const persistence: SettingsPersistence = {
			load: async () => ({
				kind: 'loaded',
				settings: initial,
				needsMigration: false,
			}),
			save: async () => ({ kind: 'write-failure' }),
		};
		const settings = application(persistence);
		await settings.load();

		const result = await settings.saveCandidate(next);

		expect(result).toEqual({ kind: 'write-failure' });
		expect(settings.getSettingsState()).toEqual({
			kind: 'recovery',
			diagnostic: { kind: 'write-failure' },
		});
	});

	it('normalizes a thrown persistence failure into recovery', async () => {
		const persistence: SettingsPersistence = {
			load: async () => ({
				kind: 'loaded',
				settings: createEmptySettingsV4(),
				needsMigration: false,
			}),
			save: async () => {
				throw new Error('private persistence detail');
			},
		};
		const settings = application(persistence);
		await settings.load();

		const result = await settings.saveCandidate(candidate());

		expect(result).toEqual({ kind: 'internal-failure' });
		expect(settings.getSettingsState()).toEqual({
			kind: 'recovery',
			diagnostic: { kind: 'internal-failure' },
		});
	});

	it('serializes direct candidate saves with other application mutations', async () => {
		const events: string[] = [];
		let release!: () => void;
		const blocked = new Promise<void>((resolve) => {
			release = resolve;
		});
		const guard = createApplicationMutationGuard();
		const persistence: SettingsPersistence = {
			load: async () => ({
				kind: 'loaded',
				settings: createEmptySettingsV4(),
				needsMigration: false,
			}),
			save: async (value) => {
				events.push('save-start');
				await blocked;
				events.push('save-end');
				return { kind: 'saved', settings: value as DevRadarSettingsV4 };
			},
		};
		const settings = new SettingsApplication(
			persistence,
			() => true,
			guard,
		);
		await settings.load();

		const save = settings.saveCandidate(candidate());
		const otherMutation = guard.run(async () => {
			events.push('other');
		});

		await Promise.resolve();
		expect(events).toEqual(['save-start']);
		release();
		await Promise.all([save, otherMutation]);

		expect(events).toEqual(['save-start', 'save-end', 'other']);
	});

	it('persists a legacy load before exposing ready runtime state', async () => {
		const migrated = createEmptySettingsV4();
		const saved: DevRadarSettingsV4[] = [];
		let stateDuringMigration: SettingsRuntimeState | undefined;
		const persistence: SettingsPersistence = {
			load: async () => ({
				kind: 'loaded',
				settings: migrated,
				needsMigration: true,
			}),
			save: async (value) => {
				saved.push(value as DevRadarSettingsV4);
				stateDuringMigration = settings.getSettingsState();
				return { kind: 'saved', settings: value as DevRadarSettingsV4 };
			},
		};
		const settings = application(persistence);

		await settings.load();

		expect(saved).toEqual([migrated]);
		expect(stateDuringMigration?.kind).toBe('recovery');
		expect(settings.getSettingsState()).toEqual({
			kind: 'ready',
			settings: migrated,
		});
	});

	it('blocks readiness when legacy migration cannot be persisted', async () => {
		const persistence: SettingsPersistence = {
			load: async () => ({
				kind: 'loaded',
				settings: createEmptySettingsV4(),
				needsMigration: true,
			}),
			save: async () => ({ kind: 'write-failure' }),
		};
		const settings = application(persistence);

		await settings.load();

		expect(settings.getSettingsState()).toEqual({
			kind: 'recovery',
			diagnostic: { kind: 'write-failure' },
		});
	});

	it('updates only activity families from the current authoritative settings', async () => {
		const initial: DevRadarSettingsV4 = {
			...createEmptySettingsV4(),
			automaticSync: {
				...createDefaultAutomaticSyncSettings(),
				syncOnStartup: true,
				periodicSyncIntervalMinutes: 240,
				reportedUnresolvedConditions: ['provider-rate-limit'],
			},
			followedPeople: [
				{
					username: 'octocat',
					githubAccountId: '583231',
					notePath: 'People/octocat.md',
					trackingStart: {
						mode: 'from-date',
						at: '2026-08-01T00:00:00.000Z',
					},
					syncState: {
						lastAttemptAt: '2026-08-20T10:00:00.000Z',
						lastSuccessfulSyncAt: '2026-08-20T10:01:00.000Z',
						seenEvents: [
							{ id: '123', createdAt: '2026-08-19T12:00:00Z' },
						],
						github: {
							pollNotBefore: '2026-08-20T11:00:00.000Z',
						},
					},
				},
			],
			githubRequestPolicy: {
				rateLimitNotBefore: '2026-08-21T00:00:00.000Z',
			},
		};
		let saved!: DevRadarSettingsV4;
		const persistence: SettingsPersistence = {
			load: async () => ({
				kind: 'loaded',
				settings: initial,
				needsMigration: false,
			}),
			save: async (value) => {
				saved = value as DevRadarSettingsV4;
				return { kind: 'saved', settings: saved };
			},
		};
		const settings = application(persistence);
		await settings.load();

		const result = await settings.saveActivityFamilies(['push']);

		expect(result).toEqual({ kind: 'saved', settings: saved });
		expect(saved).toEqual({
			...initial,
			enabledActivityFamilies: ['push'],
		});
		expect(saved.automaticSync).toEqual(initial.automaticSync);
	});

	it('saves automatic preferences from current settings and clears suppression only when notice preference changes', async () => {
		const initial: DevRadarSettingsV4 = {
			...createEmptySettingsV4(),
			automaticSync: {
				...createDefaultAutomaticSyncSettings(),
				periodicSyncEnabled: true,
				periodicSyncIntervalMinutes: 120,
				reportedUnresolvedConditions: ['person-failure'],
			},
		};
		const saved: DevRadarSettingsV4[] = [];
		const persistence: SettingsPersistence = {
			load: async () => ({
				kind: 'loaded',
				settings: initial,
				needsMigration: false,
			}),
			save: async (value) => {
				const candidate = value as DevRadarSettingsV4;
				saved.push(candidate);
				return { kind: 'saved', settings: candidate };
			},
		};
		const settings = application(persistence);
		await settings.load();

		const first = await settings.saveAutomaticPreferences({
			periodicSyncEnabled: false,
		});
		const second = await settings.saveAutomaticPreferences({
			noticePreference: 'all-results',
		});

		expect(first.kind).toBe('saved');
		expect(second.kind).toBe('saved');
		expect(saved.map((candidate) => candidate.automaticSync)).toEqual([
			{
				...initial.automaticSync,
				periodicSyncEnabled: false,
			},
			{
				...initial.automaticSync,
				periodicSyncEnabled: false,
				noticePreference: 'all-results',
				reportedUnresolvedConditions: [],
			},
		]);
	});

	it('ignores stale status fields on a wider preference change object', async () => {
		const currentStatus = {
			observedAt: NOW,
			triggerSequence: 2,
			trigger: 'periodic' as const,
			result: 'updated' as const,
			updatedCount: 1,
			unchangedCount: 0,
			failedCount: 0,
			skippedCount: 0,
			unattemptedCount: 0,
			conditions: [],
		};
		const initial: DevRadarSettingsV4 = {
			...createEmptySettingsV4(),
			automaticSync: {
				...createDefaultAutomaticSyncSettings(),
				lastAutomaticSync: currentStatus,
				reportedUnresolvedConditions: ['person-failure'],
			},
		};
		let saved: DevRadarSettingsV4 | undefined;
		const persistence: SettingsPersistence = {
			load: async () => ({
				kind: 'loaded',
				settings: initial,
				needsMigration: false,
			}),
			save: async (value) => {
				saved = value as DevRadarSettingsV4;
				return { kind: 'saved', settings: saved };
			},
		};
		const settings = application(persistence);
		await settings.load();

		const widerChange = {
			syncOnStartup: true,
			lastAutomaticSync: { ...currentStatus, triggerSequence: 1 },
			reportedUnresolvedConditions: [],
		};
		await settings.saveAutomaticPreferences(widerChange);

		expect(saved?.automaticSync).toEqual({
			...initial.automaticSync,
			syncOnStartup: true,
		});
	});

	it('merges overlapping automatic preference changes in the shared mutation guard', async () => {
		const initial = createEmptySettingsV4();
		const saved: DevRadarSettingsV4[] = [];
		let signalFirstSave!: () => void;
		let releaseFirstSave!: () => void;
		const firstSaveStarted = new Promise<void>((resolve) => {
			signalFirstSave = resolve;
		});
		const firstSaveBlocked = new Promise<void>((resolve) => {
			releaseFirstSave = resolve;
		});
		const persistence: SettingsPersistence = {
			load: async () => ({
				kind: 'loaded',
				settings: initial,
				needsMigration: false,
			}),
			save: async (value) => {
				const candidate = value as DevRadarSettingsV4;
				saved.push(candidate);
				if (saved.length === 1) {
					signalFirstSave();
					await firstSaveBlocked;
				}
				return { kind: 'saved', settings: candidate };
			},
		};
		const settings = application(persistence);
		await settings.load();

		const startupSave = settings.saveAutomaticPreferences({
			syncOnStartup: true,
		});
		await firstSaveStarted;
		const periodicSave = settings.saveAutomaticPreferences({
			periodicSyncEnabled: true,
		});
		await Promise.resolve();
		expect(saved).toHaveLength(1);
		releaseFirstSave();
		await Promise.all([startupSave, periodicSave]);

		expect(saved.map((candidate) => candidate.automaticSync)).toEqual([
			{
				...initial.automaticSync,
				syncOnStartup: true,
			},
			{
				...initial.automaticSync,
				syncOnStartup: true,
				periodicSyncEnabled: true,
			},
		]);
	});

	it('does not publish automatic preferences when persistence fails', async () => {
		const initial = createEmptySettingsV4();
		const persistence: SettingsPersistence = {
			load: async () => ({
				kind: 'loaded',
				settings: initial,
				needsMigration: false,
			}),
			save: async () => ({ kind: 'write-failure' }),
		};
		const settings = application(persistence);
		await settings.load();

		const result = await settings.saveAutomaticPreferences({
			syncOnStartup: true,
		});

		expect(result).toEqual({ kind: 'write-failure' });
		expect(settings.getSettingsState()).toEqual({
			kind: 'recovery',
			diagnostic: { kind: 'write-failure' },
		});
	});

	it('keeps newer automatic status while applying condition resolution from an older run', async () => {
		const latestStatus = {
			observedAt: NOW,
			triggerSequence: 5,
			trigger: 'periodic' as const,
			result: 'updated' as const,
			updatedCount: 1,
			unchangedCount: 0,
			failedCount: 0,
			skippedCount: 0,
			unattemptedCount: 0,
			conditions: [],
		};
		const initial: DevRadarSettingsV4 = {
			...createEmptySettingsV4(),
			automaticSync: {
				...createDefaultAutomaticSyncSettings(),
				lastAutomaticSync: latestStatus,
				reportedUnresolvedConditions: [
					'person-failure',
					'provider-rate-limit',
				],
			},
		};
		const saved: DevRadarSettingsV4[] = [];
		const persistence: SettingsPersistence = {
			load: async () => ({
				kind: 'loaded',
				settings: initial,
				needsMigration: false,
			}),
			save: async (value) => {
				const candidate = value as DevRadarSettingsV4;
				saved.push(candidate);
				return { kind: 'saved', settings: candidate };
			},
		};
		const settings = application(persistence);
		await settings.load();

		const result = await settings.applyAutomaticSyncUpdate({
			status: {
				observedAt: NOW,
				triggerSequence: 4,
				trigger: 'startup',
				result: 'empty',
				updatedCount: 0,
				unchangedCount: 0,
				failedCount: 0,
				skippedCount: 0,
				conditions: [],
			},
			resolvedConditions: ['person-failure'],
		});

		expect(result.kind).toBe('saved');
		expect(saved).toHaveLength(1);
		expect(saved[0]?.automaticSync.lastAutomaticSync).toEqual(latestStatus);
		expect(saved[0]?.automaticSync.reportedUnresolvedConditions).toEqual([
			'provider-rate-limit',
		]);
	});

	it('rejects inconsistent automatic status before persistence', async () => {
		const saved: DevRadarSettingsV4[] = [];
		const persistence: SettingsPersistence = {
			load: async () => ({
				kind: 'loaded',
				settings: createEmptySettingsV4(),
				needsMigration: false,
			}),
			save: async (value) => {
				const candidate = value as DevRadarSettingsV4;
				saved.push(candidate);
				return { kind: 'saved', settings: candidate };
			},
		};
		const settings = application(persistence);
		await settings.load();

		const result = await settings.applyAutomaticSyncUpdate({
			status: {
				observedAt: NOW,
				triggerSequence: 1,
				trigger: 'startup',
				result: 'empty',
				updatedCount: 1,
				unchangedCount: 0,
				failedCount: 0,
				skippedCount: 0,
				conditions: [],
			},
			resolvedConditions: [],
		});

		expect(result).toEqual({ kind: 'internal-failure' });
		expect(saved).toHaveLength(0);
	});

	it('validates status updates against current settings time, not an older trigger time', async () => {
		const today = new Date().toISOString().slice(0, 10);
		const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000)
			.toISOString()
			.slice(0, 10);
		const initial: DevRadarSettingsV4 = {
			...createEmptySettingsV4(),
			followedPeople: [
				{
					username: 'octocat',
					githubAccountId: '42',
					notePath: 'People/octocat.md',
					trackingStart: {
						mode: 'from-date',
						at: `${today}T00:00:00.000Z`,
					},
					syncState: createEmptyPersonSyncState(),
				},
			],
		};
		const persistence: SettingsPersistence = {
			load: async () => ({
				kind: 'loaded',
				settings: initial,
				needsMigration: false,
			}),
			save: async (value) => ({
				kind: 'saved',
				settings: value as DevRadarSettingsV4,
			}),
		};
		const settings = application(persistence);
		await settings.load();

		const result = await settings.applyAutomaticSyncUpdate({
			status: {
				observedAt: `${yesterday}T23:59:59.000Z`,
				triggerSequence: 1,
				trigger: 'periodic',
				result: 'busy',
				updatedCount: 0,
				unchangedCount: 0,
				failedCount: 0,
				skippedCount: 0,
				conditions: [],
			},
			resolvedConditions: [],
		});

		expect(result.kind).toBe('saved');
	});

	it('applies manual condition resolution without replacing automatic status', async () => {
		const latestStatus = {
			observedAt: NOW,
			triggerSequence: 7,
			trigger: 'periodic' as const,
			result: 'failed' as const,
			updatedCount: 0,
			unchangedCount: 0,
			failedCount: 1,
			skippedCount: 0,
			conditions: ['person-failure' as const],
		};
		const initial: DevRadarSettingsV4 = {
			...createEmptySettingsV4(),
			automaticSync: {
				...createDefaultAutomaticSyncSettings(),
				lastAutomaticSync: latestStatus,
				reportedUnresolvedConditions: ['person-failure'],
			},
		};
		const saved: DevRadarSettingsV4[] = [];
		const persistence: SettingsPersistence = {
			load: async () => ({
				kind: 'loaded',
				settings: initial,
				needsMigration: false,
			}),
			save: async (value) => {
				const candidate = value as DevRadarSettingsV4;
				saved.push(candidate);
				return { kind: 'saved', settings: candidate };
			},
		};
		const settings = application(persistence);
		await settings.load();

		await settings.applyResolvedConditionsWithinMutation([
			'person-failure',
		]);

		expect(saved[0]?.automaticSync.lastAutomaticSync).toEqual(latestStatus);
		expect(saved[0]?.automaticSync.reportedUnresolvedConditions).toEqual(
			[],
		);
	});
});
