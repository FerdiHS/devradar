# DevRadar

DevRadar is a local-first Obsidian plugin for following selected GitHub users and recording supported public developer activity in connected Markdown person notes.

## Status

The current implementation slice lets users follow selected GitHub users, choose a global subset of Pushes, Pull requests, Pull-request reviews, Issues, and Comments, and manually sync one person or all followed people. GitHub activity history is recent, limited, delayed, and non-exhaustive; DevRadar does not provide real-time activity collection.

In **Settings → DevRadar**, use **Edit tracking start** or **Edit note destination** to update an existing follow. A destination change prepares the new note for future activity and preserves the old note and its history. **Unfollow** asks for confirmation and preserves all notes and recorded activity. Reviews and Comments remain off until selected; save the global selection with **Save activity filters**.

**Platform support:** The current `v0.4.0` implementation is Desktop-only. On Obsidian Mobile, settings persistence and Sync One/Sync All are disabled. Mobile remains a future compatibility target pending capability validation; iOS and Android runtime behavior is not validated. See the [local release validation record](docs/release-validation-v0.4.0.md) for the exercised Desktop paths and their limits.

## Development

DevRadar supports the Node.js 22 release line from 22.13.0 onward and the
Node.js 24 release line for repository development. Node.js 24 LTS is preferred
for ordinary development, while Node.js 22.13.0 remains the minimum supported
version. Node.js 23 and 25 are outside the supported toolchain policy.
Dependency and lockfile authoring uses the reviewed Node.js 22.13.0 + npm
10.9.2 baseline; see the contributor guide.

## Common commands

- `npm run dev`
- `npm run build`
- `npm run check` for full validation

## Project documentation

- [Contributor guide](CONTRIBUTING.md)
- [Product direction](docs/product-direction.md)
- [MVP architecture](docs/architecture.md)
- [Future directions (non-normative)](docs/future-directions.md)
