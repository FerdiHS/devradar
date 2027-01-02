import { beforeEach, describe, expect, it, vi } from 'vitest';

const obsidianPlatform = vi.hoisted(() => ({
	isMobile: false,
	isMobileApp: false,
}));
const obsidianNotice = vi.hoisted(() => vi.fn());
const modalState = vi.hoisted(() => ({
	instances: [] as Array<{
		getItems: () => unknown[];
		onChooseItem: (item: unknown) => void;
		onClose: () => void;
		open: () => void;
	}>,
}));

vi.mock('obsidian', () => ({
	Plugin: class {
		registerDomEvent(
			target: EventTarget,
			type: string,
			listener: EventListener,
		): void {
			target.addEventListener(type, listener);
		}
	},
	normalizePath: (path: string) => path,
	Platform: obsidianPlatform,
	Notice: obsidianNotice,
	FuzzySuggestModal: class {
		constructor(_app: unknown) {
			modalState.instances.push(this);
		}
		getItems(): unknown[] {
			return [];
		}
		onChooseItem(_item: unknown): void {}
		onClose(): void {}
		open(): void {}
	},
	PluginSettingTab: class {
		constructor(
			readonly app: unknown,
			readonly plugin: unknown,
		) {}
	},
}));

import DevRadarPlugin from '../src/main';
import type {
	SyncOneApplicationResult,
	SyncOneResult,
} from '../src/application/sync-one';
import type { SyncAllResult } from '../src/application/sync-all';
import type { NotePersistence } from '../src/application/note-persistence';
import type { GitHubAdapter } from '../src/adapters/github';
import {
	getObsidianHostCoordination,
	hasPendingProviderPolicy,
	retainPendingProviderPolicy,
} from '../src/adapters/obsidian-host-coordination';
import {
	ACTIVITY_FAMILIES,
	createIssueCommentActivity,
	createPullRequestReviewActivity,
	createPushActivity,
	type ValidationResult,
} from '../src/domain/activity';
import {
	renderActivityEntry,
	renderNewPersonNote,
} from '../src/domain/person-note';

const EMPTY = {
	schemaVersion: 4,
	followedPeople: [],
	enabledActivityFamilies: ['push', 'pull-request', 'issue'],
	automaticSync: {
		syncOnStartup: false,
		periodicSyncEnabled: false,
		periodicSyncIntervalMinutes: 60,
		noticePreference: 'failures-and-warnings',
		reportedUnresolvedConditions: [],
	},
};
const FOLLOWED = {
	schemaVersion: 4,
	followedPeople: [
		{
			username: 'octocat',
			githubAccountId: '583231',
			notePath: 'People/octocat.md',
			trackingStart: { mode: 'available-recent' },
			syncState: { seenEvents: [], github: {} },
		},
	],
	enabledActivityFamilies: [...ACTIVITY_FAMILIES],
	automaticSync: {
		syncOnStartup: false,
		periodicSyncEnabled: false,
		periodicSyncIntervalMinutes: 60,
		noticePreference: 'failures-and-warnings',
		reportedUnresolvedConditions: [],
	},
};

type RegisteredCommand = { callback?: () => unknown };

function syncOneCommand(plugin: FakePlugin): RegisteredCommand {
	const calls = plugin.addCommand.mock.calls as unknown as Array<
		[RegisteredCommand]
	>;
	const command = calls[0]?.[0];
	if (!command?.callback)
		throw new Error('Sync One command was not registered');
	return command;
}

function syncAllCommand(plugin: FakePlugin): RegisteredCommand {
	const calls = plugin.addCommand.mock.calls as unknown as Array<
		[{ id: string; callback?: () => unknown }]
	>;
	const command = calls
		.map(([item]) => item)
		.find((item) => item.id === 'sync-all-followed-people');
	if (!command?.callback)
		throw new Error('Sync All command was not registered');
	return command;
}

function pickerInstance(): (typeof modalState.instances)[number] {
	const picker = modalState.instances[0];
	if (!picker) throw new Error('Sync One picker was not opened');
	return picker;
}

function latestPicker(): (typeof modalState.instances)[number] {
	const picker = modalState.instances[modalState.instances.length - 1];
	if (!picker) throw new Error('Sync One picker was not opened');
	return picker;
}

type FakePlugin = DevRadarPlugin & {
	loadData: () => Promise<unknown>;
	fireWorkspaceReady: () => void;
	app: {
		workspace: { onLayoutReady: ReturnType<typeof vi.fn> };
		vault: {
			adapter: { exists: () => Promise<boolean> };
			getAbstractFileByPath: ReturnType<typeof vi.fn>;
			read: ReturnType<typeof vi.fn>;
			create: ReturnType<typeof vi.fn>;
			createFolder: ReturnType<typeof vi.fn>;
			process: ReturnType<typeof vi.fn>;
		};
		fileManager: { processFrontMatter: ReturnType<typeof vi.fn> };
	};
	manifest: { id: string; dir?: string };
	saveData: (data: unknown) => Promise<void>;
	addSettingTab: ReturnType<typeof vi.fn>;
	addCommand: ReturnType<typeof vi.fn>;
};

type FakePluginOptions = {
	exists?: () => Promise<boolean>;
	pluginDir?: string;
	getAbstractFileByPath?: (path: string) => unknown;
	workspaceReady?: boolean;
};

function fakePlugin(
	loadData: () => Promise<unknown>,
	saveData: (data: unknown) => Promise<void> = async () => undefined,
	options: FakePluginOptions = {},
): FakePlugin {
	const plugin = new DevRadarPlugin({} as never, {} as never) as FakePlugin;
	const workspaceReadyCallbacks: Array<() => void> = [];
	plugin.app = {
		workspace: {
			onLayoutReady: vi.fn((callback: () => void) => {
				if (options.workspaceReady) callback();
				else workspaceReadyCallbacks.push(callback);
			}),
		},
		vault: {
			adapter: { exists: options.exists ?? (async () => false) },
			getAbstractFileByPath: vi.fn(
				options.getAbstractFileByPath ?? (() => undefined),
			),
			read: vi.fn(async () => ''),
			create: vi.fn(async (path: string) => ({ path })),
			createFolder: vi.fn(async () => undefined),
			process: vi.fn(),
		},
		fileManager: { processFrontMatter: vi.fn(async () => undefined) },
	} as FakePlugin['app'];
	plugin.manifest = {
		id: 'devradar',
		dir: options.pluginDir ?? '.test-config/plugins/devradar-local',
	} as FakePlugin['manifest'];
	plugin.loadData = loadData;
	plugin.fireWorkspaceReady = () => {
		for (const callback of workspaceReadyCallbacks) callback();
	};
	plugin.saveData = saveData;
	plugin.addSettingTab = vi.fn() as FakePlugin['addSettingTab'];
	plugin.addCommand = vi.fn() as FakePlugin['addCommand'];
	return plugin;
}

describe('DevRadarPlugin settings lifecycle', () => {
	beforeEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		obsidianPlatform.isMobile = false;
		obsidianPlatform.isMobileApp = false;
		obsidianNotice.mockReset();
		modalState.instances.length = 0;
		vi.stubGlobal('window', {
			confirm: vi.fn(() => true),
			setTimeout: (callback: () => void, delay: number) =>
				setTimeout(callback, delay),
			clearTimeout: (handle: number) => clearTimeout(handle),
		});
		const visibilityListeners: EventListener[] = [];
		const documentTarget = {
			visibilityState: 'visible' as DocumentVisibilityState,
			addEventListener: (_type: string, listener: EventListener) =>
				visibilityListeners.push(listener),
			dispatchEvent: (event: Event) => {
				for (const listener of visibilityListeners) listener(event);
				return true;
			},
		} as unknown as Document & EventTarget;
		vi.stubGlobal('document', documentTarget);
		vi.stubGlobal('activeDocument', documentTarget);
	});

	it('waits for host-owned work before a new plugin instance becomes ready', async () => {
		const first = fakePlugin(async () => EMPTY);
		await first.onload();
		const second = fakePlugin(async () => EMPTY);
		second.app = first.app;

		const hostState = getObsidianHostCoordination(first.app);
		let release!: () => void;
		const pending = new Promise<void>((resolve) => {
			release = resolve;
		});
		const active = hostState.mutationGuard.run(async () => pending);
		let loaded = false;
		const loading = second.onload().then(() => {
			loaded = true;
		});
		await Promise.resolve();

		expect(loaded).toBe(false);
		release();
		await Promise.all([active, loading]);
		expect(loaded).toBe(true);
	});

	it('persists retained provider policy before a reloaded plugin becomes ready', async () => {
		const first = fakePlugin(async () => FOLLOWED);
		await first.onload();
		const hostState = getObsidianHostCoordination(first.app);
		const now = Date.now();
		const rateLimitNotBefore = new Date(now + 60_000).toISOString();
		const pollNotBefore = new Date(now + 30_000).toISOString();
		retainPendingProviderPolicy(
			hostState,
			'583231',
			{ rateLimitNotBefore, pollNotBefore },
			now,
		);
		const saved: unknown[] = [];
		const second = fakePlugin(
			async () => FOLLOWED,
			async (candidate) => {
				saved.push(candidate);
			},
		);
		second.app = first.app;

		await second.onload();

		expect(saved).toHaveLength(1);
		expect(second.getSettingsState()).toMatchObject({
			kind: 'ready',
			settings: {
				githubRequestPolicy: { rateLimitNotBefore },
				followedPeople: [{ syncState: { github: { pollNotBefore } } }],
			},
		});
		expect(hasPendingProviderPolicy(hostState)).toBe(false);
	});

	it('keeps the pending provider gate and settings in recovery when reconciliation fails', async () => {
		const first = fakePlugin(async () => FOLLOWED);
		await first.onload();
		const hostState = getObsidianHostCoordination(first.app);
		const rateLimitNotBefore = new Date(Date.now() + 60_000).toISOString();
		retainPendingProviderPolicy(hostState, undefined, {
			rateLimitNotBefore,
		});
		const second = fakePlugin(
			async () => FOLLOWED,
			async () => {
				throw new Error('write failed');
			},
		);
		second.app = first.app;

		await second.onload();

		expect(second.getSettingsState()).toMatchObject({ kind: 'recovery' });
		expect(hasPendingProviderPolicy(hostState)).toBe(true);
	});

	it('clears a pending provider boundary already present in persisted settings', async () => {
		const first = fakePlugin(async () => FOLLOWED);
		await first.onload();
		const hostState = getObsidianHostCoordination(first.app);
		const rateLimitNotBefore = new Date(Date.now() + 60_000).toISOString();
		retainPendingProviderPolicy(hostState, undefined, {
			rateLimitNotBefore,
		});
		const saved: unknown[] = [];
		const second = fakePlugin(
			async () => ({
				...FOLLOWED,
				githubRequestPolicy: { rateLimitNotBefore },
			}),
			async (candidate) => {
				saved.push(candidate);
			},
		);
		second.app = first.app;

		await second.onload();

		expect(saved).toHaveLength(0);
		expect(hasPendingProviderPolicy(hostState)).toBe(false);
	});

	it('reconciles pending provider policy after a recovery retry succeeds', async () => {
		let writes = 0;
		const settingsWithRecovery = {
			...FOLLOWED,
			automaticSync: {
				...FOLLOWED.automaticSync,
				reportedUnresolvedConditions: ['settings-recovery'],
			},
		};
		const plugin = fakePlugin(
			async () => settingsWithRecovery,
			async () => {
				writes += 1;
				if (writes === 1) throw new Error('temporary write failure');
			},
		);
		const hostState = getObsidianHostCoordination(plugin.app);
		const rateLimitNotBefore = new Date(Date.now() + 60_000).toISOString();
		retainPendingProviderPolicy(hostState, undefined, {
			rateLimitNotBefore,
		});

		await plugin.onload();
		expect(plugin.getSettingsState()).toMatchObject({ kind: 'recovery' });
		expect(hasPendingProviderPolicy(hostState)).toBe(true);

		await plugin.retrySettingsLoad();

		expect(plugin.getSettingsState()).toMatchObject({
			kind: 'ready',
			settings: {
				githubRequestPolicy: { rateLimitNotBefore },
				automaticSync: { reportedUnresolvedConditions: [] },
			},
		});
		expect(hasPendingProviderPolicy(hostState)).toBe(false);
	});

	it('keeps persistence fail-closed on Mobile without reading data', async () => {
		obsidianPlatform.isMobile = true;
		let reads = 0;
		const saveData = vi.fn(async () => undefined);
		const plugin = fakePlugin(async () => {
			reads += 1;
			return EMPTY;
		}, saveData);

		await plugin.onload();
		await plugin.retrySettingsLoad();
		const result = await plugin.follow({
			username: 'octocat',
			notePath: 'People/octocat.md',
			trackingStart: { mode: 'now' },
		});

		expect(reads).toBe(0);
		expect(saveData).not.toHaveBeenCalled();
		expect(result).toEqual({
			kind: 'failed',
			reason: 'settings-not-ready',
		});
		expect(plugin.getSettingsState()).toEqual({
			kind: 'recovery',
			diagnostic: { kind: 'unsupported-platform' },
		});
	});

	it('checks the actual plugin directory for persisted-data presence', async () => {
		const exists = vi.fn(async () => true);
		const plugin = fakePlugin(
			async () => null,
			async () => undefined,
			{
				exists,
				pluginDir: '.custom/plugins/devradar-local',
			},
		);

		await plugin.onload();

		expect(exists).toHaveBeenCalledWith(
			'.custom/plugins/devradar-local/data.json',
		);
		expect(plugin.getSettingsState()).toMatchObject({
			kind: 'recovery',
			diagnostic: {
				kind: 'validation',
				classification: 'ordinary-malformed',
			},
		});
	});

	it('registers the settings tab when initial reading fails', async () => {
		const plugin = fakePlugin(async () => {
			throw new Error('unavailable');
		});

		await plugin.onload();

		expect(plugin.addSettingTab.mock.calls).toHaveLength(1);
		expect(plugin.getSettingsState()).toEqual({
			kind: 'recovery',
			diagnostic: { kind: 'read-failure' },
		});
	});

	it('starts one startup trigger after settings and workspace readiness', async () => {
		const startupEnabled = {
			...EMPTY,
			automaticSync: { ...EMPTY.automaticSync, syncOnStartup: true },
		};
		const plugin = fakePlugin(async () => startupEnabled);
		const trigger = vi
			.spyOn(plugin, 'triggerAutomaticSync')
			.mockResolvedValue({ kind: 'not-attempted', reason: 'disabled' });

		await plugin.onload();
		expect(plugin.app.workspace.onLayoutReady.mock.calls).toHaveLength(2);
		expect(trigger).not.toHaveBeenCalled();

		plugin.fireWorkspaceReady();
		plugin.fireWorkspaceReady();

		expect(trigger).toHaveBeenCalledTimes(1);
		expect(trigger).toHaveBeenCalledWith('startup');
	});

	it('releases startup notice claims when no notice consumer handles the result', async () => {
		const startupEnabled = {
			...EMPTY,
			automaticSync: { ...EMPTY.automaticSync, syncOnStartup: true },
		};
		const plugin = fakePlugin(async () => startupEnabled);
		const generations = {
			'person-failure': 1,
			'provider-rate-limit': 2,
			'provider-incompatibility': 3,
			'settings-recovery': 4,
		};
		const trigger = vi
			.spyOn(plugin, 'triggerAutomaticSync')
			.mockResolvedValue({
				kind: 'attempted',
				status: {
					observedAt: '2025-01-01T00:00:00.000Z',
					triggerSequence: 1,
					trigger: 'startup',
					result: 'failed',
					updatedCount: 0,
					unchangedCount: 0,
					failedCount: 1,
					skippedCount: 0,
					conditions: ['provider-rate-limit'],
				},
				noticePreference: 'failures-and-warnings',
				newConditions: ['provider-rate-limit'],
				noticeGenerations: generations,
				noticeClaimId: 7,
			});
		const release = vi
			.spyOn(plugin, 'releaseAutomaticNoticeClaim')
			.mockResolvedValue(undefined);

		await plugin.onload();
		plugin.fireWorkspaceReady();
		await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1));

		expect(trigger).toHaveBeenCalledWith('startup');
		expect(release).toHaveBeenCalledWith(generations, 7, [
			'provider-rate-limit',
		]);
	});

	it('cancels a pending startup callback when the saved preference is disabled', async () => {
		const startupEnabled = {
			...EMPTY,
			automaticSync: { ...EMPTY.automaticSync, syncOnStartup: true },
		};
		const plugin = fakePlugin(async () => startupEnabled);
		const trigger = vi
			.spyOn(plugin, 'triggerAutomaticSync')
			.mockResolvedValue({ kind: 'not-attempted', reason: 'disabled' });

		await plugin.onload();
		await plugin.saveAutomaticPreferences({ syncOnStartup: false });
		plugin.fireWorkspaceReady();

		expect(trigger).not.toHaveBeenCalled();
	});

	it('does not create a delayed startup run when enabled after readiness', async () => {
		const plugin = fakePlugin(async () => EMPTY);
		const trigger = vi
			.spyOn(plugin, 'triggerAutomaticSync')
			.mockResolvedValue({ kind: 'not-attempted', reason: 'disabled' });

		await plugin.onload();
		plugin.fireWorkspaceReady();
		await plugin.saveAutomaticPreferences({ syncOnStartup: true });
		plugin.fireWorkspaceReady();

		expect(trigger).not.toHaveBeenCalled();
	});

	it('waits for settings recovery before registering startup readiness', async () => {
		let reads = 0;
		const startupEnabled = {
			...EMPTY,
			automaticSync: { ...EMPTY.automaticSync, syncOnStartup: true },
		};
		const plugin = fakePlugin(
			async () => {
				reads += 1;
				if (reads === 1) throw new Error('settings unavailable');
				return startupEnabled;
			},
			async () => undefined,
			{ workspaceReady: true },
		);
		const trigger = vi
			.spyOn(plugin, 'triggerAutomaticSync')
			.mockResolvedValue({ kind: 'not-attempted', reason: 'disabled' });

		await plugin.onload();
		expect(plugin.app.workspace.onLayoutReady.mock.calls).toHaveLength(1);
		expect(trigger).not.toHaveBeenCalled();

		await plugin.retrySettingsLoad();

		expect(plugin.app.workspace.onLayoutReady.mock.calls).toHaveLength(2);
		expect(trigger).toHaveBeenCalledTimes(1);
		expect(trigger).toHaveBeenCalledWith('startup');
	});

	it('keeps startup pending when settings recover after workspace readiness', async () => {
		const startupEnabled = {
			...EMPTY,
			automaticSync: { ...EMPTY.automaticSync, syncOnStartup: true },
		};
		const saveData = vi
			.fn<(...args: unknown[]) => Promise<void>>()
			.mockRejectedValueOnce(new Error('write failed'))
			.mockResolvedValue(undefined);
		const plugin = fakePlugin(async () => startupEnabled, saveData);

		await plugin.onload();
		const syncAll = (
			plugin as unknown as {
				syncAllApplication: {
					syncAllWithinMutation: () => Promise<SyncAllResult>;
				};
			}
		).syncAllApplication;
		const sync = vi.spyOn(syncAll, 'syncAllWithinMutation');

		await plugin.saveActivityFamilies(['push']);
		expect(plugin.getSettingsState().kind).toBe('recovery');

		plugin.fireWorkspaceReady();
		expect(sync).not.toHaveBeenCalled();

		await plugin.retrySettingsLoad();
		await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(1));
		await vi.waitFor(() =>
			expect(plugin.getSettingsState()).toMatchObject({
				kind: 'ready',
				settings: {
					automaticSync: {
						lastAutomaticSync: {
							trigger: 'startup',
							result: 'empty',
						},
					},
				},
			}),
		);
	});

	it('keeps startup pending until provider-policy recovery completes', async () => {
		const startupEnabled = {
			...EMPTY,
			automaticSync: { ...EMPTY.automaticSync, syncOnStartup: true },
		};
		let releasePolicyWrite!: () => void;
		let policyWriteStarted!: () => void;
		const pendingPolicyWrite = new Promise<void>((resolve) => {
			releasePolicyWrite = resolve;
		});
		const policyWriteStartedPromise = new Promise<void>((resolve) => {
			policyWriteStarted = resolve;
		});
		let writes = 0;
		const saveData = vi.fn(async () => {
			writes += 1;
			if (writes === 1) throw new Error('initial settings write failed');
			if (writes === 2) {
				policyWriteStarted();
				await pendingPolicyWrite;
				throw new Error('provider policy reconciliation failed');
			}
		});
		const plugin = fakePlugin(async () => startupEnabled, saveData);

		await plugin.onload();
		const hostState = getObsidianHostCoordination(plugin.app);
		retainPendingProviderPolicy(hostState, undefined, {
			rateLimitNotBefore: new Date(Date.now() + 60_000).toISOString(),
		});
		const syncAll = (
			plugin as unknown as {
				syncAllApplication: {
					syncAllWithinMutation: () => Promise<SyncAllResult>;
				};
			}
		).syncAllApplication;
		const sync = vi.spyOn(syncAll, 'syncAllWithinMutation');

		await plugin.saveActivityFamilies(['push']);
		expect(plugin.getSettingsState().kind).toBe('recovery');

		const retry = plugin.retrySettingsLoad();
		await policyWriteStartedPromise;
		plugin.fireWorkspaceReady();
		expect(sync).not.toHaveBeenCalled();

		releasePolicyWrite();
		await retry;
		expect(plugin.getSettingsState().kind).toBe('recovery');

		await plugin.retrySettingsLoad();
		await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(1));
		await vi.waitFor(() =>
			expect(plugin.getSettingsState()).toMatchObject({
				kind: 'ready',
				settings: {
					automaticSync: {
						lastAutomaticSync: {
							trigger: 'startup',
							result: 'empty',
						},
					},
				},
			}),
		);
	});

	it('does not register startup readiness on Mobile', async () => {
		obsidianPlatform.isMobileApp = true;
		const startupEnabled = {
			...EMPTY,
			automaticSync: { ...EMPTY.automaticSync, syncOnStartup: true },
		};
		const plugin = fakePlugin(
			async () => startupEnabled,
			async () => undefined,
			{
				workspaceReady: true,
			},
		);
		const trigger = vi
			.spyOn(plugin, 'triggerAutomaticSync')
			.mockResolvedValue({ kind: 'not-attempted', reason: 'disabled' });

		await plugin.onload();

		expect(plugin.app.workspace.onLayoutReady.mock.calls).toHaveLength(1);
		expect(trigger).not.toHaveBeenCalled();
	});

	it('keeps periodic sync and its cadence while the window is hidden and restored', async () => {
		vi.useFakeTimers();
		const periodic = {
			...EMPTY,
			automaticSync: {
				...EMPTY.automaticSync,
				periodicSyncEnabled: true,
				periodicSyncIntervalMinutes: 30,
			},
		};
		const plugin = fakePlugin(
			async () => periodic,
			async () => undefined,
			{
				workspaceReady: true,
			},
		);
		const trigger = vi
			.spyOn(plugin, 'triggerAutomaticSync')
			.mockResolvedValue({ kind: 'busy' } as never);

		await plugin.onload();
		const visibility = activeDocument as Document & EventTarget;
		await vi.advanceTimersByTimeAsync(15 * 60_000);
		Object.defineProperty(visibility, 'visibilityState', {
			configurable: true,
			value: 'hidden',
		});
		visibility.dispatchEvent(new Event('visibilitychange'));
		await vi.advanceTimersByTimeAsync(15 * 60_000);
		expect(trigger).toHaveBeenCalledOnce();

		await vi.advanceTimersByTimeAsync(15 * 60_000);
		Object.defineProperty(visibility, 'visibilityState', {
			configurable: true,
			value: 'visible',
		});
		visibility.dispatchEvent(new Event('visibilitychange'));
		await vi.advanceTimersByTimeAsync(15 * 60_000 - 1);
		expect(trigger).toHaveBeenCalledOnce();
		await vi.advanceTimersByTimeAsync(1);
		expect(trigger).toHaveBeenCalledTimes(2);
		expect(trigger).toHaveBeenCalledWith('periodic');
		plugin.onunload();
	});

	it('does not run periodic sync on Mobile', async () => {
		vi.useFakeTimers();
		obsidianPlatform.isMobileApp = true;
		const periodic = {
			...EMPTY,
			automaticSync: {
				...EMPTY.automaticSync,
				periodicSyncEnabled: true,
				periodicSyncIntervalMinutes: 30,
			},
		};
		const plugin = fakePlugin(
			async () => periodic,
			async () => undefined,
			{ workspaceReady: true },
		);
		const trigger = vi
			.spyOn(plugin, 'triggerAutomaticSync')
			.mockResolvedValue({ kind: 'busy' } as never);

		await plugin.onload();
		await vi.advanceTimersByTimeAsync(4 * 60 * 60_000);

		expect(trigger).not.toHaveBeenCalled();
		plugin.onunload();
	});

	it('records busy when periodic sync crosses its next due interval', async () => {
		vi.useFakeTimers();
		const periodic = {
			...FOLLOWED,
			automaticSync: {
				...FOLLOWED.automaticSync,
				periodicSyncEnabled: true,
				periodicSyncIntervalMinutes: 30,
			},
		};
		const persisted: unknown[] = [];
		const plugin = fakePlugin(
			async () => periodic,
			async (candidate) => {
				persisted.push(candidate);
			},
			{ workspaceReady: true },
		);
		let releaseSync!: () => void;
		let signalSyncStarted!: () => void;
		const syncGate = new Promise<void>((resolve) => {
			releaseSync = resolve;
		});
		const syncStarted = new Promise<void>((resolve) => {
			signalSyncStarted = resolve;
		});
		await plugin.onload();
		const syncAll = (
			plugin as unknown as {
				syncAllApplication: {
					syncAllWithinMutation: () => Promise<SyncAllResult>;
				};
			}
		).syncAllApplication;
		const sync = vi
			.spyOn(syncAll, 'syncAllWithinMutation')
			.mockImplementation(async () => {
				signalSyncStarted();
				await syncGate;
				return { kind: 'empty' };
			});
		await vi.advanceTimersByTimeAsync(30 * 60_000);
		await syncStarted;
		await vi.advanceTimersByTimeAsync(35 * 60_000);
		expect(sync).toHaveBeenCalledOnce();

		releaseSync();
		await vi.advanceTimersByTimeAsync(0);
		expect(
			persisted.some((candidate) => {
				if (!candidate || typeof candidate !== 'object') return false;
				const status = (
					candidate as {
						automaticSync?: {
							lastAutomaticSync?: {
								trigger?: string;
								result?: string;
							};
						};
					}
				).automaticSync?.lastAutomaticSync;
				return (
					status?.trigger === 'periodic' && status.result === 'busy'
				);
			}),
		).toBe(true);
		expect(sync).toHaveBeenCalledOnce();
		await vi.advanceTimersByTimeAsync(30 * 60_000 - 1);
		expect(sync).toHaveBeenCalledOnce();
		await vi.advanceTimersByTimeAsync(1);
		expect(sync).toHaveBeenCalledTimes(2);
		plugin.onunload();
	});

	it('keeps periodic cadence across unrelated settings writes', async () => {
		vi.useFakeTimers();
		const periodic = {
			...EMPTY,
			automaticSync: {
				...EMPTY.automaticSync,
				periodicSyncEnabled: true,
				periodicSyncIntervalMinutes: 30,
			},
		};
		const plugin = fakePlugin(
			async () => periodic,
			async () => undefined,
			{
				workspaceReady: true,
			},
		);
		const trigger = vi
			.spyOn(plugin, 'triggerAutomaticSync')
			.mockResolvedValue({ kind: 'busy' } as never);

		await plugin.onload();
		await vi.advanceTimersByTimeAsync(20 * 60_000);
		await plugin.saveActivityFamilies(['push']);
		await vi.advanceTimersByTimeAsync(10 * 60_000);

		expect(trigger).toHaveBeenCalledOnce();
		expect(trigger).toHaveBeenCalledWith('periodic');
	});

	it('pauses periodic sync through settings recovery and resumes fresh', async () => {
		vi.useFakeTimers();
		const periodic = {
			...EMPTY,
			automaticSync: {
				...EMPTY.automaticSync,
				periodicSyncEnabled: true,
				periodicSyncIntervalMinutes: 30,
			},
		};
		const saveData = vi
			.fn<(...args: unknown[]) => Promise<void>>()
			.mockRejectedValueOnce(new Error('write failed'))
			.mockResolvedValue(undefined);
		const plugin = fakePlugin(async () => periodic, saveData, {
			workspaceReady: true,
		});
		const trigger = vi
			.spyOn(plugin, 'triggerAutomaticSync')
			.mockResolvedValue({ kind: 'busy' } as never);

		await plugin.onload();
		await vi.advanceTimersByTimeAsync(10 * 60_000);
		await plugin.saveActivityFamilies(['push']);
		expect(plugin.getSettingsState().kind).toBe('recovery');
		await vi.advanceTimersByTimeAsync(60 * 60_000);
		expect(trigger).not.toHaveBeenCalled();

		await plugin.retrySettingsLoad();
		await vi.advanceTimersByTimeAsync(30 * 60_000 - 1);
		expect(trigger).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(trigger).toHaveBeenCalledOnce();
		expect(trigger).toHaveBeenCalledWith('periodic');
	});

	it('cancels startup readiness on unload', async () => {
		const startupEnabled = {
			...EMPTY,
			automaticSync: { ...EMPTY.automaticSync, syncOnStartup: true },
		};
		const plugin = fakePlugin(async () => startupEnabled);
		const trigger = vi
			.spyOn(plugin, 'triggerAutomaticSync')
			.mockResolvedValue({ kind: 'not-attempted', reason: 'disabled' });

		await plugin.onload();
		plugin.onunload();
		plugin.fireWorkspaceReady();

		expect(trigger).not.toHaveBeenCalled();
	});

	it('does not reset non-resettable recovery states', async () => {
		const cases = [
			{
				loadData: async () => {
					throw new Error('unavailable');
				},
				diagnostic: { kind: 'read-failure' },
			},
			{
				loadData: async () => ({
					schemaVersion: 5,
					followedPeople: [],
				}),
				diagnostic: {
					kind: 'validation',
					classification: 'future-schema',
				},
			},
			{
				loadData: async () => {
					const input = {};
					Object.defineProperty(input, 'schemaVersion', {
						enumerable: true,
						get: () => 1,
					});
					return input;
				},
				diagnostic: {
					kind: 'validation',
					classification: 'unclassifiable',
				},
			},
		];

		for (const scenario of cases) {
			const saveData = vi.fn(async () => undefined);
			const plugin = fakePlugin(scenario.loadData, saveData);
			await plugin.onload();
			await plugin.resetSettings();

			expect(plugin.getSettingsState()).toMatchObject({
				kind: 'recovery',
				diagnostic: scenario.diagnostic,
			});
			expect(saveData).not.toHaveBeenCalled();
		}
	});

	it('serializes concurrent retries without a global operation guard', async () => {
		let release!: (value: unknown) => void;
		const pending = new Promise<unknown>((resolve) => {
			release = resolve;
		});
		let reads = 0;
		const plugin = fakePlugin(async () => {
			reads += 1;
			if (reads === 1) throw new Error('unavailable');
			return pending;
		});

		await plugin.onload();
		const first = plugin.retrySettingsLoad();
		const second = plugin.retrySettingsLoad();
		expect(plugin.isRecoveryActionPending()).toBe(true);
		release(EMPTY);
		await Promise.all([first, second]);

		expect(reads).toBe(2);
		expect(plugin.getSettingsState().kind).toBe('ready');
	});

	it('recovers from malformed data on a valid retry without writing', async () => {
		let reads = 0;
		const saveData = vi.fn(async () => undefined);
		const plugin = fakePlugin(async () => {
			reads += 1;
			return reads === 1 ? { malformed: true } : EMPTY;
		}, saveData);

		await plugin.onload();
		await plugin.retrySettingsLoad();

		expect(plugin.getSettingsState()).toEqual({
			kind: 'ready',
			settings: EMPTY,
		});
		expect(saveData).not.toHaveBeenCalled();
	});

	it('updates recovery when a retry becomes unreadable', async () => {
		let reads = 0;
		const plugin = fakePlugin(async () => {
			reads += 1;
			if (reads === 1) return { malformed: true };
			throw new Error('unavailable');
		});

		await plugin.onload();
		await plugin.retrySettingsLoad();

		expect(plugin.getSettingsState()).toEqual({
			kind: 'recovery',
			diagnostic: { kind: 'read-failure' },
		});
	});

	it('coalesces Retry behind a pending Reset', async () => {
		let release!: () => void;
		const pendingSave = new Promise<void>((resolve) => {
			release = resolve;
		});
		let reads = 0;
		const saveData = vi.fn(() => pendingSave);
		const plugin = fakePlugin(async () => {
			reads += 1;
			return { malformed: true };
		}, saveData);

		await plugin.onload();
		const reset = plugin.resetSettings();
		const retry = plugin.retrySettingsLoad();

		expect(plugin.isRecoveryActionPending()).toBe(true);
		expect(reads).toBe(1);
		release();
		await Promise.all([reset, retry]);

		expect(saveData).toHaveBeenCalledTimes(1);
		expect(plugin.getSettingsState().kind).toBe('ready');
	});

	it('commits reset settings only after the persistence write succeeds', async () => {
		const saveData = vi.fn(async () => undefined);
		const plugin = fakePlugin(async () => ({ malformed: true }), saveData);

		await plugin.onload();
		await plugin.resetSettings();

		expect(saveData).toHaveBeenCalledWith(EMPTY);
		expect(plugin.getSettingsState()).toEqual({
			kind: 'ready',
			settings: EMPTY,
		});
	});

	it('requires confirmation before resetting settings', async () => {
		const confirm = vi.fn<(message: string) => boolean>(() => false);
		vi.stubGlobal('window', { confirm });
		const saveData = vi.fn(async () => undefined);
		const plugin = fakePlugin(async () => ({ malformed: true }), saveData);

		await plugin.onload();
		await plugin.resetSettings();

		expect(confirm).toHaveBeenCalledTimes(1);
		expect(confirm.mock.calls[0]?.[0]).toContain(
			'followed-person configuration',
		);
		expect(confirm.mock.calls[0]?.[0]).toContain('synchronization history');
		expect(confirm.mock.calls[0]?.[0]).toContain('deduplication state');
		expect(confirm.mock.calls[0]?.[0]).toContain('provider-policy state');
		expect(confirm.mock.calls[0]?.[0]).toContain(
			'follow people again afterward',
		);
		expect(confirm.mock.calls[0]?.[0]).toContain(
			'existing notes untouched',
		);
		expect(confirm.mock.calls[0]?.[0]).toContain(
			'existing DevRadar activity remains',
		);
		expect(confirm.mock.calls[0]?.[0]).toContain('no GitHub requests');
		expect(confirm.mock.calls[0]?.[0]).toContain(
			'not delete, rename, move, or overwrite',
		);
		expect(saveData).not.toHaveBeenCalled();
		expect(plugin.getSettingsState().kind).toBe('recovery');
	});

	it('wires confirmed Unfollow through persisted settings and preserves provider policy', async () => {
		const confirm = vi.fn<(message: string) => boolean>(() => true);
		vi.stubGlobal('window', { confirm });
		const saveData = vi.fn(async (_data: unknown) => undefined);
		const initial = {
			...FOLLOWED,
			githubRequestPolicy: {
				rateLimitNotBefore: '2026-09-30T00:00:00.000Z',
			},
		};
		const plugin = fakePlugin(async () => initial, saveData);

		await plugin.onload();
		await expect(plugin.unfollow('583231')).resolves.toEqual({
			kind: 'unfollowed',
			username: 'octocat',
		});

		expect(confirm).toHaveBeenCalledTimes(1);
		expect(confirm.mock.calls[0]?.[0]).toContain('person note');
		expect(confirm.mock.calls[0]?.[0]).toContain(
			'DevRadar-managed section',
		);
		expect(confirm.mock.calls[0]?.[0]).toContain('recorded activity');
		expect(confirm.mock.calls[0]?.[0]).toContain('user-authored content');
		expect(saveData).toHaveBeenCalledTimes(1);
		expect(saveData.mock.calls[0]?.[0]).toMatchObject({
			followedPeople: [],
			githubRequestPolicy: initial.githubRequestPolicy,
		});
		expect(plugin.getSettingsState()).toMatchObject({
			kind: 'ready',
			settings: { followedPeople: [] },
		});
	});

	it('routes a tracking-start edit through the persisted management service', async () => {
		const saveData = vi.fn(async (_data: unknown) => undefined);
		const plugin = fakePlugin(async () => FOLLOWED, saveData);

		await plugin.onload();
		await expect(
			plugin.changeTrackingStart('583231', {
				mode: 'from-date',
				at: '2026-08-15T10:30:00.000Z',
			}),
		).resolves.toEqual({
			kind: 'updated',
			username: 'octocat',
			trackingStart: {
				mode: 'from-date',
				at: '2026-08-15T10:30:00.000Z',
			},
		});

		expect(saveData).toHaveBeenCalledTimes(1);
		expect(saveData.mock.calls[0]?.[0]).toMatchObject({
			followedPeople: [
				{
					githubAccountId: '583231',
					trackingStart: {
						mode: 'from-date',
						at: '2026-08-15T10:30:00.000Z',
					},
					syncState: FOLLOWED.followedPeople[0]?.syncState,
				},
			],
		});
	});

	it('routes a note destination edit through the existing note and settings services', async () => {
		const saveData = vi.fn(async (_data: unknown) => undefined);
		const plugin = fakePlugin(async () => FOLLOWED, saveData);

		await plugin.onload();
		await expect(
			plugin.changeNotePath('583231', 'new.md'),
		).resolves.toEqual({
			kind: 'updated',
			username: 'octocat',
			notePath: 'new.md',
			noteDisposition: 'created',
		});

		expect(plugin.app.vault.create.mock.calls).toHaveLength(1);
		expect(plugin.app.vault.create.mock.calls[0]?.[0]).toBe('new.md');
		expect(plugin.app.vault.create.mock.calls[0]?.[1]).toContain(
			'github-id="583231"',
		);
		expect(saveData).toHaveBeenCalledTimes(1);
		expect(saveData.mock.calls[0]?.[0]).toMatchObject({
			followedPeople: [{ githubAccountId: '583231', notePath: 'new.md' }],
		});
	});

	it('composes management and selected activity families across Sync One and Sync All', async () => {
		const plugin = fakePlugin(async () => EMPTY);
		await plugin.onload();

		const composed = plugin as unknown as {
			followApplication: {
				dependencies: { github: GitHubAdapter; notes: NotePersistence };
			};
			syncOneApplication: {
				syncOne: (selection: {
					githubAccountId: string;
				}) => Promise<SyncOneResult>;
			};
			syncAllApplication: {
				syncAll: () => Promise<SyncAllResult>;
			};
		};
		const github = composed.followApplication.dependencies.github;
		const asActivity = <T>(result: ValidationResult<T>): T => {
			if (!result.ok) throw new Error(result.error.message);
			return result.value;
		};
		const push1 = asActivity(
			createPushActivity({
				providerEventId: '200',
				timestamp: '2026-08-20T00:00:00Z',
				repository: 'octocat/hello-world',
				ref: 'refs/heads/main',
			}),
		);
		const review1 = asActivity(
			createPullRequestReviewActivity({
				providerEventId: '201',
				timestamp: '2026-08-21T00:00:00Z',
				repository: 'octocat/hello-world',
				number: 5,
				reviewId: 501,
			}),
		);
		const comment1 = asActivity(
			createIssueCommentActivity({
				providerEventId: '202',
				timestamp: '2026-08-22T00:00:00Z',
				repository: 'octocat/hello-world',
				number: 6,
				target: 'issue',
				commentId: 502,
			}),
		);
		const review2 = asActivity(
			createPullRequestReviewActivity({
				providerEventId: '203',
				timestamp: '2026-08-24T00:00:00Z',
				repository: 'octocat/hello-world',
				number: 7,
				reviewId: 503,
			}),
		);
		const comment2 = asActivity(
			createIssueCommentActivity({
				providerEventId: '204',
				timestamp: '2026-08-24T01:00:00Z',
				repository: 'octocat/hello-world',
				number: 8,
				target: 'pull-request',
				commentId: 504,
			}),
		);
		const push2 = asActivity(
			createPushActivity({
				providerEventId: '205',
				timestamp: '2026-08-24T02:00:00Z',
				repository: 'octocat/hello-world',
				ref: 'refs/heads/feature',
			}),
		);
		const reviewBeforeTrackingStart = asActivity(
			createPullRequestReviewActivity({
				providerEventId: '209',
				timestamp: '2026-08-22T12:00:00Z',
				repository: 'octocat/hello-world',
				number: 11,
				reviewId: 508,
			}),
		);
		const review3 = asActivity(
			createPullRequestReviewActivity({
				providerEventId: '206',
				timestamp: '2026-08-25T00:00:00Z',
				repository: 'octocat/hello-world',
				number: 9,
				reviewId: 506,
			}),
		);
		const comment3 = asActivity(
			createIssueCommentActivity({
				providerEventId: '207',
				timestamp: '2026-08-25T01:00:00Z',
				repository: 'octocat/hello-world',
				number: 10,
				target: 'issue',
				commentId: 507,
			}),
		);
		const push3 = asActivity(
			createPushActivity({
				providerEventId: '208',
				timestamp: '2026-08-25T02:00:00Z',
				repository: 'octocat/hello-world',
				ref: 'refs/heads/next',
			}),
		);
		let activityFeed = [push1, review1, comment1];
		const noteMarkdown = new Map<string, string>();
		const notes = composed.followApplication.dependencies.notes;
		vi.spyOn(notes, 'prepareAssociation').mockImplementation(
			async (path, identity, transform) => {
				const current = noteMarkdown.get(path);
				if (current === undefined) {
					const created = renderNewPersonNote(identity);
					if (!created.ok)
						throw new Error('invalid in-memory note identity');
					noteMarkdown.set(path, created.value);
					return { kind: 'created' };
				}
				const association = transform(current);
				if (association.kind === 'reject')
					return {
						kind: 'failed',
						error: {
							kind: 'transform-rejection',
							error: association.error,
						},
					};
				if (association.kind === 'reuse') return { kind: 'reused' };
				noteMarkdown.set(path, association.markdown);
				return { kind: 'initialized' };
			},
		);
		vi.spyOn(notes, 'read').mockImplementation(async (path) => {
			const markdown = noteMarkdown.get(path);
			return markdown === undefined
				? { kind: 'failed', error: { kind: 'missing-target' } }
				: { kind: 'read', markdown };
		});
		vi.spyOn(notes, 'process').mockImplementation(
			async (path, transform) => {
				const current = noteMarkdown.get(path);
				if (current === undefined)
					return {
						kind: 'failed',
						error: { kind: 'missing-target' },
					};
				const result = transform(current);
				if (result.kind === 'reject')
					return {
						kind: 'failed',
						error: {
							kind: 'transform-rejection',
							error: result.error,
						},
					};
				noteMarkdown.set(path, result.markdown);
				return {
					kind: result.markdown === current ? 'unchanged' : 'changed',
				};
			},
		);
		vi.spyOn(github, 'resolveIdentity').mockResolvedValue({
			kind: 'success',
			requestAttempted: true,
			data: { username: 'octocat', githubAccountId: '583231' },
			policy: {},
		});
		vi.spyOn(github, 'retrieveEvents').mockImplementation(async () => ({
			kind: 'success',
			requestAttempted: true,
			policy: {},
			data: { activities: activityFeed },
		}));
		const readySettings = () => {
			const state = plugin.getSettingsState();
			if (state.kind !== 'ready')
				throw new Error('expected ready settings');
			return state.settings;
		};
		const syncOne = () =>
			composed.syncOneApplication.syncOne({
				githubAccountId: '583231',
			});
		const syncAll = () => composed.syncAllApplication.syncAll();
		const addUserContent = (markdown: string) =>
			markdown.replace(
				'<!-- devradar:begin',
				'Personal note before the managed section.\n\n<!-- devradar:begin',
			) + '\n\nPersonal note after the managed section.';
		const count = (markdown: string, pattern: RegExp) =>
			Array.from(markdown.matchAll(pattern)).length;

		await expect(
			plugin.follow({
				username: 'octocat',
				notePath: 'People/octocat.md',
				trackingStart: { mode: 'available-recent' },
			}),
		).resolves.toMatchObject({
			kind: 'followed',
			noteDisposition: 'created',
		});
		const oldPath = 'People/octocat.md';
		const afterFollow = noteMarkdown.get(oldPath);
		if (!afterFollow) throw new Error('follow did not create its note');
		noteMarkdown.set(oldPath, addUserContent(afterFollow));

		expect(readySettings().enabledActivityFamilies).toEqual([
			'push',
			'pull-request',
			'issue',
		]);
		expect(await syncOne()).toEqual({ kind: 'updated' });
		let oldNote = noteMarkdown.get(oldPath)!;
		expect(oldNote).toContain('Personal note before the managed section.');
		expect(oldNote).toContain('Personal note after the managed section.');
		expect(oldNote).toContain('Push to [octocat/hello-world]');
		expect(oldNote).not.toContain('Pull-request review on');
		expect(oldNote).not.toContain('Issue comment on');
		expect(readySettings().followedPeople[0]?.syncState.seenEvents).toEqual(
			[{ id: '200', createdAt: push1.timestamp }],
		);

		await expect(
			plugin.saveActivityFamilies(['pull-request-review', 'comment']),
		).resolves.toMatchObject({ kind: 'saved' });
		expect(readySettings().enabledActivityFamilies).toEqual([
			'pull-request-review',
			'comment',
		]);
		expect(await syncOne()).toEqual({ kind: 'updated' });
		oldNote = noteMarkdown.get(oldPath)!;
		expect(oldNote).toContain('Pull-request review on [#5]');
		expect(oldNote).toContain('Issue comment on [#6]');
		expect(count(oldNote, /^- `[^`]+` — Pull-request review/gm)).toBe(1);
		expect(count(oldNote, /^- `[^`]+` — Issue comment/gm)).toBe(1);
		expect(readySettings().followedPeople[0]?.syncState.seenEvents).toEqual(
			expect.arrayContaining([
				{ id: '200', createdAt: push1.timestamp },
				{ id: '201', createdAt: review1.timestamp },
				{ id: '202', createdAt: comment1.timestamp },
			]),
		);

		activityFeed = [push1, review1, comment1, review2, comment2, push2];
		const syncAllResult = await syncAll();
		expect(syncAllResult).toMatchObject({
			kind: 'completed',
			outcomes: [{ username: 'octocat', result: { kind: 'updated' } }],
		});
		oldNote = noteMarkdown.get(oldPath)!;
		expect(oldNote).toContain('Pull-request review on [#7]');
		expect(oldNote).toContain('Pull-request comment on [#8]');
		expect(oldNote).not.toContain(renderActivityEntry(push2));
		expect(
			readySettings().followedPeople[0]?.syncState.seenEvents,
		).not.toContainEqual(
			expect.objectContaining({ id: push2.providerEventId }),
		);
		const beforeRepeatedSyncAll = oldNote;
		expect(await syncAll()).toMatchObject({
			kind: 'completed',
			outcomes: [{ result: { kind: 'unchanged' } }],
		});
		expect(noteMarkdown.get(oldPath)).toBe(beforeRepeatedSyncAll);

		const stateBeforeManagement = readySettings();
		const personBeforeManagement = stateBeforeManagement.followedPeople[0];
		if (!personBeforeManagement)
			throw new Error('expected followed person before management edits');
		await expect(
			plugin.changeTrackingStart('583231', {
				mode: 'from-date',
				at: '2026-08-23T00:00:00.000Z',
			}),
		).resolves.toMatchObject({ kind: 'updated' });
		expect(readySettings().followedPeople[0]?.syncState).toEqual(
			personBeforeManagement.syncState,
		);

		const newPath = 'People/octocat-current.md';
		const oldNoteBeforeDestinationChange = noteMarkdown.get(oldPath)!;
		await expect(
			plugin.changeNotePath('583231', newPath),
		).resolves.toMatchObject({
			kind: 'updated',
			notePath: newPath,
			noteDisposition: 'created',
		});
		expect(readySettings().followedPeople[0]).toMatchObject({
			notePath: newPath,
			syncState: personBeforeManagement.syncState,
		});
		expect(noteMarkdown.get(oldPath)).toBe(oldNoteBeforeDestinationChange);
		const newNote = noteMarkdown.get(newPath);
		if (!newNote)
			throw new Error('destination change did not prepare a note');
		noteMarkdown.set(newPath, addUserContent(newNote));
		activityFeed = [
			push1,
			review1,
			comment1,
			review2,
			comment2,
			push2,
			reviewBeforeTrackingStart,
			review3,
			comment3,
			push3,
		];
		expect(await syncOne()).toEqual({ kind: 'updated' });
		const newNoteAfterSync = noteMarkdown.get(newPath)!;
		expect(newNoteAfterSync).toContain(
			'Personal note before the managed section.',
		);
		expect(newNoteAfterSync).toContain(
			'Personal note after the managed section.',
		);
		expect(newNoteAfterSync).toContain('Pull-request review on [#9]');
		expect(newNoteAfterSync).toContain('Issue comment on [#10]');
		expect(newNoteAfterSync).not.toContain(
			renderActivityEntry(reviewBeforeTrackingStart),
		);
		expect(
			readySettings().followedPeople[0]?.syncState.seenEvents,
		).not.toContainEqual(
			expect.objectContaining({
				id: reviewBeforeTrackingStart.providerEventId,
			}),
		);
		expect(newNoteAfterSync).not.toContain('Pull-request review on [#7]');
		expect(newNoteAfterSync).not.toContain('Pull-request comment on [#8]');
		expect(newNoteAfterSync).not.toContain('Push to [octocat/hello-world]');
		expect(noteMarkdown.get(oldPath)).toBe(oldNoteBeforeDestinationChange);

		const oldNoteBeforeUnfollow = noteMarkdown.get(oldPath)!;
		const newNoteBeforeUnfollow = noteMarkdown.get(newPath)!;
		await expect(plugin.unfollow('583231')).resolves.toEqual({
			kind: 'unfollowed',
			username: 'octocat',
		});
		expect(readySettings().followedPeople).toEqual([]);
		expect(noteMarkdown.get(oldPath)).toBe(oldNoteBeforeUnfollow);
		expect(noteMarkdown.get(newPath)).toBe(newNoteBeforeUnfollow);

		await expect(
			plugin.follow({
				username: 'octocat',
				notePath: oldPath,
				trackingStart: {
					mode: 'from-date',
					at: '2026-08-23T00:00:00.000Z',
				},
			}),
		).resolves.toMatchObject({
			kind: 'followed',
			noteDisposition: 'reused',
		});
		expect(noteMarkdown.get(oldPath)).toBe(oldNoteBeforeUnfollow);
		expect(await syncOne()).toEqual({ kind: 'updated' });
		oldNote = noteMarkdown.get(oldPath)!;
		expect(count(oldNote, /^- `[^`]+` — Pull-request review/gm)).toBe(3);
		expect(
			count(oldNote, /^- `[^`]+` — (?:Issue|Pull-request) comment/gm),
		).toBe(3);
		const canonicalEntries = oldNote
			.split('\n')
			.filter((line) => line.startsWith('- `'));
		expect(new Set(canonicalEntries).size).toBe(canonicalEntries.length);
		expect(oldNote).toContain('Personal note before the managed section.');
		expect(oldNote).toContain('Personal note after the managed section.');
		const afterRefollowSync = oldNote;
		expect(await syncOne()).toEqual({ kind: 'unchanged' });
		expect(noteMarkdown.get(oldPath)).toBe(afterRefollowSync);
	});

	it('keeps recovery state and exposes retry after a reset write failure', async () => {
		const plugin = fakePlugin(
			async () => ({ malformed: true }),
			async () => {
				throw new Error('read-only');
			},
		);

		await plugin.onload();
		await plugin.resetSettings();

		expect(plugin.getSettingsState()).toEqual({
			kind: 'recovery',
			diagnostic: { kind: 'write-failure' },
		});
		await plugin.resetSettings();
		expect(plugin.getSettingsState()).toEqual({
			kind: 'recovery',
			diagnostic: { kind: 'write-failure' },
		});
	});

	it('keeps reset candidate validation failures non-resettable', async () => {
		const plugin = fakePlugin(async () => ({ malformed: true }));
		await plugin.onload();

		const persistence = (
			plugin as unknown as {
				persistence: {
					save(candidate: unknown): Promise<unknown>;
				};
			}
		).persistence;
		persistence.save = async () => ({
			kind: 'candidate-validation-failure',
			error: {
				code: 'invalid-type',
				path: '',
				message: 'candidate is invalid',
			},
		});

		await plugin.resetSettings();

		expect(plugin.getSettingsState()).toEqual({
			kind: 'recovery',
			diagnostic: { kind: 'internal-failure' },
		});
	});
});

describe('Sync One command wiring', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
		obsidianPlatform.isMobile = false;
		obsidianPlatform.isMobileApp = false;
		obsidianNotice.mockReset();
		modalState.instances.length = 0;
		vi.stubGlobal('window', { confirm: vi.fn(() => true) });
	});

	it('fails closed on Mobile before opening the picker', async () => {
		obsidianPlatform.isMobileApp = true;
		const plugin = fakePlugin(async () => EMPTY);

		await plugin.onload();
		await syncOneCommand(plugin).callback?.();

		expect(modalState.instances).toHaveLength(0);
		expect(obsidianNotice).toHaveBeenCalledWith(
			'Sync one is unavailable on mobile.',
		);
	});

	it('reports when there are no followed people', async () => {
		const plugin = fakePlugin(async () => EMPTY);

		await plugin.onload();
		await syncOneCommand(plugin).callback?.();

		expect(modalState.instances).toHaveLength(0);
		expect(obsidianNotice).toHaveBeenCalledWith(
			'No followed people are available to sync.',
		);
	});

	it('passes only the durable account ID after picker selection', async () => {
		const plugin = fakePlugin(async () => FOLLOWED);
		await plugin.onload();
		const application = (
			plugin as unknown as {
				syncOneApplication: {
					syncOne: (selection: unknown) => Promise<unknown>;
				};
			}
		).syncOneApplication;
		const syncOne = vi
			.spyOn(application, 'syncOne')
			.mockResolvedValue({ kind: 'unchanged' });

		await syncOneCommand(plugin).callback?.();
		const picker = pickerInstance();
		picker.onChooseItem({
			username: 'octocat',
			githubAccountId: '583231',
		});
		await Promise.resolve();

		expect(syncOne).toHaveBeenCalledWith({ githubAccountId: '583231' });
	});

	it('does not invoke Sync One when the picker is cancelled', async () => {
		const plugin = fakePlugin(async () => FOLLOWED);
		await plugin.onload();
		const application = (
			plugin as unknown as {
				syncOneApplication: {
					syncOne: (selection: unknown) => Promise<unknown>;
				};
			}
		).syncOneApplication;
		const syncOne = vi
			.spyOn(application, 'syncOne')
			.mockResolvedValue({ kind: 'unchanged' });

		await syncOneCommand(plugin).callback?.();
		pickerInstance().onClose();
		await Promise.resolve();

		expect(syncOne).not.toHaveBeenCalled();
		expect(obsidianNotice).not.toHaveBeenCalled();
		await syncOneCommand(plugin).callback?.();
		expect(modalState.instances).toHaveLength(2);
	});

	it('coalesces command activation while picker or Sync One is pending', async () => {
		const plugin = fakePlugin(async () => FOLLOWED);
		await plugin.onload();
		const application = (
			plugin as unknown as {
				syncOneApplication: {
					syncOne: (selection: unknown) => Promise<unknown>;
				};
			}
		).syncOneApplication;
		let release!: (value: { kind: 'unchanged' }) => void;
		const pending = new Promise<{ kind: 'unchanged' }>((resolve) => {
			release = resolve;
		});
		const syncOne = vi
			.spyOn(application, 'syncOne')
			.mockReturnValue(pending);

		await syncOneCommand(plugin).callback?.();
		await syncOneCommand(plugin).callback?.();
		expect(modalState.instances).toHaveLength(1);
		expect(syncOne).not.toHaveBeenCalled();
		expect(obsidianNotice).toHaveBeenCalledWith(
			'A sync is already in progress.',
		);

		const picker = pickerInstance();
		picker.onClose();
		picker.onChooseItem({
			username: 'octocat',
			githubAccountId: '583231',
		});
		await Promise.resolve();
		await syncOneCommand(plugin).callback?.();
		expect(syncOne).toHaveBeenCalledTimes(1);
		expect(modalState.instances).toHaveLength(1);

		release({ kind: 'unchanged' });
		await pending;
		await Promise.resolve();
	});

	it('maps every Sync One result to concise safe feedback', async () => {
		const plugin = fakePlugin(async () => FOLLOWED);
		await plugin.onload();
		const application = (
			plugin as unknown as {
				syncOneApplication: {
					syncOne: (
						selection: unknown,
					) => Promise<SyncOneApplicationResult>;
				};
			}
		).syncOneApplication;
		const syncOne = vi.spyOn(application, 'syncOne');
		const cases: ReadonlyArray<
			readonly [SyncOneApplicationResult, string]
		> = [
			[{ kind: 'updated' }, "Sync one updated the person's note."],
			[{ kind: 'unchanged' }, 'Sync one found no changes.'],
			[
				{
					kind: 'condition-tracking-failure',
					result: { kind: 'updated' },
				},
				"Sync one updated the person's note, but condition status could not be saved. Settings need recovery.",
			],
			[
				{ kind: 'skipped', reason: 'provider-policy' },
				'Sync one skipped: GitHub policy is active.',
			],
			[
				{ kind: 'failed', reason: 'settings-not-ready' },
				'Sync one is unavailable until settings are ready.',
			],
			[
				{ kind: 'failed', reason: 'unsupported-platform' },
				'Sync one is unavailable on mobile.',
			],
			[
				{ kind: 'failed', reason: 'invalid-selection' },
				'Sync one could not find the selected person.',
			],
			[
				{ kind: 'failed', reason: 'configuration' },
				'Sync one could not use the current configuration.',
			],
			[
				{ kind: 'failed', reason: 'provider' },
				'Sync one could not retrieve GitHub activity.',
			],
			[
				{ kind: 'failed', reason: 'note' },
				'Sync one could not update the associated note.',
			],
			[
				{ kind: 'failed', reason: 'persistence' },
				'Sync one could not save synchronization state.',
			],
			[
				{ kind: 'failed', reason: 'internal' },
				'Sync one failed unexpectedly.',
			],
		];

		for (const [result, message] of cases) {
			syncOne.mockResolvedValueOnce(result);
			await syncOneCommand(plugin).callback?.();
			latestPicker().onChooseItem({
				username: 'octocat',
				githubAccountId: '583231',
			});
			await Promise.resolve();
			expect(obsidianNotice).toHaveBeenLastCalledWith(message);
		}
	});

	it('handles an application rejection without an unhandled promise', async () => {
		const plugin = fakePlugin(async () => FOLLOWED);
		await plugin.onload();
		const application = (
			plugin as unknown as {
				syncOneApplication: {
					syncOne: (selection: unknown) => Promise<unknown>;
				};
			}
		).syncOneApplication;
		vi.spyOn(application, 'syncOne').mockRejectedValue(new Error('boom'));

		await syncOneCommand(plugin).callback?.();
		pickerInstance().onChooseItem({
			username: 'octocat',
			githubAccountId: '583231',
		});
		await Promise.resolve();
		await Promise.resolve();

		expect(obsidianNotice).toHaveBeenCalledWith(
			'Sync one failed unexpectedly.',
		);
	});
});

describe('Sync All command wiring', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
		obsidianPlatform.isMobile = false;
		obsidianPlatform.isMobileApp = false;
		obsidianNotice.mockReset();
		modalState.instances.length = 0;
		vi.stubGlobal('window', { confirm: vi.fn(() => true) });
	});

	it('registers Sync All while retaining the Sync One command', async () => {
		const plugin = fakePlugin(async () => EMPTY);

		await plugin.onload();

		expect(syncAllCommand(plugin)).toMatchObject({
			id: 'sync-all-followed-people',
		});
		expect(syncOneCommand(plugin)).toMatchObject({
			id: 'sync-one-followed-person',
		});
	});

	it('keeps the command registered and fails closed on Mobile', async () => {
		obsidianPlatform.isMobileApp = true;
		const plugin = fakePlugin(async () => FOLLOWED);

		await plugin.onload();
		await syncAllCommand(plugin).callback?.();

		expect(obsidianNotice).toHaveBeenCalledWith(
			'Sync all is unavailable on mobile.',
		);
	});

	it('reports empty and settings recovery before starting Sync All', async () => {
		const emptyPlugin = fakePlugin(async () => EMPTY);
		await emptyPlugin.onload();
		await syncAllCommand(emptyPlugin).callback?.();
		expect(obsidianNotice).toHaveBeenLastCalledWith(
			'No followed people are available to sync.',
		);

		obsidianNotice.mockClear();
		const recoveryPlugin = fakePlugin(async () => {
			throw new Error('settings unavailable');
		});
		await recoveryPlugin.onload();
		await syncAllCommand(recoveryPlugin).callback?.();
		expect(obsidianNotice).toHaveBeenCalledWith(
			'Sync all is unavailable until settings are ready.',
		);
	});

	it('shares pending protection with Sync One while Sync All is running', async () => {
		const plugin = fakePlugin(async () => FOLLOWED);
		await plugin.onload();
		const application = (
			plugin as unknown as {
				syncAllApplication: { syncAll: () => Promise<SyncAllResult> };
			}
		).syncAllApplication;
		let release!: (result: SyncAllResult) => void;
		const pending = new Promise<SyncAllResult>((resolve) => {
			release = resolve;
		});
		const syncAll = vi
			.spyOn(application, 'syncAll')
			.mockReturnValue(pending);

		await syncAllCommand(plugin).callback?.();
		await syncOneCommand(plugin).callback?.();

		expect(syncAll).toHaveBeenCalledTimes(1);
		expect(modalState.instances).toHaveLength(0);
		expect(obsidianNotice).toHaveBeenCalledWith(
			'A sync is already in progress.',
		);

		release({ kind: 'empty' });
		await pending;
		await Promise.resolve();
	});

	it('does not start a second Sync All while the first is running', async () => {
		const plugin = fakePlugin(async () => FOLLOWED);
		await plugin.onload();
		const application = (
			plugin as unknown as {
				syncAllApplication: { syncAll: () => Promise<SyncAllResult> };
			}
		).syncAllApplication;
		let release!: (result: SyncAllResult) => void;
		const pending = new Promise<SyncAllResult>((resolve) => {
			release = resolve;
		});
		const syncAll = vi
			.spyOn(application, 'syncAll')
			.mockReturnValue(pending);

		await syncAllCommand(plugin).callback?.();
		await syncAllCommand(plugin).callback?.();

		expect(syncAll).toHaveBeenCalledTimes(1);
		expect(obsidianNotice).toHaveBeenCalledWith(
			'A sync is already in progress.',
		);

		release({ kind: 'empty' });
		await pending;
		await Promise.resolve();
	});

	it('does not start Sync All while the Sync One picker is open', async () => {
		const plugin = fakePlugin(async () => FOLLOWED);
		await plugin.onload();
		const application = (
			plugin as unknown as {
				syncAllApplication: { syncAll: () => Promise<SyncAllResult> };
			}
		).syncAllApplication;
		const syncAll = vi.spyOn(application, 'syncAll');

		await syncOneCommand(plugin).callback?.();
		await syncAllCommand(plugin).callback?.();

		expect(modalState.instances).toHaveLength(1);
		expect(syncAll).not.toHaveBeenCalled();
		expect(obsidianNotice).toHaveBeenCalledWith(
			'A sync is already in progress.',
		);
	});

	it('uses singular wording for one unattempted person', async () => {
		const plugin = fakePlugin(async () => FOLLOWED);
		await plugin.onload();
		const application = (
			plugin as unknown as {
				syncAllApplication: { syncAll: () => Promise<SyncAllResult> };
			}
		).syncAllApplication;
		vi.spyOn(application, 'syncAll').mockResolvedValue({
			kind: 'completed',
			outcomes: [{ username: 'octocat', result: { kind: 'updated' } }],
			stop: { kind: 'settings-recovery', unattempted: 1 },
		});

		await syncAllCommand(plugin).callback?.();
		await Promise.resolve();

		expect(obsidianNotice).toHaveBeenCalledWith(
			'Sync all finished: 1 updated, 0 unchanged, 0 skipped, 0 failed. 1 person was not attempted because settings need recovery.',
		);
	});

	it('reports provider stop causes accurately and counts each skipped remainder', async () => {
		const plugin = fakePlugin(async () => FOLLOWED);
		await plugin.onload();
		const application = (
			plugin as unknown as {
				syncAllApplication: { syncAll: () => Promise<SyncAllResult> };
			}
		).syncAllApplication;
		const failedOutcome = [
			{
				username: 'octocat',
				result: { kind: 'failed', reason: 'provider' },
			},
		] as const;
		const cases: ReadonlyArray<readonly [SyncAllResult, string]> = [
			[
				{
					kind: 'completed',
					outcomes: [
						{ username: 'octocat', result: { kind: 'updated' } },
					],
					conditionTrackingFailure: true,
				},
				'Sync all finished: 1 updated, 0 unchanged, 0 skipped, 0 failed. Condition status could not be saved. Settings need recovery.',
			],
			[
				{
					kind: 'completed',
					outcomes: failedOutcome,
					stop: { kind: 'provider-policy', skipped: 1 },
				},
				'Sync all finished: 0 updated, 0 unchanged, 1 skipped, 1 failed. Failures: @octocat (GitHub retrieval failed). 1 remaining person was skipped because a GitHub provider policy is active.',
			],
			[
				{
					kind: 'completed',
					outcomes: failedOutcome,
					stop: { kind: 'provider-policy', skipped: 2 },
				},
				'Sync all finished: 0 updated, 0 unchanged, 2 skipped, 1 failed. Failures: @octocat (GitHub retrieval failed). 2 remaining people were skipped because a GitHub provider policy is active.',
			],
			[
				{
					kind: 'completed',
					outcomes: failedOutcome,
					stop: { kind: 'provider-incompatibility', skipped: 1 },
				},
				'Sync all finished: 0 updated, 0 unchanged, 1 skipped, 1 failed. Failures: @octocat (GitHub retrieval failed). 1 remaining person was skipped because a GitHub provider-wide incompatibility prevents further requests.',
			],
			[
				{
					kind: 'completed',
					outcomes: failedOutcome,
					stop: { kind: 'provider-incompatibility', skipped: 2 },
				},
				'Sync all finished: 0 updated, 0 unchanged, 2 skipped, 1 failed. Failures: @octocat (GitHub retrieval failed). 2 remaining people were skipped because a GitHub provider-wide incompatibility prevents further requests.',
			],
			[
				{
					kind: 'completed',
					outcomes: failedOutcome,
					stop: { kind: 'provider-rate-limit', skipped: 1 },
				},
				'Sync all finished: 0 updated, 0 unchanged, 1 skipped, 1 failed. Failures: @octocat (GitHub retrieval failed). 1 remaining person was skipped because GitHub reported a rate limit.',
			],
			[
				{
					kind: 'completed',
					outcomes: failedOutcome,
					stop: { kind: 'provider-rate-limit', skipped: 2 },
				},
				'Sync all finished: 0 updated, 0 unchanged, 2 skipped, 1 failed. Failures: @octocat (GitHub retrieval failed). 2 remaining people were skipped because GitHub reported a rate limit.',
			],
		];
		const results = cases.map(([result]) => result);
		vi.spyOn(application, 'syncAll').mockImplementation(async () => {
			const result = results.shift();
			if (!result) throw new Error('No Sync All result was prepared');
			return result;
		});

		for (const [, expectedNotice] of cases) {
			await syncAllCommand(plugin).callback?.();
			await Promise.resolve();
			expect(obsidianNotice).toHaveBeenLastCalledWith(expectedNotice);
		}
	});

	it('reports zero unattempted people for terminal stop reasons', async () => {
		const plugin = fakePlugin(async () => FOLLOWED);
		await plugin.onload();
		const application = (
			plugin as unknown as {
				syncAllApplication: { syncAll: () => Promise<SyncAllResult> };
			}
		).syncAllApplication;
		vi.spyOn(application, 'syncAll')
			.mockResolvedValueOnce({
				kind: 'completed',
				outcomes: [
					{
						username: 'octocat',
						result: { kind: 'failed', reason: 'persistence' },
					},
				],
				stop: { kind: 'settings-recovery', unattempted: 0 },
			})
			.mockResolvedValueOnce({
				kind: 'completed',
				outcomes: [
					{
						username: 'octocat',
						result: { kind: 'failed', reason: 'internal' },
					},
				],
				stop: {
					kind: 'run-failure',
					reason: 'internal',
					unattempted: 0,
				},
			});

		await syncAllCommand(plugin).callback?.();
		await Promise.resolve();
		await syncAllCommand(plugin).callback?.();
		await Promise.resolve();

		expect(obsidianNotice).toHaveBeenNthCalledWith(
			1,
			'Sync all finished: 0 updated, 0 unchanged, 0 skipped, 1 failed. Failures: @octocat (sync state could not be saved). 0 people were not attempted because settings need recovery.',
		);
		expect(obsidianNotice).toHaveBeenNthCalledWith(
			2,
			'Sync all finished: 0 updated, 0 unchanged, 0 skipped, 1 failed. Failures: @octocat (unexpected error). 0 people were not attempted because sync stopped: Sync all failed unexpectedly.',
		);
	});

	it('reports one aggregate notice with counts, failed usernames, reasons, and recovery remainder', async () => {
		const plugin = fakePlugin(async () => FOLLOWED);
		await plugin.onload();
		const application = (
			plugin as unknown as {
				syncAllApplication: { syncAll: () => Promise<SyncAllResult> };
			}
		).syncAllApplication;
		vi.spyOn(application, 'syncAll').mockResolvedValue({
			kind: 'completed',
			outcomes: [
				{ username: 'octocat', result: { kind: 'updated' } },
				{
					username: 'badger',
					result: { kind: 'failed', reason: 'provider' },
				},
				{
					username: 'owl',
					result: { kind: 'skipped', reason: 'provider-policy' },
				},
			],
			stop: { kind: 'settings-recovery', unattempted: 2 },
		});

		await syncAllCommand(plugin).callback?.();
		await Promise.resolve();

		expect(obsidianNotice).toHaveBeenCalledTimes(1);
		expect(obsidianNotice).toHaveBeenCalledWith(
			'Sync all finished: 1 updated, 0 unchanged, 1 skipped, 1 failed. Failures: @badger (GitHub retrieval failed). 2 people were not attempted because settings need recovery.',
		);
	});
});
