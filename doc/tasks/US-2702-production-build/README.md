# US-2702: Production build

Part of [EPIC-293](../../epics/EPIC-293.md). The first production build with persephone-ui-kit, of commit `e0bf4ad35`.

## How

In a clone of its own with its own `npm ci`, so that the user's `npm start` didn't have to stop: `build-prod` only replaces the build folder of the repository that it runs in.
The clone needs what git doesn't have: `.cache/dugite-git`, and the built programs of `launcher/`, `snip-tool/` and `mneme/`. Then `node scripts/build-prod.mjs` and
`npx electron-builder --win --publish never`. Don't link `node_modules` of the work folder into it: Vite keeps its cache there.

## Result

- Build in 40 seconds, package in 3.5 minutes, no errors. Installer 235 MB, the same as 5.0.27.
- UI tests with the packaged `persephone.exe` (`--app`): 549 chosen, all of the grid, Markdown, pictures, links, menus, dialogs, tabs and Explorer, and the first one of nearly each other file:
  **536 passed, 3 failed, 10 skipped** (they need a visible window).
  - Two expected "Cancel" as the first button of a dialog in the answer for agents; the order was changed in US-2701. Corrected, with a third one that wasn't in the sample. They pass.
  - `browser/permissions` "a profile with a capital…" failed with `ERR_PROXY_CONNECTION_FAILED`, as once in US-2697. Repeated four times alone it passes. Cause, from the code:
    `browserProfiles.remove` takes the profile out of the settings, saves them, and only then ends its session in main (`retire`). Who adds a profile of the same name
    and opens a page in between gets the session that is being ended. Older than this epic; only a script is that fast. Not repaired.

## Not tried

The full suite on this build, installing and updating with the installer, signing (VMP for protected video), Linux.
