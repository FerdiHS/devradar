# Contributing to DevRadar

## Setup

- Use a dedicated Obsidian test vault for all work. Do not use a personal vault or a production vault.
- Do not commit the test vault, `.obsidian` configuration, workspace state, personal notes, or third-party plugin settings.
- Use Conventional Commit-style PR titles when opening pull requests.

The supported development Node.js release lines are Node.js 22 from 22.13.0
onward and Node.js 24.x. Prefer Node.js 24 LTS for ordinary local development;
Node.js 22.13.0 is the minimum supported version. Node.js 23.x and 25.x are
outside the supported toolchain policy. Ordinary development commands do not
require a specific npm version, provided the active npm version is compatible
with the supported repository and toolchain.

When authoring or repairing `package-lock.json`, use the reviewed Node.js
22.13.0 + npm 10.9.2 baseline. Select that pair through an existing version
manager or a temporary standalone installation, then verify the tools before
editing dependency state:

```bash
node --version  # v22.13.0
npm --version   # 10.9.2
```

This lockfile-authoring baseline does not require replacing npm globally for
ordinary development.

1. Create and open an empty Obsidian test vault.
2. Locate or create the `.obsidian/plugins/` folder inside that vault.
3. Clone or check out this repository directly into `<Test Vault>/.obsidian/plugins/devradar/`.
4. Run `npm install`.
5. Run `npm run dev` and confirm that `main.js` appears in the plugin folder. Leave the watch build running during development.
6. Open Obsidian Desktop, enable **DevRadar** under **Settings → Community plugins**, and then reload manually after rebuilds.

If you need a clean reinstall from a clean working tree, use:

```bash
npm ci
```

## Desktop and mobile

- Use Obsidian Desktop for the normal development loop and required v0.4.0
  capability-validation environment.
- Desktop testing validates only the exercised capability and does not prove
  Mobile runtime behavior.
- Keep `isDesktopOnly` accurate and preserve supported cross-platform APIs.
- For user-facing changes, do a quick Mobile smoke test when possible; it is
  optional, not a v0.4.0 closure gate, and its absence is not Mobile validation.

## Commands

- `npm install`: normal dependency setup
- `npm ci`: clean reinstall from the lockfile
- `npm run dev`: build in watch mode
- `npm run build`: type-check and build the production bundle
- `npm run format`: format the repository
- `npm run format:check`: check formatting only
- `npm run lint`: lint the codebase
- `npm run test`: run the test suite
- `npm run test:watch`: watch the test suite
- `npm run typecheck`: run TypeScript type checking
- `npm run check`: full validation for the repo

## Dependency maintenance

Dependabot checks npm dependencies weekly. Review dependency paths, runtime
relevance, bundle impact, compatibility, and audit exceptions according to
the [dependency security policy](docs/dependency-security.md). For dependency
updates, run the full quality gate on Node.js 22.13.0 and Node.js 24 while
recording the effective Node.js and npm versions. Use the Node.js 22.13.0 + npm
10.9.2 baseline when authoring or repairing the lockfile; do not use `npm audit
fix --force`.

## Release metadata

- `package.json.version` is the source of truth for release metadata.
- Run `npm run version:sync` to update `manifest.json` and `versions.json`.
- Run `npm run version:check` to verify that the release metadata still matches.
- Keep historical `versions.json` entries intact; only the current version entry should change.
- Release Please metadata is synchronized automatically by the trusted workflow.

The public-repository GitHub Actions policy must explicitly allow `pull_request_target`
for `.github/workflows/release-please-version-sync.yml` and
`.github/workflows/release-please-approval.yml`. Allow both
`ferdihs-release-please[bot]` and `FerdiHS` as triggering actors. A code pull
request does not change repository Actions settings; a maintainer must verify
this policy in GitHub.

### Recovering a Release Please version sync

For PR #147 or another release pull request whose metadata sync did not run:

1. Confirm the Actions policy above is active for both workflows and actors.
2. Dispatch the Release Please workflow on `main`, then inspect the release
   pull request head and the resulting version-sync run.
3. If regeneration did not produce a qualifying version-sync run, `FerdiHS`
   can close and reopen the release pull request after confirming the actor is
   allowed by the policy. Reopening emits the supported `reopened` event.
4. Reopening clears `release: ready`. Review the synced head and wait for both
   Node.js CI jobs to pass before applying a fresh `release: ready` approval.

The sync recovery does not publish a release. Release publication remains
subject to the normal reviewed and approved pull request merge.

### Release Please branch synchronization

Use the **Release Please branch sync** workflow from the Actions page when the
existing Release Please pull request needs current `main` commits that did not
produce new release notes. Dispatch it on `main` as `FerdiHS`; only `FerdiHS`
can rerun it. The workflow updates only the unique qualifying Release Please
pull request, using GitHub's branch update API with the expected head SHA.

If no qualifying pull request exists or its branch already includes `main`, the
workflow reports a no-op. It refuses an ambiguous or invalid candidate, a pull
request with `release: ready`, a changed head or base, an API error, a conflict,
or a timeout. After an update request is accepted, wait for the workflow to
verify that the head includes the observed `main` commit; HTTP 202 alone does
not mean the update finished. For a failure, review the current pull request
and `main` state before dispatching again. Do not blindly retry a stale or
conflicting update.

GitHub cannot make the final `release: ready` check and branch update atomic. If
approval races with the request, the existing exact-head approval invalidation
still applies; treat any post-update approval warning as a stop and review the
updated head and CI before applying fresh approval.

After a successful update, let the existing metadata version-sync and CI
workflows run. Review the new head and all checks, then apply a fresh
`release: ready` approval only when the pull request is ready. This workflow
merges `main` into the existing Release Please branch; it does not sync
`manifest.json` or `versions.json`, approve or merge the pull request, or
publish a release.

### Initial Release Please bootstrap

Release Please normally creates or updates a release pull request when `main` receives a releasable Conventional Commit, such as:

- `feat:` for a shipped user-facing feature;
- `fix:` for a correction to shipped behaviour;
- a commit containing an intentional breaking-change marker.

Repository-only changes such as `docs:`, `test:`, `ci:`, `refactor:`, and `chore:` should retain their accurate type even when they do not trigger a release.

The initial `0.1.0` release pull request is bootstrapped once by adding this footer to the final squash commit body:

```text
Release-As: 0.1.0
```

The footer must appear in the resulting commit body on `main`. Adding it only to a pull-request description, review comment, or branch commit does not guarantee that it will be preserved by the final squash merge.

After the initial release pull request has been created, later versions should normally be determined from genuine releasable changes rather than forced with `Release-As:`.

Creating a Release Please pull request does not publish a release. The release is created only after the guarded release pull request is reviewed, approved, and merged.

## Pull requests

Use this title format:

```text
<type>(optional-scope): <summary>

feat: add followed GitHub users
fix(sync): preserve successful updates after a failure
docs: document release conventions
test: cover version synchronisation
ci: configure quality checks
refactor: simplify sync orchestration
chore(release): harden release automation
```

Types are lowercase, scopes are optional, summaries are concise and action-oriented, summaries have no trailing period, and issue numbers do not belong in titles. Reserve `feat:` and `fix:` for shipped plugin behavior; use `docs:`, `test:`, `ci:`, `refactor:`, `build:`, `chore:`, and `chore(release):` when shipped behavior is unchanged. Scopes do not override types. Using `!` or `BREAKING CHANGE` requires explicit discussion in the related issue.

Normal pull requests are squash-merged after all required checks pass. Verify the final squash subject uses the intended Conventional Commit type, correct it in GitHub's merge form when needed, and delete the merged branch.

Put `Closes #N` in the pull-request body, not the title; use `Related to #N` for additional issues that the pull request does not fully resolve. Classify mixed work by shipped behavior and split independent release meanings into separate pull requests.

### Release Please approval

1. Wait for version synchronisation.
2. Review the latest Release Please head.
3. Wait for all checks to pass.
4. Apply `release: ready` as `FerdiHS`.
5. Reapprove after any later head change.

Normal pull requests are unaffected. Approval is tied to the exact head, and failed validation or merging requires the label to be applied again.

Release automation requires the repository variable `RELEASE_PLEASE_APP_CLIENT_ID` and the `RELEASE_PLEASE_APP_PRIVATE_KEY` secret. Keep the legacy `RELEASE_PLEASE_APP_ID` variable until a separate workflow-reference scan confirms no consumers; do not remove it as part of this migration.

These privileged workflows use `pull_request_target`, so pull-request validation runs the base-branch workflow definition and checks the changed definitions statically. Verify authentication on the next natural qualifying workflow run. The approval token runs only through the guarded approval job, so never apply `release: ready` solely for testing. Version-sync runs only for a qualifying Release Please pull request; do not create or change one solely for testing. Record deferred runtime validation and confirm it on the next safe natural run before closing the work.

## Git hooks

Husky owns the local Git hooks for this repository.

- Normal `npm install` and `npm ci` install the hooks automatically.
- `pre-commit` runs `lint-staged` on staged files for formatting and lint fixes.
- `pre-push` runs `npm run test && npm run build`.
- `npm run prepare` restores the hooks after a fresh install or clean checkout.
- The hooks intentionally run a narrower set of checks to provide fast local feedback.
- They are optional local safeguards, not a replacement for `npm run check` or the required GitHub Actions checks.

## Workflow

- Start from an up-to-date `main` branch.
- Work on an issue-scoped branch.
- Keep changes small and focused.
- Add or update tests when behavior changes.
- Run `npm run check` before opening or updating a pull request.
- Use a Conventional Commit-style pull-request title.
- Expect normal pull requests to be squash merged.
- GitHub Actions uses the same canonical quality gate on pull requests and `main`.

Preserve user data and never overwrite vault content outside the plugin-managed area. Keep new code compatible with Obsidian Desktop and Mobile unless the feature is explicitly desktop-only. Update docs when workflow or setup changes.

## Troubleshooting

- Missing plugin: confirm the repository is checked out into `<Test Vault>/.obsidian/plugins/devradar/`, that **DevRadar** is enabled under **Settings → Community plugins**, and reload Obsidian.
- Missing `main.js`: run `npm run dev` or `npm run build` again, then reload Obsidian.
- Stale build output: rerun the build, then reload Obsidian manually.
- Broken dependency state: from a clean working tree, run `npm ci` to recreate `node_modules/` from the lockfile.
