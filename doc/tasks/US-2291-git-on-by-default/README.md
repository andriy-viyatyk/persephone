# US-2291: Git on by default; the settings page shows the git in use

[EPIC-225: Built-in git](../../epics/EPIC-225.md) · Task 3, after [US-2289](../US-2289-bundle-dugite-git/README.md) and [US-2290](../US-2290-git-binary-locator/README.md).

## Goal

Enable Git by default, migrate pre-bundle profiles, and show the selected working-copy Git, its version, path and availability in Settings. Let users choose automatic, system or bundled Git and correct obsolete installation guidance.

## Background

### Settings persistence and upgrade decision

`src/renderer/api/settings.ts` initializes with `defaultSettings`; `init()` prepares `appSettings.json` as `{}`. In `loadSettings()`, the migration loop receives raw parsed JSON5 `content` before the `{ ...defaultSettings, ...content }` merge; a migration returning `true` sets `migrationChanged`, which schedules `saveSettingsDebounced()` after the state update. `saveSettings()` serializes **all** of `state.settings`, including defaults and `git.binary`, with schema comments; any `set()` also schedules that save. The file has no per-key provenance: old default false and an intentional pre-upgrade false have identical bytes.

**EPIC-225 decision:** a migration in `SETTINGS_MIGRATIONS` changes raw `git.enabled === false` to true when the file has no own `git.binary` key. The latter key is new in this release and the migration-triggered full save writes it, making the migration one-time for a successfully saved profile. An absent enabled key gets the new true default; stored true stays true. A later opt-out is preserved because the saved file contains `git.binary`. This does override the rare pre-upgrade user who enabled Git and then disabled it: the old default was off, often because Git was not installed, and the user can turn it off again with one click. If a file never successfully saves, the migration can run again; no marker can preserve an unsaved choice.

### Existing implementation and boundary

`src/renderer/api/settings-schema.ts` declares `git.enabled` false and already defines normalized `git.binary` (`auto`, `system`, `bundled`). `src/main/git-binary.ts` chooses system Git >= 2.23.0 first in auto, otherwise bundled; forced choices do not fall back. It caches detection and clears both caches on a changed preference. `src/ipc/git-ipc.ts` supplies `GitProbeResult`: `installed`, `source`, `version`, `path`, `reason`, `fallbackReason`, `systemVersion`; reasons are `system-not-found`, `system-too-old`, `bundled-missing`, `probe-failed`. In auto, an unusable system is reported as `fallbackReason` even on bundled success; when both fail, `reason` describes the bundle. `src/renderer/api/git.ts` calls the existing typed `gitProbe` RPC.

`src/renderer/api/settings-effects.ts` queues `gitSetBinaryPreference` RPC calls and clears the renderer repo cache after acknowledgement, but its queue is private and catches errors. A Settings watcher can start `git.probe()` before the queued push has reached main, including at startup or during rapid changes. A mere second probe on change is insufficient. Main already provides the setter and probe; no main/IPC change is needed if the renderer orders its probe after the acknowledged push and surfaces push failures.

`src/renderer/editors/settings/sections/SettingsSections.ts` contains `GitIntegrationModel`, `GitStatusView`, and `GitIntegrationSectionView`: the model gates on enabled, cancels stale results on disable/disposal, and dynamically imports the Git API; the view uses `CheckboxField`, `DotView`, `SubtreeSwap` and `settings.watch`. Its swap key currently includes only installed/version. [Roadmap §2.3](../../reviews/archive/refactoring-roadmap.md#23-god-classes-at-the-platform-seams) explicitly lists this file as a god file: move these classes and Git-only dependencies into `sections/GitIntegrationSection.ts`, then extend the existing model there; update `SettingsView.ts` import. This reduces the god file and keeps model logic in the same section model.

The existing Git import's original rationale is not documented in the section. The actual Settings editor split is the literal `import("./settings")` in `src/renderer/editors/register-editors.ts` (the nearby comment requires it); a static section-to-`api/git` import does not remove that split. `settings-effects.ts` already statically imports `./git` and is loaded during startup by `src/renderer/api/app-startup.ts`; `git.ts` imports `settings.ts` but not the section or settings effects. The relevant `eslint.config.mjs` zones do not prohibit settings editors importing `api/`. Thus there is no identified cycle or zone conflict from the direct import, and the inner dynamic import does not keep Git out of startup. Verify lint after the actual extraction. Reuse `ChoiceField`/`appSettingsStore`, `settingOptions`, UIKit `SelectView` through the field, `panel`, `text`, `DotView`, and existing lifecycles. Follow `src/renderer/uikit/CLAUDE.md`; colors come only from `theme/color` via existing components/tokens.

### Text inventory

English catalog: `settings.gitDetected`, `settings.gitNotFound`, `settings.gitHelp` in `src/shared/i18n/en/settings.ts`, and `git.historyUnavailable` in `src/shared/i18n/en/git.ts` contain the old status or PATH/install requirement. `git.gitUnavailable` and `git.fileDiffEmpty` are already neutral. The Git Tree history empty state uses `git.historyUnavailable` in `src/renderer/editors/git-tree/GitTreeEditorView.ts`; refs, changes and diff revisions use the neutral key. `src/renderer/components/git-tree/` contains state/models, not additional installation instructions. `src/renderer/editors/settings/settings-catalog.ts` has an agent-facing `git.enabled` row claiming PATH is required and lacks `git.binary`. Searches of `src/renderer/scripting/` including `ai-vision/` found no corresponding installation guidance. `assets/agent/` does not exist in this checkout. Do not invent edits there.

Guide pages to update at epic close via `/userdoc`, **not this task**: `assets/guides/index.md`, `assets/guides/editors/index.md`, `assets/guides/editors/git-tree.md`, `assets/guides/editors/file-diff.md`, `assets/guides/screens/settings.md`. They describe Git as off by default, require enabling it, or imply PATH is required; the Settings guide also needs the binary control/status. `assets/guides/scripting/api/settings.md` does not describe these keys and needs no identified correction.

## Implementation Plan

- [x] **Default and migration owner: `src/renderer/api/settings-schema.ts`.** Change the default to `true` and rewrite its English file comment to explain enabled-by-default Git Tree/Git Diff, that disabling stops Git activity, that Persephone ships Git, and that `git.binary` selects working-copy Git. Keep the existing binary comment and normalizer. Reuse `SETTINGS_MIGRATIONS`, its raw-content mutation/boolean contract, existing merge and `settingsComments`. Add a migration as follows:

  ```ts
  // Before
  "git.enabled": { default: false, comment: "...Requires git installed and on PATH..." },
  // After (full comment describes the behavior above)
  "git.enabled": { default: true, comment: "Enable Git integration ... Default: true. ..." },
  ```

  ```ts
  // Before: no Git upgrade migration.
  // After: add to SETTINGS_MIGRATIONS; loadSettings() schedules a full save on true.
  (settings) => {
      if (settings["git.enabled"] !== false || Object.prototype.hasOwnProperty.call(settings, "git.binary")) return false;
      settings["git.enabled"] = true;
      return true;
  },
  ```

- [x] **Preference ordering owner: `src/renderer/api/git.ts`.** Move the existing ordered preference push from `settings-effects.ts` into the existing `git` API as a typed preference-publish operation, reusing `api.gitSetBinaryPreference`, `clearRepoCache()` and the existing promise queue. `settings-effects.ts` continues to watch and apply immediately, calling that operation with `normalizeGitBinaryPreference` and logging errors with `errMessage`. Make `git.probe()` await the latest queued push before `api.gitProbe()`; a failed push must reject the corresponding probe instead of displaying an old preference as current, while the queue must recover so a later push can succeed. Capture the relevant promise synchronously; a later change cancels the old model result. Retain ordered pushes and cache clearing only after success. This is renderer coordination through existing typed RPC, not a new protocol, main endpoint, import-zone workaround, or wrapper module. Preserve no-Git-activity behavior while disabled; preference publication itself does not spawn Git.
- [x] **Section owner: `src/renderer/editors/settings/sections/GitIntegrationSection.ts`.** Move the existing three Git classes out of `SettingsSections.ts`, with direct static `git` import (no new `await import()` or cycle workaround), and update `src/renderer/editors/settings/SettingsView.ts`. Extend `GitIntegrationState.probe` to `GitProbeResult | null`; extend model props and `createDepsGate` to both `gitEnabled` and normalized binary preference. Watch both settings, update both props together, cancel prior request on either change and disposal, clear old status while pending, and only apply the latest result. Disabled means no probe and no status; keep the selector usable while disabled. Handle a rejected preference push or probe as a generic probe failure, never as a system-PATH diagnosis. Reuse `createComponentModelDriver`, `settings.watch` and the existing cancellation/lifecycle pattern.
- [x] Add a labeled `ChoiceField` for `git.binary` in that section, using `appSettingsStore`, `settingOptions("git.binary")`, and translated labels at mount: `auto` → Automatic, `system` → System git, `bundled` → Bundled git. Supply an accessible label and retain keyboard support via UIKit. Update `SubtreeSwap` identity for **all displayed fields** (`installed`, source, version, path, reason, fallbackReason, systemVersion), so a changed path or reason rerenders even when version is the same. Render a complete translated source-specific message with version and full path on success; render the translated reported reason on failure. For auto fallback show a complete translated message specific to `fallbackReason`, including `systemVersion` for `system-too-old`, both when the bundle succeeds and when both fail; use separate wording when both fail so it never claims the bundle is in use. Handle absent optional DTO fields safely without displaying `undefined`; use a generic failure when no reason exists. Avoid concatenating translated sentence fragments. `DotView` uses `success` for every installed result, including bundled fallback; use `neutral` for unavailable results, as the existing view does. Pending or disabled has no dot. A missing system Git with successful bundled fallback is normal information, e.g. “No system git found; using the bundled git.” It must not receive a warning or error dot. Example shape:

  ```ts
  // Before: settings watcher starts a probe with only gitEnabled.
  driver.update({ gitEnabled: settings.get("git.enabled") });
  // After: each watcher supplies the same complete snapshot.
  driver.update({ gitEnabled: settings.get("git.enabled"), gitBinary: settings.get("git.binary") });
  ```

- [x] **Catalog owners: `src/shared/i18n/en/settings.ts` and `src/shared/i18n/en/git.ts`.** Follow `doc/standards/localization.md`: flat area keys, complete messages with placeholders, `t()` at rendering, no translated sentence fragments. Replace `settings.gitDetected` with `settings.gitInUseSystem` (“System git {version} — {path}”) and `settings.gitInUseBundled` (“Bundled git {version} — {path}”); remove the unused old key. Change `settings.gitNotFound` to a generic probe error, `settings.gitHelp` to explain shipped Git and default, and `git.historyUnavailable` to direct users to Git Integration Settings without requiring installation/PATH. Add `settings.gitBinaryLabel`, `settings.gitBinaryAuto`, `settings.gitBinarySystem`, `settings.gitBinaryBundled`, `settings.gitReasonSystemNotFound`, `settings.gitReasonSystemTooOld` (with version), `settings.gitReasonBundledMissing`, `settings.gitReasonProbeFailed`, `settings.gitFallbackSystemNotFound`, `settings.gitFallbackSystemTooOld` (with version), and `settings.gitFallbackProbeFailed`. The three fallback keys are complete sentences saying the bundled Git is in use; `gitFallbackSystemNotFound` uses the informational wording above. When both fail, display the appropriate complete system reason separately from the bundle reason. Map every `GitProbeReason` explicitly and use generic failure for missing optional details. Do not translate packs in this task; epic close updates all packs and runs `npm run i18n:check`.
- [x] **Agent-facing settings description owner: `src/renderer/editors/settings/settings-catalog.ts`.** Correct the `git.enabled` purpose to describe enabled-by-default integration and bundled availability; add a `git.binary` row describing the three selection policies and system minimum. This catalog is English agent-facing data; use the existing row convention rather than UI translations. No AI-vision descriptor or git-tree model change is indicated by the inventory.
- [x] Run `npm run typecheck` and `npm run lint` after implementation. No unit tests or test harnesses.
- [ ] Manually verify that a profile file containing `git.enabled: false` without `git.binary` comes up enabled once and retains a later false. In the running dev app verify Settings shows source, version and path for `auto`, `system`, and `bundled`, and changing the selector re-probes. Restore the profile afterwards. Theme coverage, multi-window convergence, RPC failure injection and controlled missing/old-system environments are not required or verified in this task.

## Concerns

- Historical saved false values are ambiguous. EPIC-225 deliberately enables pre-bundle profiles even if a user had turned Git off after enabling it; a subsequent opt-out sticks once the migration save has written `git.binary`.
- Existing in-flight Git operations retain their selected binary, and open Git views may need their usual refresh. Locator detection is cached until preference changes or restart; the settings re-probe does not itself invalidate unchanged detection.
- Multiple windows share main's preference but each has its own settings watcher/queue; convergence is not verified in this task. The status describes working-copy selection, not the always-bundled future catalog role.
- This plan adds no protocol, board rule, bridge change, import-zone exception, async-import workaround, or growth in a roadmap §2.3 god file. Rules belong to the schema, existing Git API/effect queue, existing section model and catalog; existing field and UI helpers supply presentation.

## Acceptance Criteria

- [ ] Absent `git.enabled` defaults true; a pre-bundle false with no `git.binary` migrates to true and a migration-triggered save records `git.binary`; a subsequent saved false remains false across restart.
- [ ] Settings offers all three binary choices and accurately shows selected source, version and path, or the reported failure reason; auto fallback and old system version are explained when present, with a success dot for bundled fallback and informational missing-system text.
- [ ] Startup, live changes, external edits, rapid changes and failure/recovery cannot leave a stale or incorrectly attributed probe displayed; disabled integration does not probe.
- [ ] English UI and agent-facing guidance no longer claims Git must be installed or on PATH; all listed guide corrections and translation work remain deferred to epic close.
- [ ] Typecheck, lint and relevant manual checks pass; no unit tests, harnesses, implementation changes or commits are part of creating this document.

## Files that need no changes

`src/main/git-binary.ts`, `src/main/git-service.ts`, `src/ipc/git-ipc.ts`, `src/ipc/contracts/git.ts`, `src/ipc/main/git-handlers.ts`: existing locator, DTO and RPC suffice. `src/renderer/components/git-tree/`, `src/renderer/scripting/`, `assets/agent/` (absent), `assets/guides/`, `assets/languages/`, packaging, `doc/active-work.md`, and `doc/epics/EPIC-225.md` require no changes in this task. No UIKit primitive or theme color is expected to change.

## Files Changed

| Path | Planned change |
|---|---|
| `src/renderer/api/settings-schema.ts` | Default, comment and one-time pre-bundle migration. |
| `src/renderer/api/git.ts` | Ordered preference publication and probe barrier. |
| `src/renderer/api/settings-effects.ts` | Delegate existing preference effect to Git API. |
| `src/renderer/editors/settings/sections/SettingsSections.ts` | Move existing Git section out. |
| `src/renderer/editors/settings/sections/GitIntegrationSection.ts` | Existing Git section/model relocated and extended. |
| `src/renderer/editors/settings/SettingsView.ts` | Import relocated section. |
| `src/renderer/editors/settings/settings-catalog.ts` | Correct agent-facing descriptions and add binary row. |
| `src/shared/i18n/en/settings.ts` | Status, reason, selector and help messages. |
| `src/shared/i18n/en/git.ts` | Correct history unavailable guidance. |
| `doc/tasks/US-2291-git-on-by-default/README.md` | This investigation and plan. |

## Verification (2026-12-06, reviewer)

- `npm run typecheck` and `npm run lint` pass.
- Live, in the running dev Persephone (read through MCP, the section's text only): the Git Integration section shows the
  new help text, the "Git for working copies" selector and "System git 2.55.0 — <path>" in `auto`. Setting `git.binary`
  to `bundled` re-probed to "Bundled git 2.56.1 — <repo>\.cache\dugite-git\win32-x64\cmd\git.exe", `system` back to
  system git 2.55.0, and `auto` again to system git; the setting was left at `auto`.
- The migration was verified by reading only (no old-format profile was loaded); the fallback and failure lines were
  not shown live (this machine has a recent system git).

