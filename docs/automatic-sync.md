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
  ready and the Obsidian document is visible. Hiding the window pauses it;
  showing it starts a fresh interval. Choices are 30 minutes, 1 hour, 2 hours,
  or 4 hours. The interval is one hour when enabled for the first time.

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

At readiness, evaluate Sync on startup once. If enabled, start one automatic
Sync All even when no person is followed. An empty Sync All records an `empty`
latest status without a notice. The startup opportunity is consumed whether
the run is empty, skipped, or fails; adding a person later does not create a
startup run. It is not retried during the same plugin lifecycle. Enabling the
option after readiness does not create a delayed startup run. A new plugin
load creates a new lifecycle and a new startup opportunity.

When periodic sync is enabled, its first run is due one full selected interval
after the setting becomes active. A successful settings save that changes the
interval resets the due time to one full new interval after the save. Disabling
periodic sync cancels its timer but preserves the selected interval. Re-enabling
it starts a fresh full interval using that selection.
Changing the startup option does not reset the periodic timer, and changing
periodic sync does not create another startup run. Followed-person, activity
selection, and provider-policy edits do not reset the timer; a later run uses
the current saved values. At execution time, reread the authoritative followed
people and activity selection.

Pause the periodic timer when the Obsidian document becomes hidden. When it
becomes visible again, start one full selected interval. This uses document
visibility as the pause signal; it does not claim a separate operating-system
suspend event.

While settings are in recovery, periodic work is not ready and no timer time
accumulates. After recovery succeeds and the saved enabled setting becomes
ready, start a fresh full selected interval; do not run immediately to catch
up for time spent in recovery.

The 30-minute minimum and one-hour default are cadence choices, not a quota
safety guarantee. One person can require up to three Events page requests per
Sync All, plus conditional Pull Request detail requests when supported events
omit a required title; an eligible transient failure can add one retry for the
logical Events operation. Requests remain sequential. For `N` followed people,
the Events-page baseline is therefore up to `3 × N` requests per automatic
run, before conditional detail requests and retries. For example, ten people
can require up to 30 Events page requests on a 30-minute cadence, or 30 per
hour at the one-hour default, before that additional work. Startup and manual
Sync One or Sync All add requests independently. Unauthenticated GitHub quota
is shared by the originating IP and other clients, so neither interval
guarantees avoiding a rate limit. Users following many people or sharing a
busy IP may need a longer interval; provider polling and rate-limit boundaries
still take precedence, and skipped ticks do not retry early.

After an ordinary periodic success or failure, keep the interval cadence from
the time it became active; do not schedule a retry from the result. A manual
Sync One or Sync All does not reset the due time. If a due callback is processed
while another operation owns the mutation boundary, record the busy result,
do not queue a sync, and start one full interval after the shared guard becomes
idle. If a sync lasts across a due callback, apply this busy rule.

Measure interval passage with a monotonic clock. Persisted status timestamps
use the canonical UTC millisecond representation from `settings.md`; wall-clock
changes do not shorten or extend the active interval. If the monotonic clock
pauses during operating-system sleep, continue the remaining interval after
wake. If monotonic time advances past a due time while the window stays visible,
run one due periodic trigger after wake, discard elapsed periods, then wait one
full interval before the next trigger. This also prevents a delayed callback
near the next cadence boundary from causing two runs close together. Never
replay a backlog or create a burst. Clock changes affect displayed timestamps
only.

Unload or loss of readiness stops future timer callbacks and prevents new
provider requests. Check the lifecycle token before every request and retry,
before starting note mutation after preflight, and before starting another
person. A provider request already in flight cannot be assumed cancellable;
when it returns, do not start another page, detail request, or retry after
readiness is lost. Preserve any returned provider-policy observation through
the existing guarded settings path when settings are still ready.

Note processing and settings persistence are asynchronous. If unload begins
between note preflight and `Vault.process()`, do not start the mutation or
advance successful state. If no `Vault.process()` stage is needed and unload
begins before successful-state persistence starts, do not start a no-op
successful-state save. Once `Vault.process()` has started, await its result;
if processing succeeds, attempt the paired sync-state save through the
existing mutation boundary even when the note content is unchanged. If that
save fails or settings are no longer ready, keep any note change and rely on
the existing canonical reconciliation recovery contract; do not claim
successful state advancement. If unload begins after that settings save starts,
await its result as part of the in-flight person stage. At every await
boundary, recheck lifecycle readiness before any new provider request or next
person. Disabling an option prevents later triggers; it does not cancel or
roll back a stage that already began.

The mutation and lifecycle coordination boundary must outlive a plugin
instance within the same Obsidian host. A reload creates a new plugin instance,
but it must join the same host-lifetime serialized operation tail rather than
creating a second independent guard. The new instance does not finish settings
loading, become ready, register automatic triggers, or permit sync commands
until the prior instance's already-started request and commit stage has
settled. The previous instance invalidates its lifecycle token on unload and
does not start another request, retry, person, or note stage after that point.
If `Vault.process()` has already started, await it and its paired successful-
state save even when the note result is unchanged; a no-op note result does not
make the already-started sync-state commit optional. Do not start a successful-
state save for a person stage that had not reached `Vault.process()` before
unload.
Any settings save already started also settles before the next instance can
load settings.

If an in-flight provider request returns after unload, do not start note work
or successful-state advancement. Preserve a returned global rate-limit
observation and per-person polling observation by merging only their validated,
monotonic boundaries into the latest settings under the host-lifetime mutation
boundary. Do not advance successful timestamps or deduplication state, and do
not write the old lifecycle's latest automatic status from that late response.
The next instance loads settings only after these policy merges and any started
commit have settled, so it observes the newest state. Because an in-flight
provider request cannot be assumed cancellable, readiness may remain blocked
until that request settles; no new lifecycle may bypass the barrier. This
coordination is limited to instances in the same Obsidian host; it does not
provide independent-host locking.

Before attempting to persist a late provider-policy observation, retain it in
one bounded host-lifetime pending-policy slot. The shared mutation tail
serializes provider operations, so this slot contains the monotonic maximum
global rate-limit boundary and, when present, the current person's polling
boundary and account ID. If persistence fails, keep the observation in this
slot after the old settings authority enters recovery; unloading that instance
must not clear it. A new instance may validate the last saved settings, but it
must merge the pending observation into that candidate and persist it before
publishing operational readiness or allowing a provider request. If that
reconciliation write fails, remain fail-closed and retain the observation for
the next recovery attempt. Clear each pending boundary only after a successful
save contains an equal or later boundary, or after that boundary has expired.
An unpersisted global boundary blocks all provider requests until then; an
unpersisted per-person polling boundary blocks requests for that person. Other
non-provider settings remain separate from this provider gate.

## Trigger coordination

The scheduler is one trigger coordinator over the existing Sync All use case.
It must not add another GitHub retrieval, note-writing, reconciliation, or
state-persistence path. Startup and periodic triggers use the same application
mutation boundary as manual sync and settings saves.

Assign every startup or periodic trigger a monotonically increasing sequence
within the plugin lifecycle, seeded from the persisted latest-status sequence
or zero when no status exists. An automatic trigger that arrives while any sync
or serialized settings mutation owns the boundary is skipped. It is never
queued, replayed, or used to cancel the active operation. A manual command
during an active sync keeps its existing busy response. A trigger with no
followed people is an empty skip. Empty and busy skips update the latest
automatic result with zero person counts, but they do not display a notice.

A busy trigger cannot write settings while another operation owns the shared
mutation boundary. It updates the in-memory settings view immediately and
replaces a single bounded pending busy-status record; it does not queue a sync.
After the current owner releases the boundary, persist only the newest pending
busy status through that same boundary. The status-only write rereads and
validates current settings before saving. Persisted status carries the trigger
sequence; a run result or pending busy status with an older sequence cannot
replace a newer persisted result. If a later trigger supersedes a pending busy
status before its write, discard the stale pending status. On unload or
settings recovery, do not bypass the guard or write invalid settings; the
in-memory status lasts only for the current ready lifecycle and persisted
status remains the last safely saved result.

Trigger sequence orders only `lastAutomaticSync`; it does not order or discard
condition evidence and does not suppress an otherwise eligible notice. When an
automatic run completes, apply its resolution and new-condition evidence to
`reportedUnresolvedConditions` even if a later trigger sequence has already
been observed. Under the mutation boundary,
reread and validate current settings. If this run is still the newest trigger,
save its status with the updated suppression set. If a newer trigger exists,
leave `lastAutomaticSync` unchanged and save only the updated suppression set.
The pending busy-status write then saves its newer status while preserving that
set. A superseded run may not overwrite the newer status, but it must not lose
the warning or recovery evidence it produced.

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
`empty` before a person was selected. Map every `SyncAllResult` variant:

- `empty` becomes `empty`, with zero outcome counts and no stop.
- Top-level `failed` becomes `failed`, with zero outcome counts and a
  `run-failure` stop containing its reason. This variant contains no selected
  person count, so omit `unattemptedCount`; do not guess how many people were
  configured or selected.
- `completed` counts every person outcome. Copy any stop kind and its details.
  `skippedCount` includes skipped outcomes plus people skipped after a
  provider-wide stop. Record exact `unattemptedCount` for a settings-recovery
  or run-failure stop, including zero when the stop occurs after the last
  person. A provider stop records how many remaining people it skipped, which
  may be zero when provider evidence is observed on the final person. Record
  `nextPermittedAt` only when validated provider state exposes a known
  boundary; otherwise omit it. Preserve provider-wide evidence from each
  attempted person even if the returned `SyncAllResult` has no aggregate stop;
  the automatic status still records the matching provider stop and condition.

Choose the run-level result in this order:

1. A lock conflict is `busy`; an empty followed-person list is `empty`.
2. If at least one person is `updated` or `unchanged` and there is an attempted
   person failure, settings-recovery stop, or run-failure stop, the result is
   `partial`. A run-failure stop remains a failure even when its
   `unattemptedCount` is zero.
3. Otherwise, any attempted person failure or a settings-recovery/run-failure
   stop is `failed`.
4. Otherwise, any `updated` outcome makes the result `updated`.
5. Otherwise, any `unchanged` outcome makes the result `unchanged`.
6. If no person succeeded or failed and provider policy prevented all requests,
   the result is `skipped`.

This precedence makes the classes exclusive. For example, if one person
updates and a later person's settings save fails, report `partial`, preserve
the failed outcome and settings-recovery stop, and record the remaining people
as unattempted. If the final person succeeds but the subsequent settings read
fails, report `partial` and preserve a run-failure stop with zero unattempted
people. If no person succeeded before either stop, report `failed`. Preserve
the exact `SyncAllStop.kind` and failure reason so provider stops, settings
recovery, and internal/configuration failures remain distinguishable.

Validate cross-field consistency before persistence. All outcome counts are
non-negative safe integers. For a `completed` result, their sum plus
`unattemptedCount` equals the number of selected people represented by the
result; `unattemptedCount` is required and is zero without a stop. For a
provider stop, `stop.skippedCount` is non-negative and is included in
`skippedCount`; it cannot include a failure reason or unattempted people. For
a settings-recovery stop, `unattemptedCount` equals the stop's exact
unattempted count and there is no failure reason. For a run-failure stop, the
reason is required and the exact unattempted count is required for a completed
result, including zero. A top-level `failed` result has no outcome counts and
omits the unknown unattempted count. `empty` has only zero counts and no stop.
Reject inconsistent status data instead of repairing or inferring fields.
`conditions` records `person-failure` for person-scoped failures, not for a
provider-wide rate-limit or incompatibility that is represented by its own
condition. `provider-rate-limit` and `provider-incompatibility` stop kinds
require their matching condition. A newly observed future global rate-limit
boundary requires `provider-rate-limit` whether or not a stop is present.

A run-level automatic result is:

| Run result  | Meaning                                                                                                                        | Latest status                                                        |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| `updated`   | At least one person updated; no person failed.                                                                                 | Record updated and other completed/skipped counts.                   |
| `partial`   | At least one person is `updated` or `unchanged` and a person or run-level failure occurred, even with zero unattempted people. | Record counts, stop details, and actionable condition categories.    |
| `unchanged` | At least one person completed, no note changed, and none failed.                                                               | Record unchanged and skipped counts.                                 |
| `failed`    | No person succeeded before an attempted failure or settings-recovery/run-failure stop.                                         | Record counts, stop details, and actionable condition categories.    |
| `skipped`   | No person succeeded or failed because provider policy prevented all requests.                                                  | Record counts, stop details, and next permitted time when available. |
| `busy`      | Another sync or settings mutation owned the boundary.                                                                          | Record that the trigger was skipped as busy.                         |
| `empty`     | No followed people were configured.                                                                                            | Record that there was nobody to sync.                                |

The latest automatic status is one bounded record, not a history. It includes
the last observed trigger time, trigger (`startup` or `periodic`), run
result, aggregate counts, stop details, and stable actionable condition
categories when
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

| Preference                        | Notify when                                                                                                                |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `disabled`                        | Never.                                                                                                                     |
| `failures-and-warnings` (default) | An attempted person fails, or provider evidence establishes rate limiting, provider incompatibility, or settings recovery. |
| `updates-and-warnings`            | The previous cases, or at least one person is `updated`.                                                                   |
| `all-results`                     | Any non-empty run with a person result, including a run with only unchanged results.                                       |

There is at most one aggregate notice per automatic run. It reports aggregate
counts and a short actionable category, not raw provider payloads. Empty,
busy, ordinary per-person polling, and global policy-only skips produce no
notice under any preference, including `all-results`; a policy-only skip
means no new provider or settings condition was discovered during that run.
Provider evidence is actionable even when `SyncAllResult.stop` is absent. A
recognized rate-limit response is actionable. A successful response that
exhausts quota and establishes a new future global boundary is also actionable
because subsequent requests are blocked. A provider-wide incompatibility is
actionable even when it occurs on the last followed person and skips nobody. A
settings recovery stop is also actionable.

Evaluate suppression from the condition categories reported at the start of a
run and the evidence produced by that run. A category absent from
`reportedUnresolvedConditions` is new. Include only new actionable categories
and result classes allowed by the preference in the one aggregate notice.
Add the categories included in a shown notice to the reported set. Apply
resolution evidence even when the preference suppresses the notice or a later
trigger supersedes this run's latest-status record. Persist this suppression
update under the mutation boundary as described above. A condition already in
the reported set does not become reportable again until resolved.
Claim new categories under the mutation boundary before returning the notice
handoff; release claims when the notice is not shown.

| Condition                  | Evidence that resolves it                                                                                                                                                                  | What does not resolve it                                                                                                              |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `person-failure`           | A later manual or automatic Sync All completes for all currently followed people with no person failures.                                                                                  | A successful Sync One or a partial Sync All.                                                                                          |
| `provider-rate-limit`      | After the saved boundary has passed, a later attempted provider request completes without a rate-limit response and without establishing or extending a future global rate-limit boundary. | A timer tick or run skipped by the active boundary, or a successful response that exhausts quota and records another future boundary. |
| `provider-incompatibility` | A later attempted provider run completes without the incompatibility.                                                                                                                      | A run skipped before any provider request.                                                                                            |
| `settings-recovery`        | Settings validate and persist successfully, returning the application to ready state.                                                                                                      | A run or trigger that cannot safely read or save settings.                                                                            |

Derive provider conditions from the attempted provider outcome and its
validated policy observation, not only from the aggregate stop. A successful
final Events page with a newly recorded future `rateLimitNotBefore` sets
`provider-rate-limit` even if every followed person completed and no stop was
returned. Preserve a provider-rate-limit or provider-incompatibility stop when
the final person supplies that evidence, with `stop.skippedCount` equal to
zero. A prior rate-limit boundary that has expired is not itself recovery
evidence; the later attempted response must leave no recognized rate-limit
failure and must not record a new or later future boundary.

For example, if a run finds new activity while `person-failure` is already
reported, the default preference does not notify again for that failure;
`updates-and-warnings` and `all-results` may send one update notice that omits
the repeated failure warning. If a run finds one repeated warning and one new
warning, send one notice for the new warning only. A successful manual Sync One
for person B cannot clear the aggregate `person-failure` condition while
another followed person may still be failing. A policy-only skip is not
recovery evidence and produces no notice by itself.

Persist only the four category bits; never persist notice text. If the chosen
preference produces no notice, keep existing unresolved reported categories
until the resolution rules above are met.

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
		triggerSequence: number;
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
		unattemptedCount?: number;
		stop?: {
			kind:
				| 'provider-policy'
				| 'provider-rate-limit'
				| 'provider-incompatibility'
				| 'settings-recovery'
				| 'run-failure';
			reason?:
				| 'unsupported-platform'
				| 'settings-not-ready'
				| 'configuration'
				| 'internal';
			skippedCount?: number;
			unattemptedCount?: number;
			nextPermittedAt?: string;
		};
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
`reportedUnresolvedConditions` is empty. Counts and trigger sequences are
non-negative safe integers, timestamps use the canonical UTC millisecond form, and condition arrays are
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

The mutation boundary is process-local and shared across this plugin's
unload/reload lifecycle within one Obsidian host. It serializes operations from
the old and new plugin instances in that host. It does not coordinate separate
Obsidian hosts or devices sharing a vault; DevRadar does not promise
cross-host or cross-device synchronization safety.

The downstream implementation must use fake monotonic clocks and timers for
deterministic coverage of first-run timing, interval changes, sleep/resume,
long runs, clock changes, missed ticks, unload, disable, and settings
recovery. Add a deterministic reload regression that returns a late provider
boundary after unload, fails its persistence, reloads from the prior saved
settings, and proves the provider gate remains closed until reconciliation
succeeds or the pending boundary expires. Sanitized provider fixtures must
cover per-person polling, global rate limits, partial failures, empty/busy
skips, and aggregate notice choices.
Settings tests must cover strict V4 validation, V1/V2/V3 lossless migration,
migration-write failure, bounded suppression state, and latest-status
semantics. A Desktop smoke must verify readiness, Notice behavior, and the
settings status display. Tests must not make live GitHub requests.

## Downstream dependency

This specification authorizes no runtime behavior. Dependent implementation
issues may begin only after this contract is reviewed and merged. Any product
choice that maintainers do not approve must be resolved before its dependent
runtime behavior is implemented.
