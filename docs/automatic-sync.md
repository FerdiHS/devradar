# Automated synchronization specification

This document defines the v0.5.0 contract for opt-in startup and periodic
synchronization. It supplements the [product direction](product-direction.md),
[architecture](architecture.md), [settings](settings.md),
[synchronization](sync.md), and [GitHub retrieval](github.md) contracts. It
does not implement a scheduler or change manual Sync One and Sync All.

## Scope and product boundary

Automated synchronization has two independent Desktop-only options:

- **Sync on startup** runs Sync All at most once after the plugin becomes ready
  during each plugin lifecycle.
- **Periodic Sync All** runs at one selected interval while the plugin remains
  ready. Choices are 30 minutes, 1 hour, 2 hours, or 4 hours. The interval is
  one hour when enabled for the first time.

Both options are disabled for new and migrated settings. They use the current
followed people, tracking starts, note paths, and global activity-family
selection. They add no per-person schedule or alternate configuration source.
Manual Sync One and Sync All stay available and retain their existing feedback.

Automation runs only in Obsidian Desktop. On Mobile, lifecycle registration,
settings persistence, provider requests, and note work remain fail-closed for
these options. This milestone does not claim Mobile automation support and
does not change the broader Mobile compatibility goal.

Automation does not provide real-time or external background execution,
authentication, private data, repository or organization tracking, more
activity families, cross-device locking, telemetry, operating-system push
notifications, a persistent notification inbox, or additional clients.

## Readiness and lifecycle

Settings are ready only after strict validation or a successful lossless
migration has completed and persisted. Settings recovery, a future schema, or a
migration-write failure means the plugin is not ready for automatic triggers.
Desktop capability checks must also pass before either trigger can start.

At readiness, evaluate Sync on startup once. If enabled and at least one person
is followed, start one automatic Sync All. The startup opportunity is consumed
even if the run is skipped or fails, or if no person is followed; adding a
person later does not create a startup run. It is not retried during the same
plugin lifecycle. Enabling the option after readiness does not create a
delayed startup run. A new plugin load creates a new lifecycle and a new
startup opportunity.

When periodic sync is enabled, its first run is due one full selected interval
after the setting becomes active. A successful settings save that changes the
interval resets the due time to one full new interval after the save. Disabling
periodic sync cancels its timer but preserves the selected interval. Re-enabling
it starts a fresh full interval using that selection.
Changing the startup option does not reset the periodic timer, and changing
periodic sync does not create another startup run. Followed-person, activity
selection, and provider-policy edits do not reset the timer; a later run uses
the current saved values.

After an ordinary periodic success or failure, keep the interval cadence from
the time it became active; do not schedule a retry from the result. A manual
Sync One or Sync All does not reset the due time. If a periodic tick occurs
while another operation owns the mutation boundary, skip that tick. If a sync
lasts across a due tick, discard that elapsed tick and schedule the next full
interval from when the application is ready again.

Measure interval passage with a monotonic clock. Persisted status timestamps
use the canonical UTC millisecond representation from `settings.md`; wall-clock
changes do not shorten or extend the active interval. On suspend/resume or a
long-running sync, discard any elapsed timer backlog and schedule the next
period from the time the plugin is ready to schedule again. Do not run a burst
of missed ticks or immediately catch up one missed run. Clock changes affect
displayed timestamps only.

Unload or loss of readiness stops future timer callbacks and prevents new
provider requests. If a provider request is already in flight, let that
request return, then check lifecycle readiness before requesting another page
or detail, mutating a note, or starting another person. If readiness was lost,
fail the current person without note mutation or successful-state advancement.
If a synchronous note/state commit stage already began while ready, let that
stage finish through the existing application mutation boundary. Disabling an
option prevents later triggers; it does not roll back a completed person or
interrupt a note/state stage.

## Trigger coordination

The scheduler is one trigger coordinator over the existing Sync All use case.
It must not add another GitHub retrieval, note-writing, reconciliation, or
state-persistence path. Startup and periodic triggers use the same application
mutation boundary as manual sync and settings saves.

An automatic trigger that arrives while any sync or serialized settings
mutation owns the boundary is skipped. It is never queued, replayed, or used to
cancel the active operation. A manual command during an active sync keeps its
existing busy response. A trigger with no followed people is an empty skip.
Empty and busy skips update the latest automatic result with zero person
counts, but they do not display a notice.

A run acquires current settings only through the established boundary and
honors all existing per-person `pollNotBefore`, global rate-limit, retry,
provider-incompatibility, and settings-recovery rules. A scheduler wakeup is
not permission to retry a provider request early, to add a retry, or to
override a provider policy. Provider-policy skips remain skips, not failed
retrievals. Sync All remains sequential and preserves completed people when a
later person fails.

Disabling or changing settings is serialized through the same mutation
boundary. The setting change becomes effective after its save succeeds. If a
run already owns the boundary, the settings mutation waits; the run may finish
its current safe stage using its validated snapshot, then the new setting
applies. If settings enter recovery before a later person begins, stop before
that person and report it as unattempted. If lifecycle readiness is lost
during retrieval, do not begin another provider request for that person.

## Automatic result and status

Use the existing Sync All person outcomes: `updated`, `unchanged`, `failed`,
and `skipped`. The coordinator also records whether a trigger was `busy` or
`empty` before a person was selected. A run-level automatic result is:

| Run result  | Meaning                                                                                                | Latest status                                                      |
| ----------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `updated`   | At least one person updated; no person failed.                                                         | Record updated and other completed/skipped counts.                 |
| `partial`   | At least one person updated or unchanged and another person failed.                                    | Record counts and the actionable failure category.                 |
| `unchanged` | At least one person completed, no note changed, and none failed.                                       | Record unchanged and skipped counts.                               |
| `failed`    | No person completed and at least one attempted person failed, or the run stopped in settings recovery. | Record failure category and any completed counts.                  |
| `skipped`   | No person request started because an existing provider policy prevented it.                            | Record the policy category and next permitted time when available. |
| `busy`      | Another sync or settings mutation owned the boundary.                                                  | Record that the trigger was skipped as busy.                       |
| `empty`     | No followed people were configured.                                                                    | Record that there was nobody to sync.                              |

The latest automatic status is one bounded record, not a history. It includes
the last observed trigger time, trigger (`startup` or `periodic`), run
result, aggregate counts, and a stable actionable condition category when
present. Empty, busy, and policy skips replace it without generating a notice.
Manual runs do not replace it. Show it in DevRadar settings even when automatic
notices are disabled.

Persist automatic settings and status as part of schema V4. Keep the latest
status optional. Store notification-suppression state as a bounded set of at
most four condition categories: person failure, provider rate limit, provider
incompatibility, and settings recovery. Do not persist per-event logs, full
error text, or an unbounded list of people or notices.

## Notice preference and suppression

Automatic notices use native in-app Obsidian `Notice`. The preference is
independent from manual feedback and has four values:

| Preference                        | Notify when                                                                                                    |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `disabled`                        | Never.                                                                                                         |
| `failures-and-warnings` (default) | An attempted person fails, or the run encounters a rate limit, provider incompatibility, or settings recovery. |
| `updates-and-warnings`            | The previous cases, or at least one person is `updated`.                                                       |
| `all-results`                     | Any non-empty run with a person result, including a run with only unchanged results.                           |

There is at most one aggregate notice per automatic run. It reports aggregate
counts and a short actionable category, not raw provider payloads. Empty,
busy, ordinary per-person polling, and global policy-only skips produce no
notice under any preference, including `all-results`; a policy-only skip
means no new provider or settings condition was discovered during that run.
An attempted run that encounters a rate limit or provider incompatibility is
actionable and may be reported under the warning preferences. A settings
recovery stop is also actionable.

For every enabled preference, suppress a notice when it would repeat an
actionable condition category that is already unresolved. `all-results` still
reports other completed results from that run in its single aggregate notice.
A category becomes resolved when a later attempted automatic or manual run
completes with no condition in that category. A settings recovery category resolves only
after settings validate and persist successfully. A provider rate-limit
category resolves after a later attempted run passes the known rate-limit
boundary. A person-failure category resolves after a later run has no person
failure. A provider-incompatibility category resolves after a later provider
run completes without that incompatibility. Persist only the four category
bits; never persist notice text.

Changing the notice preference clears suppression bits so the new preference
can take effect on the next run. A disabled preference still updates status
and resolution bits, but never displays a notice. Manual feedback is unchanged
by this preference.

## Settings schema and migration

Schema V4 adds strict automatic-sync settings and bounded status to the
existing plugin-owned settings record. Its automatic settings are:

```ts
type AutomaticSyncSettingsV1 = {
	syncOnStartup: boolean;
	periodicSyncEnabled: boolean;
	periodicSyncIntervalMinutes: 30 | 60 | 120 | 240;
	noticePreference:
		| 'disabled'
		| 'failures-and-warnings'
		| 'updates-and-warnings'
		| 'all-results';
	lastAutomaticSync?: {
		observedAt: string;
		trigger: 'startup' | 'periodic';
		result:
			| 'updated'
			| 'partial'
			| 'unchanged'
			| 'failed'
			| 'skipped'
			| 'busy'
			| 'empty';
		updatedCount: number;
		unchangedCount: number;
		failedCount: number;
		skippedCount: number;
		conditions: Array<
			| 'person-failure'
			| 'provider-rate-limit'
			| 'provider-incompatibility'
			| 'settings-recovery'
		>;
	};
	reportedUnresolvedConditions: Array<
		| 'person-failure'
		| 'provider-rate-limit'
		| 'provider-incompatibility'
		| 'settings-recovery'
	>;
};
```

`periodicSyncEnabled` defaults to `false` and the initial interval defaults to
`60`. Disabling preserves the selected interval. `syncOnStartup` defaults to
`false`, `noticePreference` defaults to
`failures-and-warnings`, `lastAutomaticSync` is absent, and
`reportedUnresolvedConditions` is empty. Counts are non-negative safe integers,
timestamps use the canonical UTC millisecond form, and condition arrays are
unique and limited to the four listed values. When settings are in recovery,
the status cannot be written safely; the settings recovery UI remains the
current source of that error, and the persisted last automatic result remains
the last successfully saved status.

Migrate valid V1, V2, and V3 data losslessly to V4. V1 and V2 migrations retain
their existing activity-family migration behavior; all versions receive the
disabled automation defaults above. Persist migration before settings become
ready. A failed write or malformed/future schema remains in recovery and
blocks startup and periodic work. Every write remains validated and serialized
through the shared application mutation boundary. Plugin SemVer does not
determine settings schema version.

## Platform, locking, and implementation tests

The scheduler and automatic status UI run only when the Desktop capability
gate succeeds. Mobile must fail closed before settings persistence, GitHub
requests, or note work for automatic triggers. Do not change `isDesktopOnly`
or claim Mobile runtime support as part of this milestone.

The existing mutation boundary is process-local. It prevents overlap inside
one plugin instance only. Two Obsidian windows or devices sharing a vault can
still run independently; DevRadar does not promise shared-vault locking or
cross-device synchronization safety.

The downstream implementation must use fake monotonic clocks and timers for
deterministic coverage of first-run timing, interval changes, sleep/resume,
long runs, clock changes, missed ticks, unload, disable, and settings
recovery. Sanitized provider fixtures must cover per-person polling, global
rate limits, partial failures, empty/busy skips, and aggregate notice choices.
Settings tests must cover strict V4 validation, V1/V2/V3 lossless migration,
migration-write failure, bounded suppression state, and latest-status
semantics. A Desktop smoke must verify readiness, Notice behavior, and the
settings status display. Tests must not make live GitHub requests.

## Downstream dependency

This specification authorizes no runtime behavior. Dependent implementation
issues may begin only after this contract is reviewed and merged. Any product
choice that maintainers do not approve must be resolved before its dependent
runtime behavior is implemented.
