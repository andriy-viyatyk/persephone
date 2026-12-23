# US-2529: Group the root of `src/main/`

## Status

**Status:** Done
**Epic:** [EPIC-268](../../epics/EPIC-268.md)
**Finding:** MAIN-3 ([01-main-services.md](../../reviews/code-review-2026-12-21/01-main-services.md))

## Goal

"Where is X" in the main process is answered by one folder listing. Files only move.

## Background

170 files lay at the root, and the entry points of `cdp/`, `git/`, `mcp/`, `browser/` and `module-service/` lay outside their folders.

## Implementation

| Folder | Files |
|---|---|
| `app/` (15) | `main-setup`, `main-services`, `app-lifecycle`, `application-profile`, `launch-*`, `launcher-path`, `pipe-server`, `stdio-guard`, `version-service`, `i18n-locale`, `windows-env`, `app-asset-protocol`, `html-preview-protocol` |
| `core/` (4) | `utils`, `constants`, `resource-scope`, `coalesce-pending-call` |
| `windows/` (27) | `open-window*`, `window-*`, `renderer-window`, `page-move`, `drag-model`, `host-fullscreen-controller`, `tray-service*`, `native-dialog*`, `dialog-folder-memory`, `desktop-awareness*`, `virtual-desktop-manager`, `unseen-mode`, `keep-screen-awake`, `voice-typing-controller` |
| `ipc/` (6) | `ipc-sender-*`, `renderer-rpc`, `webcontents-lifetime`, `main-channel-table`, `channel-delivery` |
| `storage/` (6) | `json-file-store`, `e-store`, `ui-preferences`, `locked-list`, `data-file-notices`, `data-temporaries` |
| `processes/` (9) | `sidecar-process`, `command-*`, `utility-process-kill`, `worker-host`, `search-*`, `mneme-service`, `snip-service` |
| `terminal/` (6) | `terminal-*` |
| `os/` (16) | `external-executable*`, `linux-*`, `os-drag-*`, `fileIconCache`, `file-trash*`, `path-watch-service`, `windows-sso`, `browser-registration*`, `vlc-launcher` |
| `clipboard/` (7) | `clipboard-*`, `system-clipboard`, `clip-service*` |
| `media/` (9) | `audio-*`, `recording-service`, `video-stream-server`, `media-grants`, `one-shot-frame-grant`, `page-capture`, `global-mute-service` |
| `network/` (12) | `tor-*`, `session-*`, `routed-fetch-protocol`, `browser-network-service`, `network-logger`, `PageNetworkLog`, `client-certificate-policy` |
| `downloads/` (3) | `download-*` |
| `permissions/` (5) | `permission-policy-service`, `site-permission-store`, `file-system-access-policy*` |
| `site-extensions/` (4) | `site-extension-*` |
| `board/` (26) | `board-*`, `bundled-boards`, `published-boards-service` |
| `capability/` (6) | `capability-*` |
| existing | `browser/`: `browser-service`, `browser-service-composition`, `browser-dom-snapshot`; `cdp/`: `cdp-service`, `cdp-key-input`, `cdp-network-response-bodies`; `git/`: `git-binary`; `mcp/`: `mcp-http-server`; `module-service/`: `module-service-supervisor` |

- [x] Move 170 files with `git mv`; update imports and path mentions with the script described in the epic. `vite-env.d.ts` stays at the root.
- [x] The `search-worker` build entry in `scripts/dev.mjs` and `scripts/build-prod.mjs`; the output name stays `search-worker.js`.
- [x] `platformChecks` and the `open-windows.ts` rule in `eslint.config.mjs`; the three single files in `scripts/typecheck-strict.mjs`.
- [x] `doc/architecture/folder-structure.md` and the area table of `doc/architecture/key-files.md`.

### Different from the review's table

- `core/` is new: `utils` and `constants` are the bottom layer and `app/` is the top one, so one folder for both would rule out an import zone.
- `terminal/`, `downloads/`, `permissions/` and `site-extensions/` are new, so that `os/` and `browser/` do not become the next flat folders.
- `main-channel-table` and `channel-delivery` went to `ipc/`, not `capability/`: the audio, terminal and module services use them too.
- All clipboard code is in `clipboard/`, and `global-mute-service` is in `media/`.

## Concerns

- `__dirname` in main code means the bundle folder `.vite/build`, not the source folder, so the moves do not change it.
- `git-binary.ts` is now inside `src/main/git/`, so strict null checks and the import zone of that folder cover it too. It passes both unchanged.
- `mcp-http-server.ts` is now inside `src/main/mcp/`, which the lint rule against hard-coded UI strings leaves out (text for agents).
  `eslint.config.mjs` names the file, so it is still checked as before.

## Acceptance criteria

- [x] The production build has the same 525 files with the same names. 523 are byte-identical; `main.js` and `search-worker.js` differ only in comments that name source paths.
- [x] Strict folders, ESLint rules, zones and platform budgets are the same for all 2170 source files, except that `git-binary.ts` gained two checks.
- [x] `npm run typecheck`, `npm run lint` and `npm run guides:check` pass.
- [x] The built app starts and one existing small test passes with `--prod`; the development app starts.

## Files changed

170 moved files, the files that import them, `eslint.config.mjs`, three scripts, one guide page and the living documents that name them.
