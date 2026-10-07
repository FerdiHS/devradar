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

| #144 criterion and scenario                                                                                                                                                                                        | Fixture and composition evidence                                                                                                                                                                                                                                                                  | Result                                                                                      | Evidence limit                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| V1 migration preserves followed-person and provider state and adds the canonical default family selection. V2 preserves that state and its prior family selection. Reviews and Comments remain off until selected. | `tests/settings.test.ts`: “migrates V1 losslessly and adds the canonical default selection”; “migrates V2 follow and provider state to V3 with its selected families”. `tests/sync-one.test.ts`: “keeps reviews and all comment kinds disabled until their families are enabled”.                 | Automated tests: PASS.                                                                      | Fixture evidence; Desktop migration check pending.                                                     |
| Follow, sync, edit tracking start, change note destination, sync again, unfollow, then re-follow while preserving notes and user content.                                                                          | `tests/main.test.ts`: “composes management and selected activity families across Sync One and Sync All”. Related focused lifecycle coverage: `tests/follow-management.test.ts` and `tests/follow.test.ts`.                                                                                        | Automated tests: PASS.                                                                      | Composition test uses sanitized provider activities and an in-memory note port; Desktop smoke pending. |
| Reviews and Comments stay opt-in and the global family selection applies to Sync One and Sync All.                                                                                                                 | `tests/sync-one.test.ts`: default-off and opt-in behavior. `tests/main.test.ts`: composed Sync One and Sync All filtering with selected Reviews/Comments.                                                                                                                                         | Automated tests: PASS.                                                                      | Live observations will be limited to event families returned by the selected public profile.           |
| Repeated sync is idempotent; an ordinary failure for a later person does not discard an earlier successful update.                                                                                                 | `tests/main.test.ts`: repeated Sync One/Sync All and re-follow deduplication. `tests/sync-all.test.ts`: “keeps a real earlier sync update when a later person fails normally”; “continues after person polling skips and persisted ordinary failures”.                                            | Automated tests: PASS.                                                                      | Later-person failures use deterministic application fixtures.                                          |
| Unsafe destinations, ambiguous or foreign markers, failed settings persistence, and recovery fail closed.                                                                                                          | `tests/follow-management.test.ts`: destination preparation and persistence failures. `tests/obsidian-notes.test.ts`: unsafe paths and ambiguous/foreign markers. `tests/sync-one.test.ts`: “keeps the note and enters settings recovery when state persistence fails, then recovers canonically”. | Automated tests: PASS.                                                                      | Adversarial cases are fixture-driven; Desktop smoke is bounded to safe prepared notes.                 |
| Supported and unsupported provider events are handled safely.                                                                                                                                                      | `tests/github.test.ts`: review/comment mapping, unsupported actions/events, malformed required data, and duplicate event handling.                                                                                                                                                                | Automated tests: PASS.                                                                      | Rare event forms are covered by fixtures, not required from the live feed.                             |
| Repository quality check passes on the integrated branch.                                                                                                                                                          | `npm run check`.                                                                                                                                                                                                                                                                                  | PASS: 20 test files, 617 tests, lint with no errors, typecheck and production build exit 0. | Desktop runtime evidence is tracked separately below.                                                  |

Focused composition and migration run: `npm test -- tests/main.test.ts
tests/settings.test.ts` — 2 files, 78 tests passed. The initial composition
assertion failed with `failed: note` before the in-memory note port was added;
it passed after the test fixture could retain and process Markdown.

## Disposable Obsidian Desktop smoke

| Field                                            | Status or observation                                                                      |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| Date and time                                    | Pending.                                                                                   |
| Operating system                                 | Pending.                                                                                   |
| Obsidian Desktop version                         | Pending.                                                                                   |
| Source commit and built plugin                   | Pending.                                                                                   |
| Vault                                            | Prepared: fresh disposable vault; no personal vault used.                                  |
| Seeded settings                                  | Prepared: representative V2 settings with one followed person and the legacy selection.    |
| Scenarios exercised                              | Pending.                                                                                   |
| Activity families returned by the public profile | Pending; fixture tests cover Reviews and Comments when the live feed does not return them. |
| Result and limitations                           | Pending.                                                                                   |

The release-status wording and platform claims in active documentation are
checked against this record and the linked release state before Task #145 is
completed.
