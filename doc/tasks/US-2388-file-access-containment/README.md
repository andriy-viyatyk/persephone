# US-2388: One file-access containment engine

**Epic:** [EPIC-246](../../epics/EPIC-246.md) (Per-concern platform backends). **Finding:** BRW-6 (area report
[04-browser.md](../../reviews/refactoring-2026-12/04-browser.md)). **Depends on:** US-2383 (`selectPlatformBackend` in
`src/shared/platform-backend.ts`; this plan assumes that API as written in the epic Design).

## Goal

The browser File System Access policy decides "is this picked path sensitive" with one containment engine in
`src/main/file-system-access-policy.ts`, built on `comparePathKey` and `isKeyInside` and resolving links on both sides
(the picked path and the protected folders). The Windows and Linux modules shrink to their root lists plus a
`precheck`.

## Background

### Today

- `src/main/file-system-access-policy.ts` (the dispatcher, 105 lines) hand-rolls the Windows engine: `comparable()`
  (`path.win32.resolve`, trailing-separator trim, `toLowerCase`), `isInside(child, parent)` (note the argument order:
  child first), `definedPaths`, `sensitiveFolders()` (Electron `app.getPath` and `process.env` reads), `isSensitive`,
  `candidatePaths`. It dispatches on `isWindows` / `isLinux` and repeats the `.lnk` / `.local` check in each branch.
  An unsupported platform falls into `else { return undefined; }`.
- `src/main/file-system-access-policy-linux.ts` (108 lines) has the same algorithm on the shared helpers:
  `sensitiveFolders()`, `protectedPathKeys()` (adds each protected folder's `realpath`), `candidatePaths()`,
  `isSensitive()` over `comparePathKey` / `isKeyInside`, plus the `rootLibraries()` cache.
- Divergence (BRW-6): Linux resolves the protected folders' own links; Windows compares them lexically only. A
  junctioned `AppData` or `ProgramData` therefore does not protect picks made through the junction's target path.
- Only caller: `requestFileSystemAccess` in `src/main/permission-policy-service.ts` (calls
  `fileSystemAccessToPrompt(details, origin)`; `undefined` means "deny without prompt"). Its signature does not change.

### Helpers reused (guardrail 4)

| Rule | Owner (existing, reused) |
|---|---|
| Comparison key of a native path: `path.resolve`, `\` to `/`, trailing `/` stripped, lower-cased on Windows | `comparePathKey` in `src/main/utils.ts` (over `resolvedPathCompareKey`, `src/shared/path-containment.ts`) |
| "child inside parent" on keys | `isKeyInside(parentKey, childKey)` in `src/shared/path-containment.ts` (parent first; equal counts as inside) |
| Backend choice by feature table | `selectPlatformBackend` (`src/shared/platform-backend.ts`, US-2383) and `getPlatformFeature` (`src/shared/platform-features.ts`) |

### New rules and their owner

| New rule | Owner |
|---|---|
| Containment decision (identity resolution of both sides, root refusal, block-all / block-self) | `src/main/file-system-access-policy.ts` (engine) |
| Blocked extensions (`.lnk`, `.local`), written once | same file |
| Root lists (Electron `app.getPath`, `process.env`, home folders, Linux system roots) and `precheck` | `file-system-access-policy-windows.ts` / `file-system-access-policy-linux.ts` |
| "Browser file access exists on this OS" | feature id `browser.fileSystemAccess` in `src/shared/platform-features.ts` |

### Key facts about the helpers (verified in code)

- `comparePathKey(p) = resolvedPathCompareKey(path.resolve(p))`. On Windows: `C:\` becomes `c:`, `C:\Users\U` becomes
  `c:/users/u`, `\\srv\sh\x` becomes `//srv/sh/x`. On Linux: `/` becomes `""` (empty), `/etc/` becomes `/etc`.
- `isKeyInside(parent, child)`: true when equal, or `child.startsWith(parent + "/")`. With `parent === ""` (Linux root)
  that is true for every absolute path, which is why the Linux code guards `folderKey !== ""`. With a Windows drive key
  `c:` it means "anything on drive C", which is correct.
- Argument order matters and the two old engines agree: "block-self" means the candidate equals the folder **or is an
  ancestor of it** (`isInside(folder, candidate)` on Windows; `isKeyInside(candidateKey, folderKey)` on Linux). A file
  or folder *inside* home is allowed. "Block-all" means equal, inside, or ancestor.
- `fs.realpathSync.native` returns the true-case path; the key lower-cases it on Windows.

## Implementation plan

### 1. Feature id (owner: the feature table)

- [x] `src/shared/platform-features.ts`: add the id and the table row.

```ts
// before
    | "browser.windowsSso"
// after
    | "browser.windowsSso"
    | "browser.fileSystemAccess"
```
```ts
    "browser.windowsSso": { win32: true, linux: false, darwin: false, unsupported: false },
    "browser.fileSystemAccess": { win32: true, linux: true, darwin: false, unsupported: false },
```

No UI reads it (it is a main-process backend gate), so no settings, quick-settings or i18n change: the existing
`common.notAvailableOnPlatform` reason covers it.

### 2. Windows root list (new file, owner: Windows roots)

- [x] Create `src/main/file-system-access-policy-windows.ts`. Move `DRIVE_PATH`, `definedPaths` (keeps
  `path.win32.isAbsolute`, drops `.map(comparable)`: it returns native paths, the engine makes keys) and
  `sensitiveFolders` out of the dispatcher. The `app.getPath` and `process.env` reads stay here, unchanged and in the
  same order.

```ts
import { app } from "electron";
import path from "node:path";
import type { FileAccessRoots, SensitiveFolders } from "./file-system-access-policy";

const DRIVE_PATH = /^[a-z]:[\\/]/i;

function definedPaths(values: Array<string | undefined>): string[] {
    return values.filter((value): value is string => !!value && path.win32.isAbsolute(value));
}

function sensitiveFolders(): SensitiveFolders {
    const home = app.getPath("home");
    return {
        blockAll: definedPaths([ /* the 12 entries exactly as today */ ]),
        blockSelf: definedPaths([home]),
    };
}

export const windowsFileAccessRoots: FileAccessRoots = {
    /** Local drive paths only: refuses UNC, `\\?\`, relative and `C:name` paths before any filesystem call. */
    precheck: (filePath) => DRIVE_PATH.test(filePath),
    sensitiveFolders,
};
```

### 3. Linux root list (owner: Linux roots)

- [x] `src/main/file-system-access-policy-linux.ts`: keep `absoluteEnvironmentPath`, `rootLibraries` (with its
  cache), `definedPaths` and `sensitiveFolders` as they are, with two edits: `blockSelf` becomes `definedPaths([home])`
  (the engine refuses the root itself; the old `"/"` entry only ever matched the empty root key, see Concerns 2), and
  the `SensitiveFolders` interface moves to the owner. Delete `protectedPathKeys`, `candidatePaths`, `isSensitive`,
  `fileSystemAccessToPromptLinux` and the now-unused imports (`isKeyInside`, `comparePathKey`, `fs` stays for
  `readdirSync`).

```ts
// before
export function fileSystemAccessToPromptLinux(filePath: string): boolean { ... }
// after
export const linuxFileAccessRoots: FileAccessRoots = {
    precheck: (filePath) => path.isAbsolute(filePath),
    sensitiveFolders,
};
```

### 4. The engine (owner: `file-system-access-policy.ts`)

- [x] Rewrite the file body below the header comment (keep the header, update its last sentence to say the root lists
  are per platform). New content, in this order:

```ts
import fs from "node:fs";
import path from "node:path";
import type { BrowserFileAccessPrompt } from "../ipc/browser-ipc";
import { isKeyInside } from "../shared/path-containment";
import { selectPlatformBackend } from "../shared/platform-backend";
import { getPlatformFeature } from "../shared/platform-features";
import { linuxFileAccessRoots } from "./file-system-access-policy-linux";
import { windowsFileAccessRoots } from "./file-system-access-policy-windows";
import { normalizeOrigin } from "./site-permission-store";
import { comparePathKey } from "./utils";

/** Native absolute paths. Block-all: the folder, anything inside, and its ancestors. Block-self: the folder and its ancestors. */
export interface SensitiveFolders { blockAll: string[]; blockSelf: string[] }

/** The per-OS facts: where the sensitive folders are, and which paths are not worth examining. */
export interface FileAccessRoots {
    /** False refuses the path outright, before any filesystem call. */
    precheck(filePath: string): boolean;
    sensitiveFolders(): SensitiveFolders;
}

const fileAccessRoots = selectPlatformBackend<FileAccessRoots>("browser.fileSystemAccess", {
    win32: () => windowsFileAccessRoots,
    linux: () => linuxFileAccessRoots,
});

/** Windows shortcut and DLL-redirect files: Chrome never lets a page pick or write these. */
const BLOCKED_FILE_EXTENSIONS = new Set([".lnk", ".local"]);

function isFilesystemRoot(target: string): boolean {
    const resolved = path.resolve(target);
    return path.dirname(resolved) === resolved;
}

function resolvedPath(target: string): string | undefined {
    try { return fs.realpathSync.native(target); } catch { return undefined; }
}

/** Keys of each protected folder as listed and with its own links followed. A filesystem root is never listed:
 *  the engine refuses a root pick itself, and a root key would contain every path. */
function protectedKeys(folders: string[]): string[] {
    const keys = new Set<string>();
    for (const folder of folders) {
        for (const identity of [folder, resolvedPath(folder)]) {
            if (identity !== undefined && !isFilesystemRoot(identity)) keys.add(comparePathKey(identity));
        }
    }
    return [...keys];
}

/** The picked path as given, plus its resolved form (links followed) when it exists, else its parent's resolved form. */
function candidateIdentities(filePath: string): string[] {
    const identities = [filePath];
    const resolved = resolvedPath(filePath);
    if (resolved !== undefined) {
        identities.push(resolved);
    } else {
        const parent = resolvedPath(path.dirname(filePath));
        if (parent !== undefined) identities.push(path.join(parent, path.basename(filePath)));
        // Neither exists yet: the given path is all there is to check.
    }
    return identities;
}

function isSensitive(identity: string, folders: SensitiveFolders): boolean {
    if (isFilesystemRoot(identity)) return true;
    const key = comparePathKey(identity);
    // isKeyInside(parent, child): inside-or-equal in the first form, ancestor-or-equal in the second.
    return folders.blockAll.some((folder) => isKeyInside(folder, key) || isKeyInside(key, folder))
        || folders.blockSelf.some((folder) => isKeyInside(key, folder));
}
```

  `fileSystemAccessToPrompt` keeps its signature and the origin and `filePath` checks; the platform dispatch becomes:

```ts
// before
    if (isWindows) {
        if (!DRIVE_PATH.test(filePath)) return undefined;
        if (!isDirectory && BLOCKED_FILE_EXTENSIONS.has(path.win32.extname(filePath).toLowerCase())) return undefined;
        const folders = sensitiveFolders();
        if (candidatePaths(filePath).some((candidate) => isSensitive(candidate, folders))) return undefined;
    } else if (isLinux) {
        ...
    } else {
        return undefined;
    }
// after
    if (!getPlatformFeature("browser.fileSystemAccess").available) return undefined;
    if (!isDirectory && BLOCKED_FILE_EXTENSIONS.has(path.win32.extname(filePath).toLowerCase())) return undefined;
    if (!fileAccessRoots.precheck(filePath)) return undefined;
    const roots = fileAccessRoots.sensitiveFolders();
    const folders: SensitiveFolders = { blockAll: protectedKeys(roots.blockAll), blockSelf: protectedKeys(roots.blockSelf) };
    if (candidateIdentities(filePath).some((identity) => isSensitive(identity, folders))) return undefined;
```

  `path.win32.extname` stays on both platforms on purpose (it splits on `/` and `\`, and Linux did the same); it is
  a name rule, not a platform branch. Remove the `app`, `isLinux`, `isWindows` imports and the `comparable`,
  `isInside`, `DRIVE_PATH`, `definedPaths`, old `sensitiveFolders`, `candidatePaths` functions.

- [x] Import cycle: the two platform modules import the interface with `import type` only (erased at build), so there
  is no runtime cycle. Confirm `npm run lint` passes the import zones.

### 5. Decision table (invariant 5)

Home on Windows `C:\Users\U`, on Linux `/home/u`. "Same" means identical to today.

| Case | Before | After |
|---|---|---|
| Win `C:\`, `D:\` | deny (root test) | deny (`isFilesystemRoot`). Same |
| Win home `C:\Users\U` itself | deny (block-self equal) | deny. Same |
| Win `C:\Users` (ancestor of home) | deny | deny. Same |
| Win file directly in home, `C:\Users\U\n.txt` | allow | allow. Same |
| Win folder in home, `C:\Users\U\Docs` | allow | allow. Same |
| Win `...\U\AppData`, `...\AppData\Local\x` | deny | deny. Same |
| Win protected folder is a junction (`AppData` to `D:\ad`), pick `D:\ad\x` | allow (folder compared lexically) | **deny** (the folder's resolved identity `d:/ad` is protected). The one intended change (EPIC invariant 5) |
| Win UNC `\\srv\sh\x`, `\\?\C:\x`, `C:name` | deny (`DRIVE_PATH`) | deny (`precheck`, before any filesystem access). Same |
| Win relative `a\b.txt` | deny | deny. Same |
| Win non-existent `C:\Users\U\Docs\new.txt` | allow (parent resolved) | allow. Same; non-existent inside AppData: deny. Same |
| Win `.lnk` / `.local` file (not a folder) | deny | deny. Same |
| Linux `/` | deny (empty key) | deny (`isFilesystemRoot`). Same |
| Linux `/home/u` | deny | deny. Same; `/home` (ancestor) deny. Same |
| Linux `~/.ssh/x`, `/usr/lib` | deny | deny. Same |
| Linux `~/x` (file in home) | allow | allow. Same |
| Linux symlink `~/l` to `/etc`, pick `~/l` | deny (resolved candidate) | deny. Same |
| Linux relative path | deny | deny. Same |
| Other platform (darwin, freebsd) | deny (`else`) | deny (feature table says unavailable; backend is never called). Same |

One more stricter case, Windows only: a protected folder that is itself a link now also protects its ancestors'
resolved form (block-all folders; the same already holds on Linux). Windows junctioned home likewise.

## Concerns

1. **Unsupported platform must deny, not throw.** `selectPlatformBackend` returns the unsupported backend whose methods
   throw `unsupported-platform`. Recommendation (taken): add feature id `browser.fileSystemAccess` and ask the table
   first (`getPlatformFeature(...).available`), returning `undefined` before the backend is touched. This is the
   epic's own rule ("callers that today return `false` / `undefined` ask the feature table first"), keeps the table and
   backends in agreement (a missing slot with an available feature throws at module load), and avoids catching an
   exception as control flow (which would also hide real errors). Rejected: no feature id plus try/catch around
   backend calls; and a pre-check on `supportedPlatform` (a second table).
2. **Linux `blockSelf` drops `"/"`.** The old entry matched only the empty root key, which the new root rule
   (`isFilesystemRoot`) covers for the given and the resolved path alike. Decisions are identical. Same reason roots
   are skipped when listing protected folders: a protected folder whose resolved identity is `/` or a drive root would
   otherwise make every path match (the Linux code guarded `folderKey !== ""` for this; Windows now gets the same
   guard through the shared function).
3. **`precheck` is required, not optional.** Both platforms need one (Windows `DRIVE_PATH`, Linux absolute path) and
   the unsupported backend cannot distinguish a missing method from a throwing one, so an optional member only adds a
   branch. Deviation from the review's "optional"; no behavior effect.
4. **Selection time.** The backend is selected at module load (`const fileAccessRoots = selectPlatformBackend(...)`).
   It is a constant object, so there is nothing to defer, and a table/backend mismatch then fails at startup, which
   is what the epic wants. The Electron `app.getPath` and `process.env` reads stay inside `sensitiveFolders()`
   (called per request), never at load.
5. **No caching of resolved folder keys.** Up to about 15 `realpath` calls per permission request (Linux does this
   today). Requests are rare, user-driven and one-shot; junctions can change at runtime. No cache.
6. **Windows `realpath` of protected folders on network or redirected homes.** If home resolves to a UNC path, the
   resolved keys are only extra keys; UNC picks are refused by `precheck`, so no new reachable decision appears.
7. **Non-existent protected folders.** Only the lexical key is kept (no parent fallback), as Linux does today; adding
   a parent fallback would be a second, unneeded behavior change.
8. **No unit tests (project rule).** Verification is a differential check outside the repo: a scratch script in the
   session scratchpad (stub `electron` with `app.getPath` returning a temp home, include a junction/symlink for
   AppData or `.ssh`) runs the case list above against the old version (`git show HEAD:src/main/file-system-access-policy.ts`)
   and the new one on Windows, and the Linux cases under WSL or the VM; the outputs must match except the junction row.
   Do not commit the script.

## Acceptance criteria

- [x] `src/main/file-system-access-policy.ts` contains the only containment engine; it imports `comparePathKey` and
  `isKeyInside`; no `isWindows` / `isLinux` / `app` import remains in it.
- [x] `file-system-access-policy-windows.ts` and `-linux.ts` export only a `FileAccessRoots` object (`precheck`,
  `sensitiveFolders`); `comparable`, `isInside`, `protectedPathKeys`, `candidatePaths`, `isSensitive` exist once, in
  the engine.
- [x] `.lnk` / `.local` check appears once. `fileSystemAccessToPrompt` signature and `permission-policy-service.ts`
  are unchanged.
- [x] Every row of the decision table holds on Windows (and the Linux rows on Linux); the junction row now denies.
- [x] On an unsupported platform the function returns `undefined` and does not throw; the module loads on every OS.
- [x] `npm run typecheck` and `npm run lint` pass (import zones included).
- [ ] `/document` pointers updated at epic completion: `doc/architecture/key-files.md` (row for File System Access
  lists the three files), `doc/architecture/folder-structure.md` (add the two platform files under
  `file-system-access-policy.ts`), `doc/architecture/browser-editor.md` (the sentence about "after resolving links"
  also covers the protected folders' own junctions).

## Files changed

| File | Change |
|---|---|
| `src/shared/platform-features.ts` | Add `browser.fileSystemAccess` id and row |
| `src/main/file-system-access-policy.ts` | Becomes the engine plus `FileAccessRoots` / `SensitiveFolders` types and backend selection |
| `src/main/file-system-access-policy-windows.ts` | New: Windows root list and `DRIVE_PATH` precheck |
| `src/main/file-system-access-policy-linux.ts` | Reduced to the root list and `precheck`; engine functions removed |
| `doc/architecture/key-files.md`, `folder-structure.md`, `browser-editor.md` | Pointers at completion (`/document`) |

## Files that need no change

- `src/main/permission-policy-service.ts` (only caller; signature and `undefined` = deny unchanged).
- `src/main/utils.ts` (`comparePathKey`), `src/shared/path-containment.ts` (`isKeyInside`), `src/shared/platform.ts`.
- `src/shared/platform-backend.ts` (US-2383 owns it).
- `src/ipc/browser-ipc.ts` (`BrowserFileAccessPrompt`), `src/main/site-permission-store.ts` (`normalizeOrigin`).
- Renderer files, settings catalog, i18n catalogs and language packs (no UI text), `window.persephone` and
  `BOARD_BRIDGE_VERSION` (no bridge change), `eslint.config.mjs` (US-2389 owns the platform rule).
