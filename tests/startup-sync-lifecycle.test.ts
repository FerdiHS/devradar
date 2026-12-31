import { describe, expect, it, vi } from 'vitest';
import { StartupSyncLifecycle } from '../src/application/startup-sync-lifecycle';

function makeLifecycle(enabled = true) {
	const trigger = vi.fn(async () => undefined);
	const isCurrent = vi.fn(() => true);
	const isReady = vi.fn(() => true);
	const lifecycle = new StartupSyncLifecycle(
		{ isCurrent, isReady, trigger },
		enabled,
	);
	return { lifecycle, trigger, isCurrent };
}

describe('startup sync lifecycle', () => {
	it('triggers at most once when workspace readiness fires more than once', () => {
		const { lifecycle, trigger } = makeLifecycle();

		lifecycle.onWorkspaceReady();
		lifecycle.onWorkspaceReady();

		expect(trigger).toHaveBeenCalledTimes(1);
	});

	it('consumes a disabled startup opportunity without a delayed run', () => {
		const { lifecycle, trigger } = makeLifecycle(false);

		lifecycle.onWorkspaceReady();
		lifecycle.setEnabled(true);
		lifecycle.onWorkspaceReady();

		expect(trigger).not.toHaveBeenCalled();
	});

	it('honors a disable before readiness and a later re-enable before readiness', () => {
		const { lifecycle, trigger } = makeLifecycle();

		lifecycle.setEnabled(false);
		lifecycle.setEnabled(true);
		lifecycle.onWorkspaceReady();

		expect(trigger).toHaveBeenCalledTimes(1);
	});

	it('does not trigger after unload invalidates the pending callback', () => {
		const { lifecycle, trigger } = makeLifecycle();

		lifecycle.invalidate();
		lifecycle.onWorkspaceReady();

		expect(trigger).not.toHaveBeenCalled();
	});

	it('consumes the startup opportunity if the plugin lifecycle is stale', () => {
		const { lifecycle, trigger, isCurrent } = makeLifecycle();
		isCurrent.mockReturnValue(false);

		lifecycle.onWorkspaceReady();
		isCurrent.mockReturnValue(true);
		lifecycle.onWorkspaceReady();

		expect(trigger).not.toHaveBeenCalled();
	});

	it('does not retry a rejected startup trigger in the same lifecycle', async () => {
		const trigger = vi.fn(async () => {
			throw new Error('startup failed');
		});
		const lifecycle = new StartupSyncLifecycle(
			{ isCurrent: () => true, isReady: () => true, trigger },
			true,
		);

		lifecycle.onWorkspaceReady();
		await Promise.resolve();
		lifecycle.onWorkspaceReady();

		expect(trigger).toHaveBeenCalledTimes(1);
	});
});
