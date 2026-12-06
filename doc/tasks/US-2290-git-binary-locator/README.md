# US-2290: Git binary locator and the two-role rule

[EPIC-225: Built-in git](../../epics/EPIC-225.md) · Task 2, after US-2289 and before US-2291.

## Goal

Centralize Git selection and simple-git construction in the main process. Working-copy operations prefer a suitable system Git; future catalog operations always use the bundled Git.

## Background

EPIC-225 fixes the system minimum at 2.23.0, bundles dugite-native outside the asar, and keeps user global configuration for both roles. Catalog commands disable hooks and autocrlf per invocation. The Windows bundle supplies Git Credential Manager, schannel and `core.autocrlf=true`; Linux uses the `secretservice` system-config default supplied by US-2289. The measured simple-git 4.0.2 custom-binary validator rejects paths with spaces such as `Program Files`; the application controls the chosen binary.

### Existing Git integration

`src/main/git-service.ts` owns `gitAt`, which constructs `simpleGit(dir, { ...options, allowEnvironment: ALLOWED_GIT_ENV })`, and `probeGit`, which runs `simpleGit().raw(["--version"])` each time. Its allowed variables are `GIT_OPTIONAL_LOCKS` and `GIT_TERMINAL_PROMPT`; the former is set on read operations, the latter on network operations. `commit()` passes `config` with per-command `user.name` / `user.email`. Keep these behaviors and existing never-throw / mutation error contracts. The inventory includes `switch`, `switch --detach` and `switch -c --track`, plus log, status, show, add, rm, checkout, clean, config, rev-parse, branch, fetch, push, pull and rev-list. No command or option requiring a Git release newer than 2.23 was identified; `switch` sets the floor.

`node_modules/simple-git/dist/index.d.ts` and its type declarations expose `binary`, `config`, `allowEnvironment` and `unsafe`. The factory installs a config-prefix plugin before its unsafe plugin. `node_modules/@simple-git/argv-parser/dist/index.mjs` maps `core.hooksPath` to `allowUnsafeHooksPath`; `config: ["core.hooksPath=", "core.autocrlf=false"]` becomes `-c` arguments and requires that flag even for the empty value. Only the catalog factory enables it; callers must not replace those fixed config entries. `GIT_EXEC_PATH` requires `allowUnsafeExec`, `GIT_TEMPLATE_DIR` requires `allowUnsafeTemplateDir`, and `GIT_CONFIG_SYSTEM` and `PREFIX` require `allowUnsafeConfigPaths`, in addition to the environment allowlist. These flags have broader effects than their names here: supply controlled values and do not expose arbitrary untrusted catalog command options.

The `allowEnvironment` plugin in `node_modules/simple-git/dist/index.mjs` strips inherited `GIT_*` and other guarded variables unless allowlisted; explicitly supplied `.env()` guarded variables throw unless allowed. `.env(name, value)` supplements the executor environment, whereas `.env(object)` replaces it: start from a carefully filtered copy of `process.env` when using the latter, preserve PATH and non-Git environment, and add only known controlled Git values. Do not accidentally allow arbitrary inherited dangerous variables merely by adding them to the whitelist.

The exact `unsafe` keys, justified by `node_modules/@simple-git/argv-parser/dist/index.mjs` and simple-git's custom-binary plugin, are:

| Role and platform | `unsafe` keys enabled |
|---|---|
| Working copy, system | `allowUnsafeCustomBinary` |
| Working copy, bundled Windows | `allowUnsafeCustomBinary`, `allowUnsafeExec` (`GIT_EXEC_PATH`) |
| Working copy, bundled Linux | `allowUnsafeCustomBinary`, `allowUnsafeExec` (`GIT_EXEC_PATH`), `allowUnsafeConfigPaths` (`GIT_CONFIG_SYSTEM`, `PREFIX`), `allowUnsafeTemplateDir` (`GIT_TEMPLATE_DIR`) |
| Catalog, bundled Windows | Windows bundled keys above plus `allowUnsafeHooksPath` (`core.hooksPath`) |
| Catalog, bundled Linux | Linux bundled keys above plus `allowUnsafeHooksPath` (`core.hooksPath`) |

Enable no other unsafe keys. These flags do not replace the explicit `allowEnvironment` entries; include only controlled relocation variables and the two existing service variables.

### Relocation contract

Independently inspected the exact tagged upstream [dugite 3.3.3 `lib/git-environment.ts`](https://github.com/desktop/dugite/blob/v3.3.3/lib/git-environment.ts). No dugite npm runtime dependency is needed.

| Platform | Executable | Persephone's bundled environment |
|---|---|---|
| Windows x64 | `<gitDir>/cmd/git.exe` | Prepend `<gitDir>/ucrt64/bin;<gitDir>/ucrt64/usr/bin;` to case-insensitively resolved PATH; set `GIT_EXEC_PATH=<gitDir>/ucrt64/libexec/git-core`. |
| Linux x64 | `<gitDir>/bin/git` | Always set `GIT_EXEC_PATH=<gitDir>/libexec/git-core`, `GIT_CONFIG_SYSTEM=<gitDir>/etc/gitconfig`, `GIT_TEMPLATE_DIR=<gitDir>/share/git-core/templates`, `PREFIX=<gitDir>`. No PATH prepend or `GIT_SSL_CAINFO`. |

These are Persephone's controlled values, following upstream relocation while selecting its own root. US-2289 owns the Linux bundled `etc/gitconfig`: the intended settings are `http.sslCAInfo = /etc/ssl/certs/ca-certificates.crt`, `credential.helper = manager` and `credential.credentialStore = secretservice`. Do not set or allow inherited `GIT_SSL_CAINFO`: an environment value would override the user's own `http.sslCAInfo`. Global and local Git config continue to override system config. The dev cache tree is absent; inspection of the Windows archive recorded in US-2289 confirms `cmd/git.exe`, `ucrt64/bin/`, `ucrt64/libexec/git-core/` and root `usr/bin/` exist, but `ucrt64/usr/bin/` does not. The second PATH entry above is nevertheless what dugite 3.3.3 sets. Check actual helper execution with the extracted build; do not claim the absent directory exists.

### Settings and boundaries

Main ordinarily does not load renderer settings. `src/renderer/api/settings-effects.ts` uses `watch` and `applyImmediately` to push settings through typed RPC, including `api.setWindowsSsoEnabled` and `api.setCapabilityPreferences`. Add an endpoint to the existing Git contract and reuse that mechanism; main starts at `auto` until the first push and never reads `appSettings.json`. In-flight operations retain their instance. `settings-effects.ts` can statically import `./git`: both are in `src/renderer/api/`, `eslint.config.mjs` has no zone forbidding that direction, and `git.ts` imports `settings.ts` but not `settings-effects.ts`, so this introduces no cycle.

Search of `src/` for simple-git, git executables and direct `spawn` / `execFile` found only `src/main/git-service.ts` constructing Git instances. `src/main/command-runner.ts` is a generic user-directed process runner; terminal launchers likewise launch user commands and must not be rewritten. `src/main/linux-executable-lookup.ts`'s `findLinuxExecutable` resolves executable PATH entries and can be reused on Linux; add Windows PATH resolution in the locator (first executable `git.exe`, PATH casing and Windows semantics, no shell or command interpolation). There is no other product-owned direct Git spawn to migrate.

## Implementation Plan

- [x] **Selection owner: new `src/main/git-binary.ts`.** Reuse `getAppRootPath()` from `src/main/utils.ts`: packaged root is `process.resourcesPath/git`; dev roots are `<repo>/.cache/dugite-git/win32-x64/` and `<repo>/.cache/dugite-git/linux-x64/`. Support the shipped Windows and Linux x64 trees; unavailable or unsupported trees produce a reason code. Resolve system Git on PATH before adding bundle directories; use `findLinuxExecutable("git")` on Linux and Windows PATH lookup for `git.exe`. Probe with `--version` without a shell, parse numeric major/minor/patch including `.windows.1` suffixes, compare numerically against one `2.23.0` constant, and treat absent, unparseable, failed or older binaries as unusable. Probe bundle with its own environment and retain its actual version/path. Cache both detection promises and failures; concurrent requests share them. Re-detect both after a normalized setting change; do not spawn on each factory call. A removed/replaced binary can fail an operation until the next setting change or restart.
- [x] **Setting owner: `src/renderer/api/settings-schema.ts`.** Mirror existing `link-open-behavior`: `default: "auto" as "auto" | "system" | "bundled"`, `options: ["auto", "system", "bundled"] as const`, a comment explaining behavior, and a normalizer returning `auto` for invalid input. `WidenDefault` explicitly special-cases `link-open-behavior` before otherwise widening strings, so likewise special-case `git.binary` to preserve its union. No translated catalog message now: the schema comment is English like adjacent settings; US-2291 owns the visible settings UI and its i18n. `auto` selects usable system first, then bundle; `system` and `bundled` never fall back.
- [x] **Typed preference push: `src/ipc/contracts/git.ts`, `src/ipc/main/git-handlers.ts`, `src/main/git-binary.ts`, `src/renderer/api/settings-effects.ts`.** Add `gitSetBinaryPreference(preference: GitBinaryPreference): Promise<void>` to `GitApi`, with the shared union in `src/ipc/git-ipc.ts`; bind it using `bindDomain` and call the locator's setter. The setter validates even IPC inputs, defaults invalid values to `auto`, and drops both detection caches when the normalized preference changes. In `settings-effects.ts` add a `watch` / `applyImmediately` row following `browser-windows-sso`: await `api.gitSetBinaryPreference(...)`, then call `git.clearRepoCache()`; catch failures using the existing `errMessage` pattern rather than leave an unhandled rejection. Queue preference pushes in their observed order so rapid changes cannot leave an older preference active. Initial main preference is `auto` until the first push. This is an endpoint on the existing typed RPC, not a new correlator, ack window, or error envelope. Multiple windows apply the same shared preference; repeat pushes of an unchanged value do not invalidate locator caches.
- [x] **Factory and environment owner: `src/main/git-binary.ts`.** Provide asynchronous `workingCopyGit(dir, options?)` and `catalogGit(dir)` factories plus a never-throw working-copy probe. Use a single private constructor with `binary`, `unsafe.allowUnsafeCustomBinary: true` and a comment that simple-git 4 rejects controlled paths containing spaces. Preserve commit's `config` option. Set the relocation variables and exact unsafe flags described above only for bundled instances. Keep the existing `GIT_OPTIONAL_LOCKS` and `GIT_TERMINAL_PROMPT` allowlist for both roles. Catalog adds fixed `config: ["core.hooksPath=", "core.autocrlf=false"]` and `allowUnsafeHooksPath: true`; it always selects the bundle, regardless of the working-copy setting. It is provided now with no catalog caller or catalog-specific command behavior. Do not preemptively allow `GIT_NO_LAZY_FETCH` or `GIT_INDEX_FILE`: future catalog work should explicitly add its own controlled values and required guard options.
- [x] **Existing service: `src/main/git-service.ts`.** Delete local `gitAt`, `ALLOWED_GIT_ENV`, and direct simple-git constructor/import. Every call is inside an async function or async callback. All are already within `try` / `mutation` boundaries except `unstage` and `discard`, which construct `gitAt(dir)` before their boundaries. Move `unstage` construction into a separate caught `try` that returns `{ ok: false, error: errMessage(e) }` on selection failure, before the existing reset/fallback logic; retain its fallback only for reset failure. Move `discard` construction inside its `mutation` callback. Replace each other `gitAt(dir, opts)` with `await workingCopyGit(dir, opts)` within its existing boundary, including chained `.env()` calls; retain all method-specific commands and empty/error fallback contracts. Delegate `probeGit()` to the locator. Do not grow this file with locator rules. Example:

  ```ts
  // Before
  const s = await gitAt(dir).env("GIT_OPTIONAL_LOCKS", "0").status();
  // After
  const s = await (await workingCopyGit(dir)).env("GIT_OPTIONAL_LOCKS", "0").status();
  ```

- [x] **Existing probe boundary: `src/ipc/git-ipc.ts`.** Retain `installed: boolean`, `version?: string`; add `source?: "system" | "bundled"`, `path?: string`, `reason?: GitProbeReason`, `fallbackReason?: GitProbeReason`, `systemVersion?: string`. Define `GitProbeReason = "system-not-found" | "system-too-old" | "bundled-missing" | "probe-failed"`. Missing executable maps to the corresponding not-found code, older parsed system Git to `system-too-old`, execution failure or unparseable version to `probe-failed`; unsupported bundle platform maps to `bundled-missing`. Forced choices return `installed: false` and their own `reason` without fallback. Auto with usable bundle returns `source: "bundled"` and the system failure in `fallbackReason`; `systemVersion` carries the detected old version when applicable. If both fail, return the bundle failure as `reason` and system failure as `fallbackReason`, with `systemVersion` when applicable. Success returns version, source and path. Keep the existing `gitProbe` endpoint and handler; only add the separate preference endpoint above. Existing `src/renderer/api/git.ts`, `GitTreeModel`, `GitChangesModel`, `GitBranchesModel` and `src/renderer/editors/settings/sections/SettingsSections.ts` continue consuming `installed` / `version` unchanged; US-2291 translates codes.
- [x] **Renderer cache owner: `src/renderer/api/git.ts`.** `repoCache` retains negative results for the renderer lifetime, so expose `git.clearRepoCache()` to clear the map after the settings-effects RPC resolves. Existing in-flight callers may finish with their original result, but clearing the map removes their cached promise and future detections use the new preference. Preserve the `git.enabled` no-activity guard and per-directory promise deduplication; no Git command is triggered merely by a settings change.
- [ ] **Manual verification:** `npm run typecheck` and `npm run lint` pass (no unit tests or harness added). Directly ran the Windows bundled executable: it reports `2.56.1.windows.1`, and `--exec-path` resolves to the configured `ucrt64/libexec/git-core`; `ucrt64/bin` and that exec path exist, while `ucrt64/usr/bin` is absent as previously recorded. Product-level runtime checks remain pending: paths containing spaces, system Git above/below the floor, absent system Git, all three settings, missing bundle, live changes, concurrent probes, working-copy status/commit identity/fetch/switch/hooks/global configuration, and catalog bundle/hooks/LF/config/environment behavior. They require running the updated main process, and the running dev app must not be rebuilt in this task. Linux bundle and GCM checks remain assigned to the epic's later Ubuntu VM task. No commit is part of this task.

## Concerns

- Existing displayed views may need their normal refresh after a preference change; in-flight operations keep the binary selected at their start.
- Windows dugite's upstream PATH includes an absent `ucrt64/usr/bin` directory in the verified archive. Verify helper execution and address any actual missing PATH requirement during implementation.
- The typed Git endpoint reuses the existing RPC primitives; the plan adds no new protocol mechanism, board rule, bridge change, import-zone bypass or roadmap §2.3 god-file growth. Binary policy belongs to `git-binary.ts`.

## Acceptance Criteria

- [ ] All product-owned simple-git instances are constructed by the locator; the working-copy service retains existing behavior and error contracts.
- [ ] Auto chooses system Git >= 2.23.0, otherwise bundle; forced choices never fall back. Probe reports source, version and path on success, coded reasons for unavailability and fallback, and the old system version where relevant; existing fields remain compatible.
- [ ] The typed preference push applies changes without restart, invalidates detection and renderer repo cache, and repeated calls share cached system/bundle checks.
- [ ] Windows and Linux bundle executables and environments match the verified relocation contract; paths with spaces work, and system and catalog configurations remain appropriately scoped.
- [ ] Catalog factory always selects bundle and applies both fixed config options; working-copy hooks and global configuration remain usable.
- [ ] Typecheck and lint pass; requested manual checks are recorded, no unit tests or test harnesses are added.

## Files Changed

| Path | Planned change |
|---|---|
| `src/main/git-binary.ts` | New selection, cache, relocation and two-role factories. |
| `src/main/git-service.ts` | Delegate construction and probe; preserve operations. |
| `src/ipc/git-ipc.ts` | Extend existing probe DTO. |
| `src/ipc/contracts/git.ts` | Add typed binary-preference endpoint to the existing Git contract. |
| `src/ipc/main/git-handlers.ts` | Bind the preference endpoint to the locator setter. |
| `src/renderer/api/settings-schema.ts` | Add normalized `git.binary` schema entry. |
| `src/renderer/api/settings-effects.ts` | Push preference at startup and on changes; clear repo cache after acknowledgement. |
| `src/renderer/api/git.ts` | Expose existing repo-cache invalidation. |
| `doc/tasks/US-2290-git-binary-locator/README.md` | This plan and implementation progress. |

No changes: renderer Git models and settings UI, `git.enabled`, packaging files, `doc/active-work.md`, epic table, `doc/tasks/US-2289-bundle-dugite-git/README.md`, board modules, and translations. US-2291 owns the UI and default change.

## Implementation notes (2026-12-06, reviewer)

- **Environment fix.** simple-git's `.env(name, value)` on an instance without an environment object starts an empty
  one, so git ran with only that variable (no `PATH`, `HOME` or `USERPROFILE`). That already affected the old
  `gitAt(dir).env("GIT_OPTIONAL_LOCKS", "0")` calls, and the first implementation set the bundled variables the same
  way. `createGit()` now always passes a full environment object per instance: the inherited environment minus the
  variables simple-git guards (`GIT_*` plus `EDITOR`, `PAGER`, `PREFIX`, `SSH_ASKPASS`, `VISUAL`, from `GitEnvKeys` in
  `@simple-git/argv-parser`), plus the bundled relocation variables for a bundled instance. Later `.env(name, value)`
  calls in `git-service.ts` add to that object.
- Dropped the `gitSetBinaryPreference` timeout exemption: the main-side setter is synchronous.
- Smoke check (an esbuild bundle of `git-binary.ts` with a stubbed `electron`, run from the repo, not kept): `auto` and
  `system` picked `C:\Program Files\Git\mingw64in\git.exe` 2.55.0 (a path with a space); `bundled` picked
  `.cache/dugite-git/win32-x64/cmd/git.exe` 2.56.1; all three ran `rev-parse` and `config` in this repo; the bundled
  working-copy git read the user's global config (`HOME`/`USERPROFILE` present); `catalogGit()` ran 2.56.1 with
  `core.autocrlf=false` from the command line, an empty `core.hooksPath`, and `credential.helper=manager` from the
  bundled `etc/gitconfig`.
- Not verified: the live app (settings push and Git views) and Linux.

