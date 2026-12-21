# v0.4.0 local release validation

This record covers the local v0.4.0 implementation candidate for GitHub Issues
[#144](https://github.com/FerdiHS/devradar/issues/144) and
[#145](https://github.com/FerdiHS/devradar/issues/145). It records validation
evidence before publication; it does not declare v0.4.0 published.

## Status and limits

- The Release Please PR [#147](https://github.com/FerdiHS/devradar/pull/147)
  is open and unmerged as of 2026-10-08 (Asia/Singapore).
- GitHub Issue [#138](https://github.com/FerdiHS/devradar/issues/138) remains a
  separate release workflow prerequisite.
- Automated checks use sanitized deterministic fixtures and make no live
  GitHub requests.
- The Desktop smoke below covers only its recorded Obsidian Desktop build and
  exercised paths. It does not establish Mobile runtime support.
- GitHub Events history is recent, limited, delayed, and non-exhaustive. A
  smoke result does not establish complete or real-time activity collection.
- Release metadata and the compatibility floor are unchanged by this branch.

## Acceptance evidence

| #144 criterion and scenario                                                                                                                                                                                        | Fixture and composition evidence                                                                                                                                                                                                                                                                  | Result                                                                                                                                                                  | Evidence limit                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| V1 migration preserves followed-person and provider state and adds the canonical default family selection. V2 preserves that state and its prior family selection. Reviews and Comments remain off until selected. | `tests/settings.test.ts`: “migrates V1 losslessly and adds the canonical default selection”; “migrates V2 follow and provider state to V3 with its selected families”. `tests/sync-one.test.ts`: “keeps reviews and all comment kinds disabled until their families are enabled”.                 | Automated tests: PASS. Desktop: PASS for one seeded V2 profile; it migrated to V3 with its selection preserved and Reviews/Comments off.                                | Desktop evidence covers one representative V2 settings record.                                             |
| Follow, sync, edit tracking start, change note destination, sync again, unfollow, then re-follow while preserving notes and user content.                                                                          | `tests/main.test.ts`: “composes management and selected activity families across Sync One and Sync All”. Related focused lifecycle coverage: `tests/follow-management.test.ts` and `tests/follow.test.ts`.                                                                                        | Automated tests: PASS. Desktop: PASS for follow, saved tracking-start and destination edits, post-change Sync One/Sync All, unfollow, re-follow, and note preservation. | The live profile returned no activity, so rendered activity and desktop deduplication were not observable. |
| Reviews and Comments stay opt-in and the global family selection applies to Sync One and Sync All.                                                                                                                 | `tests/sync-one.test.ts`: default-off and opt-in behavior. `tests/main.test.ts`: composed Sync One and Sync All filtering with selected Reviews/Comments.                                                                                                                                         | Automated tests: PASS. Desktop: LIMITED. Reviews/Comments were visibly off; the live runs recorded no events, so family filtering was not observable.                   | Live observations are limited to event families returned by the selected public profile.                   |
| Repeated sync is idempotent; an ordinary failure for a later person does not discard an earlier successful update.                                                                                                 | `tests/main.test.ts`: repeated Sync One/Sync All and re-follow deduplication. `tests/sync-all.test.ts`: “keeps a real earlier sync update when a later person fails normally”; “continues after person polling skips and persisted ordinary failures”.                                            | Automated tests: PASS.                                                                                                                                                  | Later-person failures use deterministic application fixtures.                                              |
| Unsafe destinations, ambiguous or foreign markers, failed settings persistence, and recovery fail closed.                                                                                                          | `tests/follow-management.test.ts`: destination preparation and persistence failures. `tests/obsidian-notes.test.ts`: unsafe paths and ambiguous/foreign markers. `tests/sync-one.test.ts`: “keeps the note and enters settings recovery when state persistence fails, then recovers canonically”. | Automated tests: PASS.                                                                                                                                                  | Adversarial cases are fixture-driven; Desktop smoke is bounded to safe prepared notes.                     |
| Supported and unsupported provider events are handled safely.                                                                                                                                                      | `tests/github.test.ts`: review/comment mapping, unsupported actions/events, malformed required data, and duplicate event handling.                                                                                                                                                                | Automated tests: PASS.                                                                                                                                                  | Rare event forms are covered by fixtures, not required from the live feed.                                 |
| Repository quality check passes on the integrated branch.                                                                                                                                                          | `npm run check`.                                                                                                                                                                                                                                                                                  | PASS: 20 test files, 618 tests, lint with 0 errors and 4 warnings, typecheck and production build exit 0.                                                               | Desktop runtime evidence is tracked separately below.                                                      |

Focused composition and migration run: `npm test -- tests/main.test.ts
tests/settings.test.ts` — 2 files, 78 tests passed. The initial composition
assertion failed with `failed: note` before the in-memory note port was added;
it passed after the test fixture could retain and process Markdown.

## Disposable Obsidian Desktop smoke

| Field                                              | Status or observation                                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Date and time                                      | 2026-10-08, approximately 20:27–20:30 SGT (12:27–12:30 UTC).                                                                                                                                                                                                                                                                                                                 |
| Operating system                                   | macOS 26.6.2.                                                                                                                                                                                                                                                                                                                                                                |
| Obsidian Desktop version                           | 1.13.7.                                                                                                                                                                                                                                                                                                                                                                      |
| Source commit and built plugin                     | `9281fe64288330389c69737455957c5ebe675702`; built `main.js` SHA-256 `ca6dca356214b8d8cbbd43b7be151a6bff7238002f56c1a67de8704319732b3c` (workspace and disposable vault copies matched).                                                                                                                                                                                      |
| Vault                                              | Fresh disposable vault `devradar-issue-144-145-smoke-20261008`; no personal vault used.                                                                                                                                                                                                                                                                                      |
| Seeded settings                                    | V2 settings with followed `octocat` (GitHub account ID `583231`), `People/octocat.md`, and the legacy Push/Pull request/Issue selection. Migration preserved these settings in schema V3.                                                                                                                                                                                    |
| Scenarios exercised                                | Loaded the built plugin; verified Reviews and Comments were off; ran Sync One and Sync All for `octocat`. Both syncs completed successfully with no recorded events. Confirmed the note still contained user content before and after the DevRadar-managed section. Opened the tracking-start and note-destination edit forms; did not save edits.                           |
| Activity families recorded from the public profile | None observed; `seenEvents` remained empty. Fixture tests cover event families, including Reviews and Comments, when the live run records none.                                                                                                                                                                                                                              |
| Result and limitations                             | Migration and both sync commands passed for this profile. The live runs recorded no activity, so event rendering and family filtering were not observable. The management edit and unfollow/re-follow paths were not fully exercised in Desktop; fixture/composition tests provide that coverage. This is bounded macOS Desktop evidence only, with no Mobile runtime claim. |

### Remaining lifecycle retry — 2026-10-19

**Status: BLOCKED.** The named disposable vault had been cleared since the
earlier run. The plugin was rebuilt at `c5772b1` and copied into that vault
with a fresh V2 fixture and user-content sentinels. Its `main.js` hash matched
the artifact recorded above. Obsidian Desktop 1.13.7 on macOS 26.6.2 recognized
DevRadar in the installed-plugin list. Enabling it was blocked because the
Mac was locked and the computer-control tool could not unlock it. The fixture
remained schema V2; this retry establishes no new migration, sync, note-write,
or management result. Manual unlock is required to continue the smoke.

The Sync All composition assertion now checks the canonical rendered Push
entry and its provider event ID are both absent when Pushes are disabled.
The corrected test passed; a temporary regression that enabled Pushes only
during Sync All failed at that assertion. `npm run check` passed with 20 test
files and 617 tests, no lint errors, and successful typecheck and build.

The remaining Desktop lifecycle check must pass before #144 is treated as
complete. Platform claims remain limited to the observed Desktop paths.

### Post-unlock continuation — 2026-10-19

After manual unlock, the previously built plugin was enabled in the same
disposable vault, with the unchanged plugin hash recorded above. The
continuation checkout was `9197ca9`; only tests and docs changed after the
recorded `c5772b1` build.
The fresh V2 fixture migrated to V3. A saved-data comparison at approximately
01:54 SGT confirmed every seeded field was preserved, including the original
family selection, with Reviews and Comments still off. The seeded note was
byte-identical to its pre-migration copy (SHA-256
`6e25ed5e779cc4cdd459c35efc36e0cd513efd714e60c21bc4073c9fffb15bee`).

**Status on 2026-10-19: BLOCKED after migration.** Computer control could read Obsidian's
accessibility tree but failed to operate the remaining workflow reliably,
returning `noWindowsAvailable`, `timeoutReached`, and a macOS screen-capture
failure (`SCStreamErrorDomain`, code `-3811`). Reconnecting the control session
and reopening the named vault restored window discovery but did not restore
reliable input. No sync, saved management edit, or unfollow/re-follow result is
claimed from this continuation. The later run below supersedes this blocked
status for the lifecycle paths it exercised.

### Desktop lifecycle continuation — 2026-12-21

**Result: PASS for the exercised management lifecycle.** This continuation
used the disposable vault
`/Users/ferdi/Downloads/devradar-issue-144-145-smoke-rebased` in Obsidian
Desktop 1.15.1. The working tree was at `04ace66`; the built workspace
`main.js` and installed vault copy both had SHA-256
`ca6dca356214b8d8cbbd43b7be151a6bff7238002f56c1a67de8704319732b3c`. The
plugin UI displayed manifest version `0.3.0`; release metadata remains
unchanged by this branch.

The UI run followed `octocat` to `People/octocat.md` with Available recent
activity and Reviews/Comments visibly off. Sync One reported no changes. An
immediate Sync All skipped the person while the saved GitHub polling policy
was active; after waiting more than 60 seconds, Sync All completed with 0
updated, 1 unchanged, 0 skipped, and 0 failed. The tracking start was saved as
Now, the destination was changed to `People/octocat-current.md`, and the
post-change Sync One and later Sync All both reported no changes. Both notes
remained present, and both user-content sentinels remained in the original
note. The new note had the managed section. Unfollow preserved both notes and
sentinels; re-follow reused the current destination and Now tracking start.
After another wait, the final Sync One reported no changes.

The local settings inspection confirmed schema V3, the re-followed destination
and tracking start, and zero seen events. No live activity was recorded, so
activity rendering, Reviews/Comments filtering against returned events, and
desktop deduplication were not observable. This is bounded evidence for the
observed Desktop lifecycle only; it adds no Mobile runtime claim. The UI run
did not edit the repository or GitHub issues.
