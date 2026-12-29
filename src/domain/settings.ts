import {
	ACTIVITY_FAMILIES,
	canonicalizeEventId,
	canonicalizeTimestamp,
	type ActivityFamily,
	type TrackingStart,
} from './activity';
import {
	isCanonicalGitHubUsername,
	isCanonicalPositiveDecimalString,
} from './primitives';

export type DevRadarSettingsV1 = {
	readonly schemaVersion: 1;
	readonly followedPeople: FollowedPersonV1[];
	readonly githubRequestPolicy?: GitHubRequestPolicyV1;
};

export type LegacyActivityFamily = 'push' | 'pull-request' | 'issue';

const LEGACY_ACTIVITY_FAMILIES = [
	'push',
	'pull-request',
	'issue',
] as const satisfies readonly ActivityFamily[];

export type DevRadarSettingsV2 = {
	readonly schemaVersion: 2;
	readonly followedPeople: FollowedPersonV1[];
	readonly githubRequestPolicy?: GitHubRequestPolicyV1;
	readonly enabledActivityFamilies: LegacyActivityFamily[];
};

export type DevRadarSettingsV3 = {
	readonly schemaVersion: 3;
	readonly followedPeople: FollowedPersonV1[];
	readonly githubRequestPolicy?: GitHubRequestPolicyV1;
	readonly enabledActivityFamilies: ActivityFamily[];
};

export type AutomaticSyncCondition =
	| 'person-failure'
	| 'provider-rate-limit'
	| 'provider-incompatibility'
	| 'settings-recovery';

export type AutomaticSyncStop = {
	readonly kind:
		| 'provider-policy'
		| 'provider-rate-limit'
		| 'provider-incompatibility'
		| 'settings-recovery'
		| 'run-failure';
	readonly reason?:
		| 'unsupported-platform'
		| 'settings-not-ready'
		| 'configuration'
		| 'internal';
	readonly skippedCount?: number;
	readonly unattemptedCount?: number;
	readonly nextPermittedAt?: string;
};

export type AutomaticSyncResultStatus = {
	readonly observedAt: string;
	readonly triggerSequence: number;
	readonly trigger: 'startup' | 'periodic';
	readonly result:
		| 'updated'
		| 'partial'
		| 'unchanged'
		| 'failed'
		| 'skipped'
		| 'busy'
		| 'empty';
	readonly updatedCount: number;
	readonly unchangedCount: number;
	readonly failedCount: number;
	readonly skippedCount: number;
	readonly unattemptedCount?: number;
	readonly stop?: AutomaticSyncStop;
	readonly conditions: AutomaticSyncCondition[];
};

export type AutomaticSyncSettingsV1 = {
	readonly syncOnStartup: boolean;
	readonly periodicSyncEnabled: boolean;
	readonly periodicSyncIntervalMinutes: 30 | 60 | 120 | 240;
	readonly noticePreference:
		| 'disabled'
		| 'failures-and-warnings'
		| 'updates-and-warnings'
		| 'all-results';
	readonly lastAutomaticSync?: AutomaticSyncResultStatus;
	readonly reportedUnresolvedConditions: AutomaticSyncCondition[];
};

export type DevRadarSettingsV4 = {
	readonly schemaVersion: 4;
	readonly followedPeople: FollowedPersonV1[];
	readonly githubRequestPolicy?: GitHubRequestPolicyV1;
	readonly enabledActivityFamilies: ActivityFamily[];
	readonly automaticSync: AutomaticSyncSettingsV1;
};

export type FollowedPersonV1 = {
	readonly username: string;
	readonly githubAccountId: string;
	readonly notePath: string;
	readonly trackingStart: TrackingStart;
	readonly syncState: PersonSyncState;
};

export type GitHubRequestPolicyV1 = {
	readonly rateLimitNotBefore?: string;
};

export type PersonSyncState = {
	readonly lastAttemptAt?: string;
	readonly lastSuccessfulSyncAt?: string;
	readonly seenEvents: SeenEventV1[];
	readonly github: GitHubSyncStateV1;
};

export type SeenEventV1 = {
	readonly id: string;
	readonly createdAt: string;
};

export type GitHubSyncStateV1 = {
	readonly pollNotBefore?: string;
};

export type CanonicalPluginTimestamp = string & {
	readonly __brand: 'plugin-timestamp';
};

export type SchemaV1ValidationCode =
	| 'invalid-type'
	| 'unexpected-field'
	| 'missing-field'
	| 'invalid-schema-version'
	| 'unsupported-schema-version'
	| 'invalid-username'
	| 'invalid-github-account-id'
	| 'invalid-note-path'
	| 'noncanonical-note-path'
	| 'invalid-plugin-timestamp'
	| 'noncanonical-plugin-timestamp'
	| 'invalid-provider-timestamp'
	| 'noncanonical-provider-timestamp'
	| 'invalid-tracking-start'
	| 'future-from-date'
	| 'invalid-provider-event-id'
	| 'duplicate-username'
	| 'duplicate-github-account-id'
	| 'duplicate-note-path'
	| 'duplicate-seen-event-id'
	| 'invalid-activity-family'
	| 'duplicate-activity-family'
	| 'noncanonical-activity-family-order'
	| 'invalid-automatic-sync-value'
	| 'duplicate-automatic-sync-condition'
	| 'inconsistent-automatic-sync-status';

export type SchemaV1ValidationError = {
	readonly code: SchemaV1ValidationCode;
	readonly path: string;
	readonly message: string;
};

export type SchemaV1ValidationResult<T> =
	| { readonly ok: true; readonly value: T }
	| { readonly ok: false; readonly error: SchemaV1ValidationError };

type RecordView = {
	readonly input: object;
	readonly keys: readonly string[];
	readonly hasOwnKeys: boolean;
};

type ArrayView = {
	readonly input: unknown[];
	readonly length: number;
};

const PLUGIN_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const success = <T>(value: T): SchemaV1ValidationResult<T> => ({
	ok: true,
	value,
});

const failure = <T>(
	code: SchemaV1ValidationCode,
	path: string,
	message: string,
): SchemaV1ValidationResult<T> => ({
	ok: false,
	error: { code, path, message },
});

function error(
	code: SchemaV1ValidationCode,
	path: string,
	message: string,
): SchemaV1ValidationError {
	return { code, path, message };
}

function fieldPath(path: string, field: string): string {
	return `${path}/${field.replaceAll('~', '~0').replaceAll('/', '~1')}`;
}

function indexPath(path: string, index: number): string {
	return `${path}/${index}`;
}

function invalidType(
	path: string,
	description: string,
): SchemaV1ValidationError {
	return error('invalid-type', path, `${description} has an invalid type`);
}

function containsForbiddenControl(input: string): boolean {
	return Array.from(input).some((character) => {
		const code = character.codePointAt(0) ?? 0;
		return (code >= 0 && code <= 0x1f) || code === 0x7f;
	});
}

function inspectRecord(
	input: unknown,
	path: string,
	allowed: readonly string[],
	required: readonly string[],
): RecordView | SchemaV1ValidationError {
	try {
		if (input === null || typeof input !== 'object' || Array.isArray(input))
			return invalidType(path, 'object');

		const objectInput = input;
		const prototype = Reflect.getPrototypeOf(objectInput);
		if (prototype !== Object.prototype && prototype !== null)
			return invalidType(path, 'object');

		const ownKeys = Reflect.ownKeys(objectInput);
		if (ownKeys.some((key) => typeof key === 'symbol'))
			return invalidType(path, 'object with symbol keys');

		const allStringKeys = ownKeys
			.filter((key): key is string => typeof key === 'string')
			.sort();
		const unknown = allStringKeys.find((key) => !allowed.includes(key));
		if (unknown)
			return error(
				'unexpected-field',
				fieldPath(path, unknown),
				'unexpected field',
			);

		const keys = Object.keys(objectInput).sort();
		const missing = required.find((key) => !keys.includes(key));
		if (missing)
			return error(
				'missing-field',
				fieldPath(path, missing),
				`required field ${missing} is missing`,
			);

		return {
			input: objectInput,
			keys,
			hasOwnKeys: ownKeys.length > 0,
		};
	} catch {
		return invalidType(path, 'object');
	}
}

function hasField(view: RecordView, field: string): boolean {
	return view.keys.includes(field);
}

function readField(
	view: RecordView,
	field: string,
	path: string,
): SchemaV1ValidationResult<unknown> {
	try {
		const descriptor = Object.getOwnPropertyDescriptor(view.input, field);
		if (!descriptor || !('value' in descriptor))
			return failure(
				'invalid-type',
				fieldPath(path, field),
				'property has an invalid type',
			);
		return success(descriptor.value);
	} catch {
		return failure(
			'invalid-type',
			fieldPath(path, field),
			'property has an invalid type',
		);
	}
}

function inspectArray(
	input: unknown,
	path: string,
): ArrayView | SchemaV1ValidationError {
	try {
		if (!Array.isArray(input)) return invalidType(path, 'array');

		const array = input as unknown[];
		if (Object.getPrototypeOf(array) !== Array.prototype)
			return invalidType(path, 'array');
		const length = array.length;
		const ownKeys = Reflect.ownKeys(array);
		if (ownKeys.some((key) => typeof key === 'symbol'))
			return invalidType(path, 'array with symbol keys');
		const keys = ownKeys.filter(
			(key): key is string => key !== 'length' && typeof key === 'string',
		);
		const unexpected = keys.find((key) => {
			if (!/^\d+$/.test(key)) return true;
			const index = Number(key);
			return (
				String(index) !== key ||
				!Number.isSafeInteger(index) ||
				index >= length
			);
		});
		if (unexpected)
			return error(
				'unexpected-field',
				fieldPath(path, unexpected),
				'unexpected array field',
			);
		return { input: array, length };
	} catch {
		return invalidType(path, 'array');
	}
}

function readArrayItem(
	view: ArrayView,
	index: number,
	path: string,
): SchemaV1ValidationResult<unknown> {
	try {
		const descriptor = Object.getOwnPropertyDescriptor(
			view.input,
			String(index),
		);
		if (!descriptor || !('value' in descriptor))
			return failure(
				'invalid-type',
				indexPath(path, index),
				'array item has an invalid type',
			);
		return success(descriptor.value);
	} catch {
		return failure(
			'invalid-type',
			indexPath(path, index),
			'array item has an invalid type',
		);
	}
}

function isUnpairedSurrogate(input: string): boolean {
	for (let index = 0; index < input.length; index += 1) {
		const code = input.charCodeAt(index);
		if (code >= 0xd800 && code <= 0xdbff) {
			const next = input.charCodeAt(index + 1);
			if (Number.isNaN(next) || next < 0xdc00 || next > 0xdfff)
				return true;
			index += 1;
		} else if (code >= 0xdc00 && code <= 0xdfff) return true;
	}
	return false;
}

function canonicalizeNotePath(
	input: unknown,
): SchemaV1ValidationResult<string> {
	if (
		typeof input !== 'string' ||
		input.length === 0 ||
		containsForbiddenControl(input) ||
		isUnpairedSurrogate(input) ||
		input.startsWith('/') ||
		input.startsWith('\\') ||
		/^[A-Za-z]:/.test(input) ||
		input.endsWith('/') ||
		input.endsWith('\\')
	)
		return failure('invalid-note-path', '', 'note path is invalid');

	const parts = input.replaceAll('\\', '/').split('/');
	const normalized: string[] = [];
	for (const part of parts) {
		if (part === '..')
			return failure('invalid-note-path', '', 'note path is invalid');
		if (part === '' || part === '.') continue;
		normalized.push(part);
	}
	const result = normalized.join('/');
	if (!result || !result.endsWith('.md'))
		return failure('invalid-note-path', '', 'note path is invalid');
	return success(result);
}

export function canonicalizeDraftNotePath(
	input: unknown,
): SchemaV1ValidationResult<string> {
	return canonicalizeNotePath(input);
}

function validatePersistedNotePath(
	input: unknown,
	path: string,
): SchemaV1ValidationResult<string> {
	const canonical = canonicalizeNotePath(input);
	if (!canonical.ok)
		return failure('invalid-note-path', path, 'note path is invalid');
	if (canonical.value !== input)
		return failure(
			'noncanonical-note-path',
			path,
			'note path is not canonical',
		);
	return canonical;
}

function validateProviderTimestamp(
	input: unknown,
	path: string,
): SchemaV1ValidationResult<string> {
	const canonical = canonicalizeTimestamp(input);
	if (!canonical.ok)
		return failure(
			'invalid-provider-timestamp',
			path,
			'provider timestamp is invalid',
		);
	if (canonical.value !== input)
		return failure(
			'noncanonical-provider-timestamp',
			path,
			'provider timestamp is not canonical',
		);
	return success(input as string);
}

export function validateCanonicalPluginTimestamp(
	input: unknown,
	path = '',
): SchemaV1ValidationResult<CanonicalPluginTimestamp> {
	const canonical = canonicalizeTimestamp(input);
	if (!canonical.ok)
		return failure(
			'invalid-plugin-timestamp',
			path,
			'plugin timestamp is invalid',
		);
	if (typeof input !== 'string' || !PLUGIN_TIMESTAMP.test(input))
		return failure(
			'noncanonical-plugin-timestamp',
			path,
			'plugin timestamp is not canonical',
		);
	return success(input as CanonicalPluginTimestamp);
}

function validatePluginTimestamp(
	input: unknown,
	path: string,
): SchemaV1ValidationResult<string> {
	return validateCanonicalPluginTimestamp(input, path);
}

function validateOptionalPluginTimestamp(
	view: RecordView,
	field: string,
	path: string,
): SchemaV1ValidationResult<string | undefined> {
	if (!hasField(view, field)) return success(undefined);
	const value = readField(view, field, path);
	if (!value.ok) return value;
	return validatePluginTimestamp(value.value, fieldPath(path, field));
}

function validateSeenEvents(
	input: unknown,
	path: string,
): SchemaV1ValidationResult<SeenEventV1[]> {
	const array = inspectArray(input, path);
	if (!('input' in array)) return { ok: false, error: array };
	const events: SeenEventV1[] = [];
	for (let index = 0; index < array.length; index += 1) {
		const eventPath = indexPath(path, index);
		const item = readArrayItem(array, index, path);
		if (!item.ok) return item;
		const view = inspectRecord(
			item.value,
			eventPath,
			['id', 'createdAt'],
			['id', 'createdAt'],
		);
		if (!('input' in view)) return { ok: false, error: view };
		const eventIdValue = readField(view, 'id', eventPath);
		if (!eventIdValue.ok) return eventIdValue;
		const eventId = eventIdValue.value;
		if (typeof eventId !== 'string' || !canonicalizeEventId(eventId).ok)
			return failure(
				'invalid-provider-event-id',
				fieldPath(eventPath, 'id'),
				'provider event ID is invalid',
			);
		const createdAtValue = readField(view, 'createdAt', eventPath);
		if (!createdAtValue.ok) return createdAtValue;
		const createdAt = validateProviderTimestamp(
			createdAtValue.value,
			fieldPath(eventPath, 'createdAt'),
		);
		if (!createdAt.ok) return createdAt;
		events.push({ id: eventId, createdAt: createdAt.value });
	}

	const seen = new Set<string>();
	for (let index = 0; index < events.length; index += 1) {
		const event = events[index];
		if (!event) continue;
		if (seen.has(event.id))
			return failure(
				'duplicate-seen-event-id',
				fieldPath(indexPath(path, index), 'id'),
				'duplicate provider event ID',
			);
		seen.add(event.id);
	}
	return success(events);
}

function validateGitHubState(
	input: unknown,
	path: string,
): SchemaV1ValidationResult<GitHubSyncStateV1> {
	const view = inspectRecord(input, path, ['pollNotBefore'], []);
	if (!('input' in view)) return { ok: false, error: view };
	const pollNotBefore = validateOptionalPluginTimestamp(
		view,
		'pollNotBefore',
		path,
	);
	if (!pollNotBefore.ok) return pollNotBefore;
	return success(
		pollNotBefore.value === undefined
			? {}
			: { pollNotBefore: pollNotBefore.value },
	);
}

function validateSyncState(
	input: unknown,
	path: string,
): SchemaV1ValidationResult<PersonSyncState> {
	const view = inspectRecord(
		input,
		path,
		['lastAttemptAt', 'lastSuccessfulSyncAt', 'seenEvents', 'github'],
		['seenEvents', 'github'],
	);
	if (!('input' in view)) return { ok: false, error: view };
	const lastAttemptAt = validateOptionalPluginTimestamp(
		view,
		'lastAttemptAt',
		path,
	);
	if (!lastAttemptAt.ok) return lastAttemptAt;
	const lastSuccessfulSyncAt = validateOptionalPluginTimestamp(
		view,
		'lastSuccessfulSyncAt',
		path,
	);
	if (!lastSuccessfulSyncAt.ok) return lastSuccessfulSyncAt;
	const seenEventsValue = readField(view, 'seenEvents', path);
	if (!seenEventsValue.ok) return seenEventsValue;
	const seenEvents = validateSeenEvents(
		seenEventsValue.value,
		fieldPath(path, 'seenEvents'),
	);
	if (!seenEvents.ok) return seenEvents;
	const githubValue = readField(view, 'github', path);
	if (!githubValue.ok) return githubValue;
	const github = validateGitHubState(
		githubValue.value,
		fieldPath(path, 'github'),
	);
	if (!github.ok) return github;
	return success({
		...(lastAttemptAt.value === undefined
			? {}
			: { lastAttemptAt: lastAttemptAt.value }),
		...(lastSuccessfulSyncAt.value === undefined
			? {}
			: { lastSuccessfulSyncAt: lastSuccessfulSyncAt.value }),
		seenEvents: seenEvents.value,
		github: github.value,
	});
}

function validateTrackingStart(
	input: unknown,
	path: string,
	currentInstant: string,
): SchemaV1ValidationResult<TrackingStart> {
	const view = inspectRecord(input, path, ['mode', 'at'], ['mode']);
	if (!('input' in view)) return { ok: false, error: view };
	const modeValue = readField(view, 'mode', path);
	if (!modeValue.ok) return modeValue;
	const mode = modeValue.value;
	if (
		mode !== 'from-now' &&
		mode !== 'available-recent' &&
		mode !== 'from-date'
	)
		return failure(
			'invalid-tracking-start',
			fieldPath(path, 'mode'),
			'tracking start mode is invalid',
		);
	if (mode === 'available-recent') {
		if (hasField(view, 'at'))
			return failure(
				'invalid-tracking-start',
				path,
				'available-recent tracking start cannot contain at',
			);
		return success({ mode });
	}
	if (!hasField(view, 'at'))
		return failure(
			'missing-field',
			fieldPath(path, 'at'),
			'required field at is missing',
		);
	const atValue = readField(view, 'at', path);
	if (!atValue.ok) return atValue;
	const at = validatePluginTimestamp(atValue.value, fieldPath(path, 'at'));
	if (!at.ok) return at;
	if (mode === 'from-date' && at.value > currentInstant)
		return failure(
			'future-from-date',
			fieldPath(path, 'at'),
			'from-date cannot be in the future',
		);
	return success({ mode, at: at.value });
}

function validateFollowedPerson(
	input: unknown,
	path: string,
	currentInstant: string,
): SchemaV1ValidationResult<FollowedPersonV1> {
	const view = inspectRecord(
		input,
		path,
		[
			'username',
			'githubAccountId',
			'notePath',
			'trackingStart',
			'syncState',
		],
		[
			'username',
			'githubAccountId',
			'notePath',
			'trackingStart',
			'syncState',
		],
	);
	if (!('input' in view)) return { ok: false, error: view };
	const username = readField(view, 'username', path);
	if (!username.ok) return username;
	if (!isCanonicalGitHubUsername(username.value))
		return failure(
			'invalid-username',
			fieldPath(path, 'username'),
			'username is invalid',
		);
	const githubAccountId = readField(view, 'githubAccountId', path);
	if (!githubAccountId.ok) return githubAccountId;
	if (!isCanonicalPositiveDecimalString(githubAccountId.value))
		return failure(
			'invalid-github-account-id',
			fieldPath(path, 'githubAccountId'),
			'GitHub account ID is invalid',
		);
	const notePathValue = readField(view, 'notePath', path);
	if (!notePathValue.ok) return notePathValue;
	const notePath = validatePersistedNotePath(
		notePathValue.value,
		fieldPath(path, 'notePath'),
	);
	if (!notePath.ok) return notePath;
	const trackingStartValue = readField(view, 'trackingStart', path);
	if (!trackingStartValue.ok) return trackingStartValue;
	const trackingStart = validateTrackingStart(
		trackingStartValue.value,
		fieldPath(path, 'trackingStart'),
		currentInstant,
	);
	if (!trackingStart.ok) return trackingStart;
	const syncStateValue = readField(view, 'syncState', path);
	if (!syncStateValue.ok) return syncStateValue;
	const syncState = validateSyncState(
		syncStateValue.value,
		fieldPath(path, 'syncState'),
	);
	if (!syncState.ok) return syncState;
	return success({
		username: username.value,
		githubAccountId: githubAccountId.value,
		notePath: notePath.value,
		trackingStart: trackingStart.value,
		syncState: syncState.value,
	});
}

function validatePolicy(
	input: unknown,
	path: string,
): SchemaV1ValidationResult<GitHubRequestPolicyV1> {
	const view = inspectRecord(input, path, ['rateLimitNotBefore'], []);
	if (!('input' in view)) return { ok: false, error: view };
	const rateLimitNotBefore = validateOptionalPluginTimestamp(
		view,
		'rateLimitNotBefore',
		path,
	);
	if (!rateLimitNotBefore.ok) return rateLimitNotBefore;
	return success(
		rateLimitNotBefore.value === undefined
			? {}
			: { rateLimitNotBefore: rateLimitNotBefore.value },
	);
}

function validateUniqueness(
	people: readonly FollowedPersonV1[],
): SchemaV1ValidationError | undefined {
	const usernames = new Set<string>();
	for (let index = 0; index < people.length; index += 1) {
		const person = people[index];
		if (!person) continue;
		const key = person.username.toLowerCase();
		if (usernames.has(key))
			return error(
				'duplicate-username',
				fieldPath(indexPath('/followedPeople', index), 'username'),
				'duplicate username',
			);
		usernames.add(key);
	}

	const accountIds = new Set<string>();
	for (let index = 0; index < people.length; index += 1) {
		const person = people[index];
		if (!person) continue;
		if (accountIds.has(person.githubAccountId))
			return error(
				'duplicate-github-account-id',
				fieldPath(
					indexPath('/followedPeople', index),
					'githubAccountId',
				),
				'duplicate GitHub account ID',
			);
		accountIds.add(person.githubAccountId);
	}

	const notePaths = new Set<string>();
	for (let index = 0; index < people.length; index += 1) {
		const person = people[index];
		if (!person) continue;
		const key = person.notePath.toLowerCase();
		if (notePaths.has(key))
			return error(
				'duplicate-note-path',
				fieldPath(indexPath('/followedPeople', index), 'notePath'),
				'duplicate note path',
			);
		notePaths.add(key);
	}
	return undefined;
}

export function createEmptySettingsV1(): DevRadarSettingsV1 {
	return { schemaVersion: 1, followedPeople: [] };
}

export function createEmptySettingsV3(): DevRadarSettingsV3 {
	return {
		schemaVersion: 3,
		followedPeople: [],
		enabledActivityFamilies: [...LEGACY_ACTIVITY_FAMILIES],
	};
}

export function createDefaultAutomaticSyncSettings(): AutomaticSyncSettingsV1 {
	return {
		syncOnStartup: false,
		periodicSyncEnabled: false,
		periodicSyncIntervalMinutes: 60,
		noticePreference: 'failures-and-warnings',
		reportedUnresolvedConditions: [],
	};
}

export function createEmptySettingsV4(): DevRadarSettingsV4 {
	return {
		schemaVersion: 4,
		followedPeople: [],
		enabledActivityFamilies: [...LEGACY_ACTIVITY_FAMILIES],
		automaticSync: createDefaultAutomaticSyncSettings(),
	};
}

export function createEmptyPersonSyncState(): PersonSyncState {
	return { seenEvents: [], github: {} };
}

export function validatePersistedSettingsV1(
	input: unknown,
	currentInstant: string,
): SchemaV1ValidationResult<DevRadarSettingsV1> {
	const result = validatePersistedSettingsVersion(input, currentInstant, 1);
	return result as SchemaV1ValidationResult<DevRadarSettingsV1>;
}

export function validatePersistedSettingsV2(
	input: unknown,
	currentInstant: string,
): SchemaV1ValidationResult<DevRadarSettingsV2> {
	const result = validatePersistedSettingsVersion(input, currentInstant, 2);
	return result as SchemaV1ValidationResult<DevRadarSettingsV2>;
}

export function validatePersistedSettingsV3(
	input: unknown,
	currentInstant: string,
): SchemaV1ValidationResult<DevRadarSettingsV3> {
	const result = validatePersistedSettingsVersion(input, currentInstant, 3);
	return result as SchemaV1ValidationResult<DevRadarSettingsV3>;
}

export function validatePersistedSettingsV4(
	input: unknown,
	currentInstant: string,
): SchemaV1ValidationResult<DevRadarSettingsV4> {
	const current = validatePluginTimestamp(currentInstant, '');
	if (!current.ok) return current;
	const view = inspectRecord(
		input,
		'',
		[
			'schemaVersion',
			'followedPeople',
			'githubRequestPolicy',
			'enabledActivityFamilies',
			'automaticSync',
		],
		[
			'schemaVersion',
			'followedPeople',
			'enabledActivityFamilies',
			'automaticSync',
		],
	);
	if (!('input' in view)) return { ok: false, error: view };
	const version = readField(view, 'schemaVersion', '');
	if (!version.ok) return version;
	if (version.value !== 4)
		return failure(
			typeof version.value === 'number' && version.value > 4
				? 'unsupported-schema-version'
				: 'invalid-schema-version',
			'/schemaVersion',
			'schema version is invalid',
		);
	const automaticValue = readField(view, 'automaticSync', '');
	if (!automaticValue.ok) return automaticValue;
	const automaticSync = validateAutomaticSyncSettings(
		automaticValue.value,
		'/automaticSync',
	);
	if (!automaticSync.ok) return automaticSync;

	const base: Record<string, unknown> = {};
	for (const field of [
		'schemaVersion',
		'followedPeople',
		'githubRequestPolicy',
		'enabledActivityFamilies',
	]) {
		if (!hasField(view, field)) continue;
		const value = readField(view, field, '');
		if (!value.ok) return value;
		base[field] = value.value;
	}
	const validated = validatePersistedSettingsV3(
		{ ...base, schemaVersion: 3 },
		currentInstant,
	);
	if (!validated.ok) {
		if (validated.error.path === '/schemaVersion')
			return failure(
				'invalid-schema-version',
				'/schemaVersion',
				'schema version is invalid',
			);
		return validated;
	}
	return success({
		schemaVersion: 4,
		followedPeople: validated.value.followedPeople,
		...(validated.value.githubRequestPolicy === undefined
			? {}
			: { githubRequestPolicy: validated.value.githubRequestPolicy }),
		enabledActivityFamilies: validated.value.enabledActivityFamilies,
		automaticSync: automaticSync.value,
	});
}

function validateAutomaticSyncSettings(
	input: unknown,
	path: string,
): SchemaV1ValidationResult<AutomaticSyncSettingsV1> {
	const view = inspectRecord(
		input,
		path,
		[
			'syncOnStartup',
			'periodicSyncEnabled',
			'periodicSyncIntervalMinutes',
			'noticePreference',
			'lastAutomaticSync',
			'reportedUnresolvedConditions',
		],
		[
			'syncOnStartup',
			'periodicSyncEnabled',
			'periodicSyncIntervalMinutes',
			'noticePreference',
			'reportedUnresolvedConditions',
		],
	);
	if (!('input' in view)) return { ok: false, error: view };
	const syncOnStartup = readBoolean(view, 'syncOnStartup', path);
	if (!syncOnStartup.ok) return syncOnStartup;
	const periodicSyncEnabled = readBoolean(view, 'periodicSyncEnabled', path);
	if (!periodicSyncEnabled.ok) return periodicSyncEnabled;
	const interval = readField(view, 'periodicSyncIntervalMinutes', path);
	if (!interval.ok) return interval;
	if (![30, 60, 120, 240].includes(interval.value as number))
		return failure(
			'invalid-automatic-sync-value',
			fieldPath(path, 'periodicSyncIntervalMinutes'),
			'periodic sync interval is invalid',
		);
	const noticePreference = readEnum(view, 'noticePreference', path, [
		'disabled',
		'failures-and-warnings',
		'updates-and-warnings',
		'all-results',
	]);
	if (!noticePreference.ok) return noticePreference;
	const reportedValue = readField(view, 'reportedUnresolvedConditions', path);
	if (!reportedValue.ok) return reportedValue;
	const reported = validateConditions(
		reportedValue.value,
		fieldPath(path, 'reportedUnresolvedConditions'),
	);
	if (!reported.ok) return reported;
	let lastAutomaticSync: AutomaticSyncResultStatus | undefined;
	if (hasField(view, 'lastAutomaticSync')) {
		const statusValue = readField(view, 'lastAutomaticSync', path);
		if (!statusValue.ok) return statusValue;
		const status = validateAutomaticSyncStatus(
			statusValue.value,
			fieldPath(path, 'lastAutomaticSync'),
		);
		if (!status.ok) return status;
		lastAutomaticSync = status.value;
	}
	return success({
		syncOnStartup: syncOnStartup.value,
		periodicSyncEnabled: periodicSyncEnabled.value,
		periodicSyncIntervalMinutes: interval.value as 30 | 60 | 120 | 240,
		noticePreference: noticePreference.value,
		...(lastAutomaticSync === undefined ? {} : { lastAutomaticSync }),
		reportedUnresolvedConditions: reported.value,
	});
}

function validateAutomaticSyncStatus(
	input: unknown,
	path: string,
): SchemaV1ValidationResult<AutomaticSyncResultStatus> {
	const fields = [
		'observedAt',
		'triggerSequence',
		'trigger',
		'result',
		'updatedCount',
		'unchangedCount',
		'failedCount',
		'skippedCount',
		'unattemptedCount',
		'stop',
		'conditions',
	];
	const view = inspectRecord(input, path, fields, [
		'observedAt',
		'triggerSequence',
		'trigger',
		'result',
		'updatedCount',
		'unchangedCount',
		'failedCount',
		'skippedCount',
		'conditions',
	]);
	if (!('input' in view)) return { ok: false, error: view };
	const observed = readField(view, 'observedAt', path);
	if (!observed.ok) return observed;
	const timestamp = validatePluginTimestamp(
		observed.value,
		fieldPath(path, 'observedAt'),
	);
	if (!timestamp.ok) return timestamp;
	const sequence = readSafeInteger(view, 'triggerSequence', path);
	if (!sequence.ok) return sequence;
	const trigger = readEnum(view, 'trigger', path, ['startup', 'periodic']);
	if (!trigger.ok) return trigger;
	const result = readEnum(view, 'result', path, [
		'updated',
		'partial',
		'unchanged',
		'failed',
		'skipped',
		'busy',
		'empty',
	]);
	if (!result.ok) return result;
	const updatedCount = readSafeInteger(view, 'updatedCount', path);
	if (!updatedCount.ok) return updatedCount;
	const unchangedCount = readSafeInteger(view, 'unchangedCount', path);
	if (!unchangedCount.ok) return unchangedCount;
	const failedCount = readSafeInteger(view, 'failedCount', path);
	if (!failedCount.ok) return failedCount;
	const skippedCount = readSafeInteger(view, 'skippedCount', path);
	if (!skippedCount.ok) return skippedCount;
	let unattemptedCount: number | undefined;
	if (hasField(view, 'unattemptedCount')) {
		const count = readSafeInteger(view, 'unattemptedCount', path);
		if (!count.ok) return count;
		unattemptedCount = count.value;
	}
	let stop: AutomaticSyncStop | undefined;
	if (hasField(view, 'stop')) {
		const stopValue = readField(view, 'stop', path);
		if (!stopValue.ok) return stopValue;
		const validatedStop = validateAutomaticSyncStop(
			stopValue.value,
			fieldPath(path, 'stop'),
		);
		if (!validatedStop.ok) return validatedStop;
		stop = validatedStop.value;
	}
	const conditionsValue = readField(view, 'conditions', path);
	if (!conditionsValue.ok) return conditionsValue;
	const conditions = validateConditions(
		conditionsValue.value,
		fieldPath(path, 'conditions'),
	);
	if (!conditions.ok) return conditions;
	const invalid = validateStatusConsistency(
		{
			result: result.value,
			updatedCount: updatedCount.value,
			unchangedCount: unchangedCount.value,
			failedCount: failedCount.value,
			skippedCount: skippedCount.value,
			unattemptedCount,
			stop,
			conditions: conditions.value,
		},
		path,
	);
	if (invalid) return { ok: false, error: invalid };
	return success({
		observedAt: timestamp.value,
		triggerSequence: sequence.value,
		trigger: trigger.value,
		result: result.value,
		updatedCount: updatedCount.value,
		unchangedCount: unchangedCount.value,
		failedCount: failedCount.value,
		skippedCount: skippedCount.value,
		...(unattemptedCount === undefined ? {} : { unattemptedCount }),
		...(stop === undefined ? {} : { stop }),
		conditions: conditions.value,
	});
}

function validateAutomaticSyncStop(
	input: unknown,
	path: string,
): SchemaV1ValidationResult<AutomaticSyncStop> {
	const view = inspectRecord(
		input,
		path,
		[
			'kind',
			'reason',
			'skippedCount',
			'unattemptedCount',
			'nextPermittedAt',
		],
		['kind'],
	);
	if (!('input' in view)) return { ok: false, error: view };
	const kind = readEnum(view, 'kind', path, [
		'provider-policy',
		'provider-rate-limit',
		'provider-incompatibility',
		'settings-recovery',
		'run-failure',
	]);
	if (!kind.ok) return kind;
	let reason: AutomaticSyncStop['reason'];
	if (hasField(view, 'reason')) {
		const value = readEnum(view, 'reason', path, [
			'unsupported-platform',
			'settings-not-ready',
			'configuration',
			'internal',
		]);
		if (!value.ok) return value;
		reason = value.value;
	}
	let skippedCount: number | undefined;
	if (hasField(view, 'skippedCount')) {
		const value = readSafeInteger(view, 'skippedCount', path);
		if (!value.ok) return value;
		skippedCount = value.value;
	}
	let unattemptedCount: number | undefined;
	if (hasField(view, 'unattemptedCount')) {
		const value = readSafeInteger(view, 'unattemptedCount', path);
		if (!value.ok) return value;
		unattemptedCount = value.value;
	}
	let nextPermittedAt: string | undefined;
	if (hasField(view, 'nextPermittedAt')) {
		const value = readField(view, 'nextPermittedAt', path);
		if (!value.ok) return value;
		const timestamp = validatePluginTimestamp(
			value.value,
			fieldPath(path, 'nextPermittedAt'),
		);
		if (!timestamp.ok) return timestamp;
		nextPermittedAt = timestamp.value;
	}
	return success({
		kind: kind.value,
		...(reason === undefined ? {} : { reason }),
		...(skippedCount === undefined ? {} : { skippedCount }),
		...(unattemptedCount === undefined ? {} : { unattemptedCount }),
		...(nextPermittedAt === undefined ? {} : { nextPermittedAt }),
	});
}

function validateStatusConsistency(
	status: Pick<
		AutomaticSyncResultStatus,
		| 'result'
		| 'updatedCount'
		| 'unchangedCount'
		| 'failedCount'
		| 'skippedCount'
		| 'unattemptedCount'
		| 'stop'
		| 'conditions'
	>,
	path: string,
): SchemaV1ValidationError | undefined {
	const bad = () =>
		error(
			'inconsistent-automatic-sync-status',
			path,
			'automatic sync status fields are inconsistent',
		);
	const {
		result,
		updatedCount,
		unchangedCount,
		failedCount,
		skippedCount,
		unattemptedCount,
		stop,
		conditions,
	} = status;
	const successCount = updatedCount + unchangedCount;
	const countedPeople =
		successCount + failedCount + skippedCount + (unattemptedCount ?? 0);
	if (
		![updatedCount, unchangedCount, failedCount, skippedCount].every(
			Number.isSafeInteger,
		)
	)
		return bad();
	if (
		!Number.isSafeInteger(successCount) ||
		!Number.isSafeInteger(countedPeople)
	)
		return bad();
	if (result === 'busy' || result === 'empty')
		return updatedCount === 0 &&
			unchangedCount === 0 &&
			failedCount === 0 &&
			skippedCount === 0 &&
			unattemptedCount === undefined &&
			stop === undefined &&
			conditions.length === 0
			? undefined
			: bad();
	if (
		stop?.kind === 'provider-rate-limit' &&
		!conditions.includes('provider-rate-limit')
	)
		return bad();
	if (
		stop?.kind === 'provider-incompatibility' &&
		!conditions.includes('provider-incompatibility')
	)
		return bad();
	if (
		stop?.kind === 'settings-recovery' &&
		!conditions.includes('settings-recovery')
	)
		return bad();
	const providerFailure =
		conditions.includes('provider-rate-limit') ||
		conditions.includes('provider-incompatibility');
	if (
		(conditions.includes('person-failure') && failedCount === 0) ||
		(conditions.includes('provider-incompatibility') &&
			failedCount === 0) ||
		(failedCount > 0 &&
			!providerFailure &&
			!conditions.includes('person-failure')) ||
		(failedCount > 1 &&
			providerFailure &&
			!conditions.includes('person-failure'))
	)
		return bad();
	if (
		stop?.kind === 'provider-policy' ||
		stop?.kind === 'provider-rate-limit' ||
		stop?.kind === 'provider-incompatibility'
	) {
		if (
			stop.skippedCount === undefined ||
			stop.reason !== undefined ||
			stop.unattemptedCount !== undefined ||
			unattemptedCount !== 0 ||
			stop.skippedCount > skippedCount
		)
			return bad();
	} else if (stop?.skippedCount !== undefined) return bad();
	if (stop?.kind === 'settings-recovery') {
		if (
			stop.reason !== undefined ||
			stop.unattemptedCount === undefined ||
			unattemptedCount !== stop.unattemptedCount
		)
			return bad();
	}
	if (stop?.kind === 'run-failure') {
		if (stop.reason === undefined) return bad();
		if (unattemptedCount === undefined) {
			if (stop.unattemptedCount !== undefined) return bad();
		} else if (stop.unattemptedCount !== unattemptedCount) return bad();
	}
	if (
		stop?.nextPermittedAt !== undefined &&
		stop.kind !== 'provider-policy' &&
		stop.kind !== 'provider-rate-limit' &&
		!(
			stop.kind === 'provider-incompatibility' &&
			conditions.includes('provider-rate-limit')
		)
	)
		return bad();
	if (
		unattemptedCount !== undefined &&
		stop === undefined &&
		unattemptedCount !== 0
	)
		return bad();
	if (
		(result === 'updated' ||
			result === 'unchanged' ||
			result === 'partial' ||
			(result === 'failed' &&
				(failedCount > 0 || stop?.kind === 'settings-recovery'))) &&
		unattemptedCount === undefined
	)
		return bad();
	if (
		result === 'updated' &&
		(updatedCount === 0 ||
			failedCount > 0 ||
			stop?.kind === 'settings-recovery' ||
			stop?.kind === 'run-failure')
	)
		return bad();
	if (
		result === 'unchanged' &&
		(unchangedCount === 0 ||
			updatedCount > 0 ||
			failedCount > 0 ||
			stop?.kind === 'settings-recovery' ||
			stop?.kind === 'run-failure')
	)
		return bad();
	if (
		result === 'partial' &&
		(successCount === 0 ||
			(failedCount === 0 &&
				stop?.kind !== 'settings-recovery' &&
				stop?.kind !== 'run-failure'))
	)
		return bad();
	if (
		result === 'failed' &&
		(successCount > 0 ||
			(failedCount === 0 &&
				stop?.kind !== 'settings-recovery' &&
				stop?.kind !== 'run-failure'))
	)
		return bad();
	if (
		result === 'skipped' &&
		(successCount > 0 ||
			failedCount > 0 ||
			skippedCount === 0 ||
			unattemptedCount !== 0 ||
			(stop !== undefined &&
				![
					'provider-policy',
					'provider-rate-limit',
					'provider-incompatibility',
				].includes(stop.kind)))
	)
		return bad();
	if (
		result !== 'failed' &&
		result !== 'partial' &&
		stop?.kind === 'run-failure'
	)
		return bad();
	if (
		result === 'failed' &&
		stop?.kind === 'run-failure' &&
		unattemptedCount === undefined &&
		(updatedCount > 0 ||
			unchangedCount > 0 ||
			failedCount > 0 ||
			skippedCount > 0)
	)
		return bad();
	if (
		result === 'failed' &&
		stop?.kind === 'run-failure' &&
		updatedCount === 0 &&
		unchangedCount === 0 &&
		failedCount === 0 &&
		skippedCount === 0 &&
		unattemptedCount !== undefined
	)
		return bad();
	return undefined;
}

function validateConditions(
	input: unknown,
	path: string,
): SchemaV1ValidationResult<AutomaticSyncCondition[]> {
	const array = inspectArray(input, path);
	if (!('input' in array)) return { ok: false, error: array };
	if (array.length > 4)
		return failure(
			'invalid-automatic-sync-value',
			path,
			'condition list is too large',
		);
	const valid = [
		'person-failure',
		'provider-rate-limit',
		'provider-incompatibility',
		'settings-recovery',
	];
	const seen = new Set<string>();
	const conditions: AutomaticSyncCondition[] = [];
	for (let index = 0; index < array.length; index += 1) {
		const value = readArrayItem(array, index, path);
		if (!value.ok) return value;
		if (typeof value.value !== 'string' || !valid.includes(value.value))
			return failure(
				'invalid-automatic-sync-value',
				indexPath(path, index),
				'condition is invalid',
			);
		if (seen.has(value.value))
			return failure(
				'duplicate-automatic-sync-condition',
				indexPath(path, index),
				'condition is duplicated',
			);
		seen.add(value.value);
		conditions.push(value.value as AutomaticSyncCondition);
	}
	return success(conditions);
}

function readBoolean(
	view: RecordView,
	field: string,
	path: string,
): SchemaV1ValidationResult<boolean> {
	const value = readField(view, field, path);
	if (!value.ok) return value;
	return typeof value.value === 'boolean'
		? success(value.value)
		: failure(
				'invalid-automatic-sync-value',
				fieldPath(path, field),
				'value must be boolean',
			);
}

function readSafeInteger(
	view: RecordView,
	field: string,
	path: string,
): SchemaV1ValidationResult<number> {
	const value = readField(view, field, path);
	if (!value.ok) return value;
	return typeof value.value === 'number' &&
		Number.isSafeInteger(value.value) &&
		value.value >= 0
		? success(value.value)
		: failure(
				'invalid-automatic-sync-value',
				fieldPath(path, field),
				'count or sequence must be a non-negative safe integer',
			);
}

function readEnum<T extends string>(
	view: RecordView,
	field: string,
	path: string,
	values: readonly T[],
): SchemaV1ValidationResult<T> {
	const value = readField(view, field, path);
	if (!value.ok) return value;
	return typeof value.value === 'string' && values.includes(value.value as T)
		? success(value.value as T)
		: failure(
				'invalid-automatic-sync-value',
				fieldPath(path, field),
				'value is invalid',
			);
}

export function canonicalizeEnabledActivityFamilies(
	input: readonly unknown[],
	catalogue: readonly ActivityFamily[] = ACTIVITY_FAMILIES,
): SchemaV1ValidationResult<ActivityFamily[]> {
	const selected = new Set<ActivityFamily>();
	for (let index = 0; index < input.length; index += 1) {
		const family = input[index];
		if (
			typeof family !== 'string' ||
			!(catalogue as readonly string[]).includes(family)
		)
			return failure(
				'invalid-activity-family',
				`/enabledActivityFamilies/${index}`,
				'activity family is invalid',
			);
		if (selected.has(family as ActivityFamily))
			return failure(
				'duplicate-activity-family',
				`/enabledActivityFamilies/${index}`,
				'activity family is duplicated',
			);
		selected.add(family as ActivityFamily);
	}
	return success(catalogue.filter((family) => selected.has(family)));
}

function cloneFollowedPeople(
	people: readonly FollowedPersonV1[],
): FollowedPersonV1[] {
	return people.map((person) => ({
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
	}));
}

function cloneGithubRequestPolicy(
	policy: GitHubRequestPolicyV1 | undefined,
): GitHubRequestPolicyV1 | undefined {
	return policy === undefined ? undefined : { ...policy };
}

export function migrateSettingsV1ToV3(
	input: DevRadarSettingsV1,
): DevRadarSettingsV3 {
	return {
		schemaVersion: 3,
		followedPeople: cloneFollowedPeople(input.followedPeople),
		...(cloneGithubRequestPolicy(input.githubRequestPolicy) === undefined
			? {}
			: {
					githubRequestPolicy: cloneGithubRequestPolicy(
						input.githubRequestPolicy,
					),
				}),
		enabledActivityFamilies: [...LEGACY_ACTIVITY_FAMILIES],
	};
}

export function migrateSettingsV2ToV3(
	input: DevRadarSettingsV2,
): DevRadarSettingsV3 {
	return {
		schemaVersion: 3,
		followedPeople: cloneFollowedPeople(input.followedPeople),
		...(cloneGithubRequestPolicy(input.githubRequestPolicy) === undefined
			? {}
			: {
					githubRequestPolicy: cloneGithubRequestPolicy(
						input.githubRequestPolicy,
					),
				}),
		enabledActivityFamilies: [...input.enabledActivityFamilies],
	};
}

export function migrateSettingsV3ToV4(
	input: DevRadarSettingsV3,
): DevRadarSettingsV4 {
	return {
		schemaVersion: 4,
		followedPeople: cloneFollowedPeople(input.followedPeople),
		...(cloneGithubRequestPolicy(input.githubRequestPolicy) === undefined
			? {}
			: {
					githubRequestPolicy: cloneGithubRequestPolicy(
						input.githubRequestPolicy,
					),
				}),
		enabledActivityFamilies: [...input.enabledActivityFamilies],
		automaticSync: createDefaultAutomaticSyncSettings(),
	};
}

export type PersistedSettingsParseResult =
	| {
			readonly ok: true;
			readonly value: {
				readonly settings: DevRadarSettingsV4;
				readonly needsMigration: boolean;
			};
	  }
	| { readonly ok: false; readonly error: SchemaV1ValidationError };

export function parsePersistedSettings(
	input: unknown,
	currentInstant: string,
): PersistedSettingsParseResult {
	if (input === undefined)
		return {
			ok: true,
			value: { settings: createEmptySettingsV4(), needsMigration: false },
		};
	if (isEmptyPlainRecord(input))
		return {
			ok: true,
			value: { settings: createEmptySettingsV4(), needsMigration: true },
		};

	const schemaVersion = readSchemaVersion(input);
	if (!schemaVersion.ok) return schemaVersion;
	if (schemaVersion.value === 1) {
		const result = validatePersistedSettingsV1(input, currentInstant);
		return result.ok
			? {
					ok: true,
					value: {
						settings: migrateSettingsV3ToV4(
							migrateSettingsV1ToV3(result.value),
						),
						needsMigration: true,
					},
				}
			: result;
	}
	if (schemaVersion.value === 2) {
		const result = validatePersistedSettingsV2(input, currentInstant);
		return result.ok
			? {
					ok: true,
					value: {
						settings: migrateSettingsV3ToV4(
							migrateSettingsV2ToV3(result.value),
						),
						needsMigration: true,
					},
				}
			: result;
	}
	if (schemaVersion.value === 3) {
		const result = validatePersistedSettingsV3(input, currentInstant);
		return result.ok
			? {
					ok: true,
					value: {
						settings: migrateSettingsV3ToV4(result.value),
						needsMigration: true,
					},
				}
			: result;
	}
	if (schemaVersion.value === 4) {
		const result = validatePersistedSettingsV4(input, currentInstant);
		return result.ok
			? {
					ok: true,
					value: { settings: result.value, needsMigration: false },
				}
			: result;
	}
	return failure(
		schemaVersion.value > 4
			? 'unsupported-schema-version'
			: 'invalid-schema-version',
		'/schemaVersion',
		schemaVersion.value > 4
			? 'schema version is unsupported'
			: 'schema version is invalid',
	);
}

function validatePersistedSettingsVersion(
	input: unknown,
	currentInstant: string,
	version: 1 | 2 | 3,
): SchemaV1ValidationResult<
	DevRadarSettingsV1 | DevRadarSettingsV2 | DevRadarSettingsV3
> {
	const current = validatePluginTimestamp(currentInstant, '');
	if (!current.ok) return current;
	if (version === 1 && input === undefined)
		return success(createEmptySettingsV1());

	const view = inspectRecord(
		input,
		'',
		version === 1
			? ['schemaVersion', 'followedPeople', 'githubRequestPolicy']
			: [
					'schemaVersion',
					'followedPeople',
					'githubRequestPolicy',
					'enabledActivityFamilies',
				],
		[],
	);
	if (!('input' in view)) return { ok: false, error: view };
	if (version === 1 && view.keys.length === 0 && !view.hasOwnKeys)
		return success(createEmptySettingsV1());
	const missing = (
		version === 1
			? ['schemaVersion', 'followedPeople']
			: ['schemaVersion', 'followedPeople', 'enabledActivityFamilies']
	).find((field) => !hasField(view, field));
	if (missing)
		return failure(
			'missing-field',
			fieldPath('', missing),
			`required field ${missing} is missing`,
		);

	const schemaVersionValue = readField(view, 'schemaVersion', '');
	if (!schemaVersionValue.ok) return schemaVersionValue;
	const schemaVersion = schemaVersionValue.value;
	if (typeof schemaVersion !== 'number' || !Number.isInteger(schemaVersion))
		return failure(
			'invalid-schema-version',
			'/schemaVersion',
			'schema version is invalid',
		);
	if (schemaVersion !== version)
		return failure(
			schemaVersion > version
				? 'unsupported-schema-version'
				: 'invalid-schema-version',
			'/schemaVersion',
			schemaVersion > version
				? 'schema version is unsupported'
				: 'schema version is invalid',
		);

	const followedPeopleValue = readField(view, 'followedPeople', '');
	if (!followedPeopleValue.ok) return followedPeopleValue;
	const peopleArray = inspectArray(
		followedPeopleValue.value,
		'/followedPeople',
	);
	if (!('input' in peopleArray)) return { ok: false, error: peopleArray };
	const people: FollowedPersonV1[] = [];
	for (let index = 0; index < peopleArray.length; index += 1) {
		const item = readArrayItem(peopleArray, index, '/followedPeople');
		if (!item.ok) return item;
		const person = validateFollowedPerson(
			item.value,
			indexPath('/followedPeople', index),
			current.value,
		);
		if (!person.ok) return person;
		people.push(person.value);
	}

	let githubRequestPolicy: GitHubRequestPolicyV1 | undefined;
	if (hasField(view, 'githubRequestPolicy')) {
		const policyValue = readField(view, 'githubRequestPolicy', '');
		if (!policyValue.ok) return policyValue;
		const policy = validatePolicy(
			policyValue.value,
			'/githubRequestPolicy',
		);
		if (!policy.ok) return policy;
		githubRequestPolicy = policy.value;
	}

	const uniqueness = validateUniqueness(people);
	if (uniqueness) return { ok: false, error: uniqueness };
	if (version === 1)
		return success({
			schemaVersion: 1,
			followedPeople: people,
			...(githubRequestPolicy === undefined
				? {}
				: { githubRequestPolicy }),
		});

	const enabledActivityFamiliesValue = readField(
		view,
		'enabledActivityFamilies',
		'',
	);
	if (!enabledActivityFamiliesValue.ok) return enabledActivityFamiliesValue;
	const familyArray = inspectArray(
		enabledActivityFamiliesValue.value,
		'/enabledActivityFamilies',
	);
	if (!('input' in familyArray)) return { ok: false, error: familyArray };
	const familyValues: unknown[] = [];
	for (let index = 0; index < familyArray.length; index += 1) {
		const item = readArrayItem(
			familyArray,
			index,
			'/enabledActivityFamilies',
		);
		if (!item.ok) return item;
		familyValues.push(item.value);
	}
	const families = canonicalizeEnabledActivityFamilies(
		familyValues,
		version === 2 ? LEGACY_ACTIVITY_FAMILIES : ACTIVITY_FAMILIES,
	);
	if (!families.ok) return families;
	if (
		families.value.length !== familyValues.length ||
		families.value.some((family, index) => family !== familyValues[index])
	)
		return failure(
			'noncanonical-activity-family-order',
			'/enabledActivityFamilies',
			'activity families are not in canonical order',
		);
	if (version === 2)
		return success({
			schemaVersion: 2,
			followedPeople: people,
			...(githubRequestPolicy === undefined
				? {}
				: { githubRequestPolicy }),
			enabledActivityFamilies: families.value as LegacyActivityFamily[],
		});
	return success({
		schemaVersion: 3,
		followedPeople: people,
		...(githubRequestPolicy === undefined ? {} : { githubRequestPolicy }),
		enabledActivityFamilies: families.value,
	});
}

function isEmptyPlainRecord(input: unknown): boolean {
	if (input === null || typeof input !== 'object' || Array.isArray(input))
		return false;
	try {
		const prototype = Reflect.getPrototypeOf(input);
		return (
			(prototype === Object.prototype || prototype === null) &&
			Reflect.ownKeys(input).length === 0
		);
	} catch {
		return false;
	}
}

function readSchemaVersion(input: unknown): SchemaV1ValidationResult<number> {
	try {
		if (input === null || typeof input !== 'object' || Array.isArray(input))
			return { ok: false, error: invalidType('', 'object') };
		const prototype = Reflect.getPrototypeOf(input);
		if (prototype !== Object.prototype && prototype !== null)
			return { ok: false, error: invalidType('', 'object') };
		for (const symbol of Reflect.ownKeys(input).filter(
			(key): key is symbol => typeof key === 'symbol',
		)) {
			const descriptor = Object.getOwnPropertyDescriptor(input, symbol);
			if (descriptor?.enumerable)
				return {
					ok: false,
					error: invalidType(
						'',
						'object with enumerable symbol keys',
					),
				};
		}
		const descriptor = Object.getOwnPropertyDescriptor(
			input,
			'schemaVersion',
		);
		if (!descriptor)
			return failure(
				'missing-field',
				'/schemaVersion',
				'required field schemaVersion is missing',
			);
		if (!('value' in descriptor))
			return failure(
				'invalid-type',
				'/schemaVersion',
				'property has an invalid type',
			);
		return typeof descriptor.value === 'number' &&
			Number.isInteger(descriptor.value)
			? success(descriptor.value)
			: failure(
					'invalid-schema-version',
					'/schemaVersion',
					'schema version is invalid',
				);
	} catch {
		return { ok: false, error: invalidType('', 'object') };
	}
}
