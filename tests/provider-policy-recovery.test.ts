import { describe, expect, it, vi } from 'vitest';
import { createApplicationMutationGuard } from '../src/application/mutation-guard';
import { ProviderPolicyRecoveryApplication } from '../src/application/provider-policy-recovery';
import {
	createEmptySettingsV4,
	type DevRadarSettingsV4,
} from '../src/domain/settings';

describe('ProviderPolicyRecoveryApplication', () => {
	it('persists merged policy and clears it only after a successful save', async () => {
		const settings = createEmptySettingsV4();
		const merged: DevRadarSettingsV4 = {
			...settings,
			githubRequestPolicy: {
				rateLimitNotBefore: '2026-12-29T06:30:00.000Z',
			},
		};
		const clearPersisted = vi.fn();
		const saveCandidateWithinMutation = vi.fn(async () => ({
			kind: 'saved' as const,
			settings: merged,
		}));
		const application = new ProviderPolicyRecoveryApplication(
			{
				getSettingsState: () => ({ kind: 'ready', settings }),
				applyResolvedConditionsWithinMutation: vi.fn(),
				saveCandidateWithinMutation,
			},
			createApplicationMutationGuard(),
			{
				mergeInto: () => merged,
				clearPersisted,
			},
		);

		await application.reconcile();

		expect(saveCandidateWithinMutation).toHaveBeenCalledWith(merged);
		expect(clearPersisted).toHaveBeenCalledWith(merged);
	});

	it('retains pending policy when persistence fails', async () => {
		const settings = createEmptySettingsV4();
		const merged: DevRadarSettingsV4 = {
			...settings,
			githubRequestPolicy: {
				rateLimitNotBefore: '2026-12-29T06:30:00.000Z',
			},
		};
		const clearPersisted = vi.fn();
		const application = new ProviderPolicyRecoveryApplication(
			{
				getSettingsState: () => ({ kind: 'ready', settings }),
				applyResolvedConditionsWithinMutation: vi.fn(),
				saveCandidateWithinMutation: vi.fn(async () => ({
					kind: 'write-failure' as const,
				})),
			},
			createApplicationMutationGuard(),
			{
				mergeInto: () => merged,
				clearPersisted,
			},
		);

		await application.reconcile();

		expect(clearPersisted).not.toHaveBeenCalled();
	});

	it('clears settings recovery when pending policy adds no new boundary', async () => {
		const settings = createEmptySettingsV4();
		const clearPersisted = vi.fn();
		const applyResolvedConditionsWithinMutation = vi.fn();
		const application = new ProviderPolicyRecoveryApplication(
			{
				getSettingsState: () => ({ kind: 'ready', settings }),
				applyResolvedConditionsWithinMutation,
				saveCandidateWithinMutation: vi.fn(),
			},
			createApplicationMutationGuard(),
			{
				mergeInto: () => undefined,
				clearPersisted,
			},
		);

		await application.reconcile();

		expect(clearPersisted).toHaveBeenCalledWith(settings);
		expect(applyResolvedConditionsWithinMutation).toHaveBeenCalledWith([
			'settings-recovery',
		]);
	});
});
