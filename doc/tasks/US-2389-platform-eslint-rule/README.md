# US-2389: ESLint platform rule covers `isLinux` / `isWindows`

**Epic:** [EPIC-246: Per-concern platform backends](../../epics/EPIC-246.md)
**Finding:** PLT-1 ([area report 07](../../reviews/refactoring-2026-12/07-platform-shell.md), last refactor bullet),
guardrail 12 of the [2026-12 review](../../reviews/refactoring-review-2026-12.md) §6.
**Depends on:** US-2383 (`src/shared/platform-backend.ts`), US-2384..US-2388 (they remove the uses this task would
otherwise have to allowlist). This task is last in the epic.

## Goal

Make `platform-check/no-scattered-platform-checks` fail on any `isLinux` / `isWindows` / `isMac` reference (imported
from `src/shared/platform.ts`, aliases included) outside the platform modules and backend files, and give every remaining
use, including every existing `process.platform` use, a stated reason in a shrinking allowlist. Replace the one
rule that many files re-spell (`isWindows ? p.replace(/\\/g, "/") : p`) with one named helper.

## Background

### The current rule (`eslint.config.mjs:278-335`)

- `existingPlatformChecks` is `{ file: number }`: 11 files, no reasons. `platformCheckPlugin` has one rule that, for
  files under `src/`, skips `src/shared/platform.ts` and `src/shared/platform-features.ts`, then counts
  `process.platform` / `globalThis.process.platform` member reads and `os.platform()` calls. Occurrences beyond the file's
  budget are errors (message `scattered`). `isLinux` / `isWindows` are invisible to it, which is why the branching moved
  there (PLT-1: "satisfied by renaming the check").
- Enabled by the block `files: ["src/**/*.ts", "src/**/*.tsx"]` → `"platform-check/no-scattered-platform-checks": "error"`
  (`eslint.config.mjs:839-844`). `scripts/` is not matched.
- Two entries are already stale: `src/main/test-mode/controller.ts: 1` (no `process.platform` in it any more) and
  `src/test-host/launcher.ts: 1` (it now uses `isWindows` / `isLinux`, 2 uses).

### Evidence base

Counts below come from a scan of the working tree (every non-import line, all `\b(isLinux|isWindows|isMac)\b` plus
`process.platform` / `os.platform()` matches, exempt files skipped), then adjusted by the plans of US-2386 and US-2388.
**Other EPIC-246 tasks were still being implemented while this was investigated: re-run the scan (Implementation plan,
step 1) before editing the allowlist; the lint run in step 6 is the final authority.** At investigation time the scan found 103 uses in 54 non-exempt files. The
adjustments:

- US-2386 (tray) removes the `isLinux` / `process.platform !== "darwin"` uses in `src/main/open-windows.ts` and the tray
  files. In the working tree `open-windows.ts` is already at 0 and the tray service files are `-linux.ts` / `-windows.ts`
  backends (exempt). Counted as gone.
- US-2388 (file access) removes both uses in `src/main/file-system-access-policy.ts` (`isWindows` / `isLinux` dispatch)
  and its `isLinux` / `isWindows` / `app` imports. Counted as gone.
- US-2387 (clipboard store) adds no platform use. `src/main/clip-service*.ts` already follows the backend shape.

### Existing platform modules (exempt by name today)

`-linux.ts` / `-windows.ts` backends present now: `src/main/board-shortcut-{linux,windows}.ts`,
`browser-registration-{linux,windows}.ts`, `clip-service-{linux,windows}.ts`, `command-line-linux.ts`,
`desktop-awareness-linux.ts`, `external-executable-{linux,windows}.ts`, `file-system-access-policy-linux.ts` (US-2388
adds `-windows`), `os-drag-service-linux.ts`, `terminal-launcher-{linux,windows}.ts`, `tray-service-{linux,windows}.ts`,
`module-service/process-environment-{linux,windows}.ts`, `test-mode/board-process-sandbox-{linux,windows}.ts`,
`test-mode/runner-windows.ts`.

Older prefix-named platform modules: `src/main/linux-desktop-entry.ts`, `src/main/linux-executable-lookup.ts`,
`src/main/windows-env.ts`, `src/main/windows-sso.ts`, `src/renderer/editors/board/linux-board-shortcut-options.ts`.
(`windows-env.ts:33` and `windows-sso.ts:54` read `process.platform`; they are platform modules and leave the allowlist.)

**Name collision:** `src/main/open-windows.ts` (the window registry) ends in `-windows.ts` but is not a backend. The name
rule must not exempt it. The rule excludes it explicitly.

### Import zones decide where a shared helper can live

`eslint.config.mjs` zones: `shared/` imports only `shared/` and `ipc/`; `theme/` imports only `shared/platform.ts`;
`core/` imports `core/` and `shared/`. `src/shared/platform.ts` has no imports and is loadable by Node 24 type stripping
(comment at its top), is importable from main, renderer, theme and shared, and is already exempt. A path-separator helper
there is reachable by every current site. `src/renderer/core/utils/file-path.ts` is renderer-only; `src/main/utils.ts`
is main-only; `src/shared/path-containment.ts` has the comparison keys (`hrefCompareKey`, `resolvedPathCompareKey`) that
use the same idiom, and imports `platform.ts` already.

### Decisions on scope

| Area | In or out | Reason |
|------|-----------|--------|
| `src/main`, `src/renderer`, `src/shared`, `src/ipc` | In | The rule already covers all of `src/`. |
| `src/terminal-host`, `src/test-host` | **In**, with allowlist entries | They are separate Node processes, but they are source files under `src/**` and already import `shared/platform.ts`; the existing rule already listed `src/test-host/launcher.ts`. They cannot use the main-process backends (`selectPlatformBackend` pulls the feature table and `codedError`; the host processes start without Electron). A stated reason per file is the honest shape. `terminal-host` is itself the PTY platform layer. |
| `scripts/*.mjs` | **Out** | Build and dev scripts run on the developer or CI machine, not in the product; the rule's `src/` prefix check and the ESLint `files` glob already leave them out. They branch on the host OS to choose download targets (`fetch-git.mjs`) and tool paths (`dev-mneme-model.mjs`), which is build-host logic, not a product backend concern. Unchanged. |
| `platform` / `supportedPlatform` exports | Not tracked | They are data (backend slot key, version-service name, settings map key), not predicates. `src/shared/keymap.ts` uses `supportedPlatform === "darwin" && isMac`; its `isMac` reference is counted. If a future file branches on `platform ===`, review catches it; adding the names now would only force entries for `version-service.ts` and `default-browser-descriptor.ts`, which only read the value as a key. |

## Design

### The rule

One combined budget per file (process.platform / `os.platform()` reads **plus** `isLinux` / `isWindows` / `isMac`
references). Two counts per file would double the table with no benefit: the reason is about why the file branches on the
platform at all, not which spelling it uses.

Detection of the identity names, in `create(context)`:

1. `ImportDeclaration` whose `source.value` matches `/(^|\/)platform$/` (the only module that exports them; all current
   importers use `../shared/platform`, `../../shared/platform` or `./platform`). For each `ImportSpecifier` whose
   *imported* name is one of the three (so `import { isLinux as linux }` is caught by `imported.name`, not the local
   name), take `context.sourceCode.getDeclaredVariables(specifier)` and count every `reference.identifier`. The import
   line itself is not counted. For `ImportNamespaceSpecifier` (`import * as p`), count references whose parent is a
   non-computed `MemberExpression` with property one of the three names.
2. `ExportNamedDeclaration` with a `source` matching the same pattern and a specifier whose `local.name` is one of the
   three (a re-export would launder the check). Counted as one use at the specifier.
3. The existing `process.platform` / `os.platform()` handlers stay.

Budget semantics are unchanged: uses up to `max` are free, each beyond `max` is reported with `messageId: "scattered"`.
New: a `Program:exit` report with `messageId: "unused"` when the file has an entry and fewer uses than `max`, so the
allowlist can only shrink (stale entries, such as `test-mode/controller.ts` today, fail lint).

Exempt (rule returns `{}`): `src/shared/platform.ts`, `src/shared/platform-features.ts`,
`src/shared/platform-backend.ts`, any file whose basename matches `/-(linux|windows)\.ts$/` or `/^(linux|windows)-.+\.ts$/`
in `src/`, except `src/main/open-windows.ts`. Exempt files with an allowlist entry are a config error (checked while
building the table).

Message: `scattered`: "Platform branches live in backends (src/shared/platform-backend.ts) or the feature table; a
remaining check needs an allowlist entry with a reason in eslint.config.mjs (platformChecks)."

### A named rule for forward-slash paths

`isWindows ? p.replace(/\\/g, "/") : p` appears 19 times in 14 files (4 in `FileTreeProvider.ts`). All 19 do the same
thing: turn native Windows separators into `/`, leave POSIX paths untouched (a backslash is a legal POSIX file name
character). No such helper exists: `file-path.ts`, `src/main/utils.ts` and `path-containment.ts` all inline it (the last
two as `hrefCompareKey` / `resolvedPathCompareKey` bodies). It lives in `src/shared/platform.ts` next to
`pathsAreCaseInsensitive`, the existing "path identity" rule, because that is the only module every site may import
(theme/core/shared zones) and it is already exempt:

```ts
/** Native Windows paths use "\\"; the rest of the code stores and compares "/". POSIX paths keep "\\" (a legal name character). */
export function toForwardSlashPath(nativePath: string): string {
    return isWindows ? nativePath.replace(/\\/g, "/") : nativePath;
}
```

## Implementation plan

### 1. Fresh scan (before editing)

- [x] Re-run the count from the working tree (the same match rule as above: non-import lines, `isLinux|isWindows|isMac`
  and `process.platform` / `os.platform()`, skipping exempt files). Compare with the allowlist table below; if US-2386 /
  US-2388 / US-2387 left a different count, the table follows the code, not this document. Typical differences: tray or
  `open-windows.ts` residue, `file-system-access-policy.ts` still present. US-2388 (the BRW-6 containment engine) may
  have changed `src/shared/path-containment.ts` and `src/main/board-file-access.ts`: re-check the step 3 rows and the
  `board-file-access.ts` entry against the code as it is now.

### 2. Helper: `src/shared/platform.ts`

- [x] Add `toForwardSlashPath` (snippet above) after `pathsAreCaseInsensitive`. No other change.

### 3. Replace the forward-slash idiom (identical behaviour at every site)

Import `toForwardSlashPath` from the site's existing `platform` import path; drop `isWindows` from the import when it was
its only use there (`path-containment.ts` keeps `pathsAreCaseInsensitive`, `mime-types.ts` loses the import).

| File : line | Before | After |
|-------------|--------|-------|
| `src/main/app-asset-protocol.ts:38` | `isWindows ? relativePath.replace(/\\/g, "/") : relativePath` | `toForwardSlashPath(relativePath)` |
| `src/main/search-worker.ts:269` | `isWindows ? relativePath.replace(/\\/g, "/") : relativePath` | `toForwardSlashPath(relativePath)` |
| `src/main/tor-service.ts:413` | `` `DataDirectory ${isWindows ? dataDir.replace(/\\/g, "/") : dataDir}` `` | `` `DataDirectory ${toForwardSlashPath(dataDir)}` `` |
| `src/shared/path-containment.ts:7` | `isWindows ? href.replace(/\\/g, "/") : href` | `toForwardSlashPath(href)` |
| `src/shared/path-containment.ts:13` | `isWindows ? resolvedPath.replace(/\\/g, "/") : resolvedPath` | `toForwardSlashPath(resolvedPath)` |
| `src/shared/mime-types.ts:66` | `isWindows \|\| isUrl ? inputPath.replace(/\\/g, "/") : inputPath` | `isUrl ? inputPath.replace(/\\/g, "/") : toForwardSlashPath(inputPath)` |
| `src/renderer/api/library-service.ts:190` | `isWindows ? nativeRelativePath.replace(/\\/g, "/") : nativeRelativePath` | `toForwardSlashPath(nativeRelativePath)` |
| `src/renderer/api/ts-project-files.ts:51` | `isWindows ? relativePath.replace(/\\/g, "/") : relativePath` | `toForwardSlashPath(relativePath)` |
| `src/renderer/api/ts-project-files.ts:140` | `isWindows ? nativeResolved.replace(/\\/g, "/") : nativeResolved` | `toForwardSlashPath(nativeResolved)` |
| `src/renderer/api/ts-project-registry.ts:65` | `isWindows ? nativeOutDir.replace(/\\/g, "/") : nativeOutDir` | `toForwardSlashPath(nativeOutDir)` |
| `src/renderer/core/utils/file-path.ts:158` (`isAsarPath`) | `isWindows ? filePath.replace(/\\/g, "/") : filePath` | `toForwardSlashPath(filePath)` |
| `src/renderer/content/tree-providers/FileTreeProvider.ts:178,179` | `isWindows ? dirPath.replace(/\\/g, "/") : dirPath` / `isWindows ? this.sourceUrl.replace(...) : this.sourceUrl` | `toForwardSlashPath(dirPath)` / `toForwardSlashPath(this.sourceUrl)` |
| `src/renderer/content/tree-providers/FileTreeProvider.ts:285,286` | `(isWindows ? this.rootPath.replace(/\\/g, "/") : this.rootPath).replace(/\/+$/, "")` (and `category`) | `toForwardSlashPath(this.rootPath).replace(/\/+$/, "")` (and `category`) |
| `src/renderer/editors/category/FolderViewModeService.ts:67` | `const normalized = isWindows ? p.replace(/\\/g, "/") : p;` | `const normalized = toForwardSlashPath(p);` |
| `src/renderer/editors/file-diff/FileDiffEditor.ts:97` | `return isWindows ? relativePath.replace(/\\/g, "/") : relativePath;` | `return toForwardSlashPath(relativePath);` |
| `src/renderer/editors/git-tree/GitTreeEditorModel.ts:511` | `p && (isWindows ? p.replace(/\\/g, "/") : p)` | `p && toForwardSlashPath(p)` (keeps the null/empty pass-through) |
| `src/renderer/editors/shared/monaco-project-intellisense.ts:68` | `monaco.Uri.file(isWindows ? filePath.replace(/\\/g, "/") : filePath)` | `monaco.Uri.file(toForwardSlashPath(filePath))` |

Not replaced on purpose (different behaviour, stay allowlisted): `path-watch-service.ts:127-136,651` (separator class in
regexes, trailing-separator trimming, `\\?\` prefix), `file-path.ts:175,193` (`path.basename` vs `path.posix.basename` for
archive inner paths), `board-file-masks.ts:11` and `language-icon-resolver.ts:200` (a backslash counts as a separator
only on Windows; two files, a different predicate).

### 4. The rule: `eslint.config.mjs`

Replace lines 278-335 (the baseline and the plugin). Replacement:

```js
// Platform checks outside platform modules and backends (guardrail 12). Platform branches live in backends
// (src/shared/platform-backend.ts) or the feature table. Each entry is a stated exception: `max` counts
// process.platform / os.platform() reads plus isLinux / isWindows / isMac references in that file, and `reason` says why
// the file branches on the platform. Lower `max` as uses go away; a budget larger than the real count fails lint.
const platformChecks = {
    // ... table from "Allowlist table" below, one `"path": { max: N, reason: "..." }` per file ...
};
for (const [file, entry] of Object.entries(platformChecks)) {
    if (!entry.reason?.trim() || !(entry.max > 0)) throw new Error(`platformChecks["${file}"] needs max > 0 and a reason`);
}

const platformIdentityNames = new Set(["isLinux", "isWindows", "isMac"]);
const platformModuleSource = /(^|\/)platform$/;
const platformExemptFiles = new Set([
    "src/shared/platform.ts", "src/shared/platform-features.ts", "src/shared/platform-backend.ts",
]);

// Backends (`*-linux.ts`, `*-windows.ts`) and older platform modules (`linux-*.ts`, `windows-*.ts`). `open-windows.ts` is
// the window registry, not a backend.
function isPlatformModule(filePath) {
    if (platformExemptFiles.has(filePath)) return true;
    if (filePath === "src/main/open-windows.ts") return false;
    const name = filePath.slice(filePath.lastIndexOf("/") + 1);
    return /-(linux|windows)\.ts$/.test(name) || /^(linux|windows)-.+\.ts$/.test(name);
}

const platformCheckPlugin = {
    rules: {
        "no-scattered-platform-checks": {
            meta: {
                type: "problem",
                schema: [],
                messages: {
                    scattered: "Platform branches live in backends (src/shared/platform-backend.ts) or the feature table; a remaining check needs an allowlist entry with a reason (platformChecks in eslint.config.mjs).",
                    unused: "platformChecks allows {{max}} platform checks in this file but {{count}} remain; lower the entry (or delete it) in eslint.config.mjs.",
                },
            },
            create(context) {
                const normalizedFilename = context.filename.replace(/\\/g, "/");
                const srcIndex = normalizedFilename.lastIndexOf("/src/");
                const filePath = srcIndex >= 0 ? normalizedFilename.slice(srcIndex + 1) : normalizedFilename;
                if (!filePath.startsWith("src/")) return {};
                if (isPlatformModule(filePath)) return {};
                const maximum = platformChecks[filePath]?.max ?? 0;
                let occurrenceCount = 0;
                const countOccurrence = (node) => {
                    occurrenceCount += 1;
                    if (occurrenceCount > maximum) context.report({ node, messageId: "scattered" });
                };
                const importedName = (specifier) => specifier.imported?.name ?? specifier.imported?.value;
                return {
                    ImportDeclaration(node) {
                        if (!platformModuleSource.test(node.source.value)) return;
                        for (const specifier of node.specifiers) {
                            if (specifier.type === "ImportSpecifier" && platformIdentityNames.has(importedName(specifier))) {
                                for (const variable of context.sourceCode.getDeclaredVariables(specifier)) {
                                    for (const reference of variable.references) countOccurrence(reference.identifier);
                                }
                            } else if (specifier.type === "ImportNamespaceSpecifier") {
                                for (const variable of context.sourceCode.getDeclaredVariables(specifier)) {
                                    for (const reference of variable.references) {
                                        const parent = reference.identifier.parent;
                                        if (parent?.type === "MemberExpression" && !parent.computed
                                            && platformIdentityNames.has(parent.property.name)) countOccurrence(parent);
                                    }
                                }
                            }
                        }
                    },
                    ExportNamedDeclaration(node) {
                        if (!node.source || !platformModuleSource.test(node.source.value)) return;
                        for (const specifier of node.specifiers) {
                            if (platformIdentityNames.has(specifier.local.name)) countOccurrence(specifier);
                        }
                    },
                    MemberExpression(node) { /* unchanged: process.platform / globalThis.process.platform */ },
                    CallExpression(node) { /* unchanged: os.platform() */ },
                    "Program:exit"(node) {
                        const entry = platformChecks[filePath];
                        if (entry && occurrenceCount < entry.max) {
                            context.report({ node, loc: { line: 1, column: 0 }, messageId: "unused", data: { max: entry.max, count: occurrenceCount } });
                        }
                    },
                };
            },
        },
    },
};
```

(The two `unchanged` handlers keep the current bodies, lines 314-330 of the present file.)
The `{ node, loc }` report on `Program:exit`: pass `loc` only (drop `node`) if the ESLint version used in the repo rejects
both.

Config block `files: ["src/**/*.ts", "src/**/*.tsx"]` at `eslint.config.mjs:839-844` stays as is.

### Allowlist table

Single combined count per file. Counts follow the code scan adjusted by the US-2386 / US-2388 plans and by step 3. Every
reason below was checked by reading the site.

**Path separators, case and name semantics** (Windows paths are different strings, not a different feature):

| File | Count | Reason |
|------|-------|--------|
| `src/main/path-watch-service.ts` | 4 | Separator class in the archive-boundary regex, trailing-separator trimming, `\\?\` device-prefix refusal and the trailing-separator folder test differ between Windows (`\` and `/`) and POSIX (`/` only). |
| `src/renderer/core/utils/file-path.ts` | 2 | Archive inner paths: Windows uses `path.basename` / `path.extname` (both separators), POSIX uses `path.posix` (backslash is a name character). |
| `src/renderer/content/tree-providers/FileTreeProvider.ts` | 1 | Windows reserved device names, forbidden characters and trailing dot or space in new file names. |
| `src/renderer/content/link-utils.ts` | 2 | `file:///C:/...` strips 8 characters on Windows and 7 on POSIX (leading slash kept); a leading `/` is a plausible local path only off Windows. |
| `src/renderer/api/boards/board-file-masks.ts` | 1 | A backslash separates path parts only on Windows. |
| `src/renderer/components/icons/language-icon-resolver.ts` | 1 | Same as above, for icon lookup by file name. |
| `src/renderer/components/tree-provider/tree-drop-os-source.ts` | 1 | OS drop root: Windows drive (`C:\`) or UNC share, `/` on POSIX. |
| `src/renderer/core/utils/text-encoding.ts` | 1 | Last-resort codec: `windows-1251` on Windows, locale-derived elsewhere. |

**Windows-only native API** (nothing to branch to on Linux; a backend would hold one real and one empty method):

| File | Count | Reason |
|------|-------|--------|
| `src/main.ts` | 1 | `app.setAppUserModelId` (taskbar grouping) exists on Windows only. |
| `src/main/open-window.ts` | 2 | `BrowserWindow.setAppDetails` (taskbar relaunch command and name for board windows) is a Windows-only Electron API. |
| `src/main/download-service.ts` | 1 | Mark-of-the-Web (`Zone.Identifier` stream) is an NTFS feature. |
| `src/main/virtual-desktop-manager.ts` | 2 | Windows virtual-desktop COM API; the class throws elsewhere. |
| `src/main/native-dialog-tracker.ts` | 3 | Dialog title and cancellation go through the Windows helper process and `HWND`; other platforms report kind only. |
| `src/main/mcp/ai-vision/main-root.ts` | 3 | Member descriptions for the native-dialog API state what works on this platform (Windows-only title and cancel). |
| `src/main/module-service/record.ts` | 1 | `taskkill /T` for the child tree is needed on Windows only; POSIX kills the process group. |
| `src/main/board-file-access.ts` | 4 | `normalizeWindowsComponents` (trailing dots and spaces, 8.3 names) before `realpath`; POSIX uses `path.normalize`. Uses `process.platform`, not the identity constants, by history. |
| `src/main/command-runner.ts` | 3 | `taskkill` tree kill and `detached` spawn mode on Windows vs POSIX process groups; Linux direct-command parsing when `shell: false`. |

**Process, IPC and session model** (different OS mechanism for the same job; the selection is already between two
existing modules or two mechanisms inside one small file):

| File | Count | Reason |
|------|-------|--------|
| `src/main/pipe-server.ts` | 3 | Named pipe (`\\.\pipe\...`) on Windows, Unix socket with stale-file cleanup on Linux. |
| `src/main/os-drag-service.ts` | 3 | Windows drags through Electron `files`; Linux delegates to `os-drag-service-linux.ts`; other platforms do nothing. |
| `src/main/desktop-awareness.ts` | 1 | Electron `powerMonitor` lock events are not delivered on Linux; the Linux watcher (`desktop-awareness-linux.ts`) is started instead. |
| `src/main/module-service/process-environment.ts` | 1 | Selects the Linux or Windows environment-key table, both already in `-linux.ts` / `-windows.ts` files. |
| `src/main/test-mode/board-process-sandbox.ts` | 2 | Selects `board-process-sandbox-windows.ts` or `-linux.ts`. |
| `src/main/board-process-environment.ts` | 1 | Board data root is `%LOCALAPPDATA%\Persephone\board-data` on Windows (existing installs) and `userData/board-data` on Linux. |
| `src/main/window-platform-policy.ts` | 3 | The policy table itself: Linux compositors restrict window positioning and ready-to-show. |
| `src/main/main-setup.ts` | 1 | `window-all-closed` quits except on macOS (Electron convention). |
| `src/main/git-binary.ts` | 11 | One owner of the bundled Git layout: `cmd/git.exe` + MSYS `ucrt64` PATH on Windows, `bin/git` and `GIT_CONFIG_SYSTEM` / `GIT_TEMPLATE_DIR` environment on Linux, `x64` win32 or linux bundles only. |
| `src/renderer/components/tree-provider/os-clipboard.ts` | 2 | Linux re-reads clipboard file paths because the clipboard file-copy flag has no effect there. |
| `src/renderer/api/external-executable-settings.ts` | 1 | The renderer's platform-keyed text table for the Tor, VLC and terminal settings (`platformKey`), the one ternary for them (US-2385). |
| `src/renderer/editors/board/board-shortcut.ts` | 1 | Linux uses a custom save dialog (`linux-board-shortcut-options.ts`) because `.desktop` files need a name and location choice; Windows uses the native save dialog. |
| `src/renderer/editors/browser/BrowserEditor.ts` | 1 | Windows needs a configured `tor.exe` (existence check); Linux resolves Tor from PATH. |

**Presentation and key labels:**

| File | Count | Reason |
|------|-------|--------|
| `src/renderer/theme/p-vars.ts` | 4 | Font stacks per OS (Consolas / Segoe UI vs Ubuntu Mono / DejaVu). `theme/` may import only `shared/platform.ts`, so no backend. |
| `src/shared/keymap.ts` | 1 | `primaryModifier` label: `Cmd` on macOS, `Ctrl` elsewhere. |

**Separate processes** (cannot load main-process backends):

| File | Count | Reason |
|------|-------|--------|
| `src/terminal-host/session-kill.ts` | 2 | Windows `pty.kill()` vs Linux process-group signals. |
| `src/terminal-host/session-launch.ts` | 2 | Absolute-path test (`path.win32` vs `path`) and the POSIX executable-bit check for the selected shell. |
| `src/terminal-host/shells.ts` | 2 | `PATHEXT` executable extensions and the Windows shell list. |
| `src/test-host/launcher.ts` | 2 | `taskkill` tree kill on Windows; Linux removes `CHROME_DESKTOP` from the app environment (US-2203). |
| `src/test-host/file-hooks.ts` | 1 | Windows-only test requirements are skipped off Windows (`automaticRequirementReason`). |

Total after this task: 37 files, 78 uses (down from 103 in 54 files; 19 removed by the helper, 2 by US-2388; the fresh scan matched this table exactly and lint confirms every budget).
Entries removed from the old `existingPlatformChecks`: `src/main/open-windows.ts` (US-2386),
`src/main/test-mode/controller.ts` (stale), `src/main/windows-env.ts` and `src/main/windows-sso.ts` (platform modules,
now exempt). Entry changed: `src/test-host/launcher.ts` from 1 to 2.
Entries `board-file-access.ts`, `command-runner.ts`, `download-service.ts`, `main-setup.ts`, `module-service/record.ts`
and `virtual-desktop-manager.ts` keep their `process.platform` spelling; they are not rewritten to the identity names
(no behaviour reason, and a mass rewrite is exactly the "renaming the check" this task ends).

### 5. Documentation pointers (the `/document` step lists these; do not edit now)

`doc/standards/coding-style.md:13` and `doc/architecture/overview.md:63` currently say the rule restricts
`process.platform`; they must state the new rule, the allowlist shape (`{ max, reason }`) and the helper. Keep
`doc/architecture/key-files.md:22` (path unchanged) and add the `toForwardSlashPath` row for `src/shared/platform.ts`.

### 6. Verification (no unit tests; this project does not add them)

- [x] `npm run lint` passes with the final table. Also `npm run typecheck`.
- [x] Negative check 1: in a throwaway edit, add `import { isLinux } from "../shared/platform"; export const probe = isLinux;`
  to `src/main/tray-service.ts` (not allowlisted). Lint must report `scattered`. Revert.
- [x] Negative check 2: alias. In the same file use `import { isWindows as windows } from "../shared/platform"; export const probe = windows;`.
  Lint must report `scattered`. Revert.
- [x] Negative check 3: raise nothing, lower nothing; instead set one entry's `max` one above the real count (for example
  `src/main/pipe-server.ts: 4`). Lint must report `unused`. Revert.
- [x] Negative check 4: add `isLinux` use in `src/main/open-windows.ts` (the name-collision case). Lint must report
  `scattered`. Revert.
- [x] Positive check: `isLinux` in `src/main/tray-service-linux.ts` and in `src/renderer/editors/board/linux-board-shortcut-options.ts`
  produces no lint error.
- [ ] (user, manual) After the helper replacement (step 3), smoke-check on Windows: open a folder tree, a file diff, a TS project (path
  to Monaco URI) and a Tor browser page start (data directory line). Behaviour is byte-identical by construction; the
  forward-slash form on Windows is the only output of the helper.

## Concerns

1. **Counts moved under the investigation.** Resolved: step 1 re-scans, and the unused-budget check fails lint if a
   count is too high; too low fails as `scattered`. Lint is the final authority and no number here is relied on blindly.
2. **`open-windows.ts` ends in `-windows.ts`.** Resolved: explicit exclusion in `isPlatformModule`, covered by negative
   check 4.
3. **Re-export and namespace import bypass.** Resolved: both are counted (`ExportNamedDeclaration` with a platform
   source, `import * as p` with `p.isLinux`). Dynamic `import("...platform")` is not covered; the project forbids
   `await import()` for cycle dodging and no such import of the platform module exists. Not added.
4. **`platform` / `supportedPlatform` not tracked.** Resolved and stated under "Decisions on scope": they are data.
   Branching on them directly would be a review matter; the allowlist `reason` requirement targets predicates.
5. **One count or two.** Resolved: one combined count per file (the reason explains the file, not the spelling).
6. **Why not convert the `process.platform` entries to backends in this task.** Resolved: out of scope for an
   enforcement task. The backend tasks of the epic moved the feature-sized branches (clip, tray, desktop entry, external
   executables, terminal launcher, file access). What remains is mostly a single native call, a presentation value or a
   path-semantics expression where a backend would be an interface with one real method.
7. **`git-binary.ts` at 11 uses is the weakest entry.** Resolved: kept. It is one module that owns the bundled-Git
   layout and environment per OS; splitting into `git-binary-windows.ts` / `-linux.ts` would be a new backend task (a
   follow-up candidate for the review, not required for the guardrail). The reason in the table says so.
8. **Terminal and test hosts.** Resolved: in scope with entries (see Decisions on scope). They run without Electron
   and without the backend selection, so their branches are the honest case for an allowlist reason.
9. **Helper location versus the renderer/main `file-path` helpers.** Resolved: `src/shared/platform.ts` because the
   theme, core and shared zones and main can all import it and it is already the owner of `pathsAreCaseInsensitive`.
   `file-path.ts` (renderer) re-exports nothing; sites import the helper directly (direct imports over barrels).
10. **Behaviour identity of the replacement.** Resolved: each replaced site is the literal ternary
    `isWindows ? x.replace(/\\/g, "/") : x`; the helper is that ternary. `mime-types.ts` keeps its `isUrl` branch
    (URLs are normalized on every platform), `GitTreeEditorModel.ts` keeps the `p &&` guard outside the helper.
11. **`os-drag-service.ts` `!isWindows && !isLinux` counts as two uses.** Resolved: kept as 3 total; simplifying it
    would change a guard written for platform support, which the feature table (US-2383) already expresses elsewhere.
12. **No `window.persephone` change.** No `BOARD_BRIDGE_VERSION` bump. No catalog message added (lint messages are
    developer-facing); no translation work.
13. **ESLint `Program:exit` report API.** Resolved: ESLint 9 flat config supports `loc`-only reports; fallback stated in
    step 4.

## Acceptance criteria

- [x] The rule reports any `isLinux` / `isWindows` / `isMac` reference (including aliased imports, namespace member access
  and re-exports from `shared/platform`) in `src/` outside the exempt files and the allowlist budget.
- [x] Exempt: `src/shared/platform.ts`, `platform-features.ts`, `platform-backend.ts`, `-linux.ts` / `-windows.ts`
  backends, `linux-*.ts` / `windows-*.ts` platform modules; `src/main/open-windows.ts` is not exempt.
- [x] `platformChecks` entries are `{ max, reason }`; the config throws on an entry without a reason; every
  `existingPlatformChecks` entry was converted or removed; no stale entry remains (unused budget fails lint).
- [x] The message text points at backends, the feature table and the allowlist.
- [x] `toForwardSlashPath` exists in `src/shared/platform.ts` and the 19 sites in 14 files use it; no
  `isWindows ? ... .replace(/\\/g, "/")` remains in `src/` outside `platform.ts`.
- [x] `npm run lint` and `npm run typecheck` pass; the four negative checks fail as described and are reverted.
- [x] The allowlist table in `eslint.config.mjs` matches the table in this document (adjusted to the final counts).

## Files changed

| File | Change |
|------|--------|
| `eslint.config.mjs` | New `platformChecks` table with reasons, `isPlatformModule`, identity-name detection, stale-budget check, new message |
| `src/shared/platform.ts` | Add `toForwardSlashPath` |
| `src/main/app-asset-protocol.ts`, `src/main/search-worker.ts`, `src/main/tor-service.ts` | Use `toForwardSlashPath`; drop unused `isWindows` import |
| `src/shared/path-containment.ts`, `src/shared/mime-types.ts` | Use `toForwardSlashPath` |
| `src/renderer/api/library-service.ts`, `ts-project-files.ts`, `ts-project-registry.ts` | Use `toForwardSlashPath` |
| `src/renderer/core/utils/file-path.ts` | `isAsarPath` uses `toForwardSlashPath` (import kept for the two archive sites) |
| `src/renderer/content/tree-providers/FileTreeProvider.ts` | Four sites use `toForwardSlashPath` (import kept for reserved names) |
| `src/renderer/editors/category/FolderViewModeService.ts`, `file-diff/FileDiffEditor.ts`, `git-tree/GitTreeEditorModel.ts`, `shared/monaco-project-intellisense.ts` | Use `toForwardSlashPath`; drop unused `isWindows` import |
| `doc/standards/coding-style.md`, `doc/architecture/overview.md`, `doc/architecture/key-files.md` | `/document` step: new rule, allowlist shape, helper |

## Files that need no change

- `scripts/*.mjs` (build-host logic, outside the rule).
- Every backend and platform module (`*-linux.ts`, `*-windows.ts`, `linux-*.ts`, `windows-*.ts`) and
  `src/shared/platform-features.ts`, `src/shared/platform-backend.ts`.
- Allowlisted files in the table: they keep their branches (only the reason is recorded). That includes
  `path-watch-service.ts`, `git-binary.ts`, `pipe-server.ts`, `native-dialog-tracker.ts`, `p-vars.ts`, `keymap.ts`,
  `terminal-host/*`, `test-host/*`.
- `src/main/open-windows.ts`, `src/main/tray-*`, `src/main/file-system-access-policy*.ts`, clipboard store files
  (US-2386 / US-2387 / US-2388 own them; this task only verifies they carry no residue).
- `src/main/utils.ts`, `src/renderer/core/utils/file-path.ts` (beyond the one replacement), `BOARD_BRIDGE_VERSION`,
  settings and i18n catalogs, `assets/guides/` (no user-facing change; `npm run i18n:check` not affected).
