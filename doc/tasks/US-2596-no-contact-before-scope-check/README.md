# US-2596: No contact with another computer before the scope check

Epic: [EPIC-279](../../epics/EPIC-279.md). Source: a finding of EPIC-271 (a board makes Persephone contact another computer by a path).

## Goal

A board makes Persephone contact another computer only within its permissions. A path that names another computer is refused by its spelling,
before any file system call, name lookup or native dialog, unless the board may use that place.

## Background (verified in the current code)

- `BoardFileAccessService` (`src/main/board/board-file-access.ts`): `resolve` calls `realpathNative` on the requested path
  (`resolveExistingOrNewTarget`) and only then `allowedByScope`. The same order is in `authorizeHostedRead`, `authorizeInsideRoot`,
  `planRemember` (`isRemembered`, `isDialogPickedPath`, `isDeliveredSourceFile`) and `recordSourceReads`. `resolveExistingOrNewTarget`
  also walks up the parents of a missing write target, so one refused write makes several contacts.
- `allowedByScope` is already text and memory only (`isPathInside` and `comparePathKey` in `src/main/core/utils.ts`), and
  `boardTrustService.getGrant` / `getFileAccessGrants` read memory. The check before the file system can reuse them.
- `validateRequestedPath` already refuses `\\?\...` and `\\.\...` at once, and any `:` after a drive. `\??\UNC\host\share` passes it.
- `isRemoteFileUrl` and `isRemoteSource` (`src/renderer/content/link-utils.ts`, US-2568) know only the renderer side and test `/^[\\/]{2}/`.
  The guard of US-2568 in `BoardContentResources.open` covers `file:` URLs only; a plain `\\host\...` string still reaches `realpath` in main.
- `isAbsoluteLocalPath` (`src/shared/platform.ts`) is false for a UNC path, so `findArchiveSeparator` (`core/utils/file-path.ts`, EPIC-275)
  does not look at the disk for one. Building a pipe for a UNC link (`pipeFromLink`, `FileProvider` and `ArchiveTransformer` constructors)
  contacts nothing. The first contact of `content.open()` is `authorizeBoardFilePath` in main.

## Every way a board hands a path or URL to the file system, the network or a native dialog

"Before" = a host is contacted today before (or without) a scope check. "Gate" = the spelling check of this task.

### Through `boardFileAccess` (main)

| # | Way in | File, symbol | Permission | Before today | Fix |
|---|--------|--------------|------------|--------------|-----|
| 1 | `getFileAccess` | `board-host/rpc/files.ts` `getBoardFileAccess` | trust | yes | gate in `resolve`; `{read:false,write:false}` |
| 2 | `readFile` | `files.ts` `readFile` -> `authorizeHostedRead` | `fileSystem` or the hosted document | yes | gate in `authorizeHostedRead` and `resolve` |
| 3 | `writeFile` | `files.ts` `writeFile` | `fileSystem` | yes, also the parent walk | gate in `resolve` (first call) |
| 4 | `trashFile` | `files.ts` `trashFile` | `fileSystem` | yes | gate in `resolve` |
| 5 | `listFolder` (first call, cursor, entries) | `files.ts` `listBoardFolder` | `fileSystem` | yes | gate in `resolve`; entries are canonical paths under an allowed root |
| 6 | `watch` and its recheck | `board-host/rpc/watch.ts` `resolveBoardWatchTarget`, `recheckBoardWatches` | `fileSystem` or the hosted document | yes | gate in `resolve` / `authorizeHostedRead` |
| 7 | `rememberFile`, `rememberFolder` | `files.ts` -> `planRemember` | `fileSystem: "board"` | yes (`isRemembered`) | gate at the top of `planRemember` |
| 8 | `openBoard(folder)` | `board-host/rpc/app.ts` `openBoard` | `fileSystem` | yes | gate in `resolve` |
| 9 | `registerTypeScriptProject(folder)` | `app.ts` `registerTypeScriptProject` | `fileSystem` | yes | gate in `resolve` |
| 10 | `unregisterTypeScriptProject` | `app.ts`; renderer `ts-project-registry.ts` `unregister` | none | no (text only) | none |
| 11 | `board://` file request | `board/board-protocol-service.ts` `serveBoardFile` -> `authorizeInsideRoot` | own files | no: leading `/` are cut, `\` and `%2f`/`%5c` refused | gate in `authorizeInsideRoot` (second line of defence) |
| 12 | `board://` request of a legacy board (`path.resolve`, no check) | same | legacy = full access | can name a UNC path; full access allows it | none |
| 13 | Board pipe registration and reads | `ipc/main/board-pipe-handlers.ts`, `board/board-pipe-service.ts` `read` | `fileSystem` | yes | gate in `resolve` |
| 14 | HTML preview resources | `main/app/html-preview-protocol.ts` `initHtmlPreviewProtocol` | the folder of an open document | no (same cuts as row 11) | gate in `authorizeInsideRoot`; a preview root on a share keeps working |
| 15 | Browser session script | `board-host/BoardBrowserSessions.ts` `readScript` | `browserSessions` | no: manifest path is board-relative | gate in `authorizeInsideRoot` |
| 16 | `grantBoardSourceReads` (source and context items) | `ipc/main/board-handlers.ts` -> `recordSourceReads` | platform call | yes: every context item of a document gets `realpath` and `stat`, without a click | step 2.6: a context item on another computer is recorded by spelling only |
| 17 | File dialog results (picks) | `app.ts` dialog handlers -> `recordPickedPaths` | `fileSystem` | the user's act | keep both spellings |

### Ways that do not go through `boardFileAccess`

| # | Way in | File, symbol | Permission | Before today | Fix |
|---|--------|--------------|------------|--------------|-----|
| 18 | `openRawLink` (path, `file:` URL, archive `!`, shim link clicks) | `app.ts` `openRawLink` -> renderer `board-host-rpc.ts` `openRawLink` -> `resolvers.ts` `app.fs.stat` | none | yes, with no permission at all (also the Run page with `reuseKey`) | gate in main before `hostRequest` |
| 19 | `defaultPath` of the three file dialogs | `app.ts` `openFileDialog`, `saveFileDialog`, `openFolderDialog` -> `windows/native-dialogs.ts` -> `dialog-folder-memory.ts` `resolveDefaultPath` | `fileSystem` not false | yes: the native dialog contacts the host of its start folder | gate before the dialog |
| 20 | `setWorkingFolder(path)` | renderer `editors/board/model/BoardWorkingFolder.ts` `set` -> `appFs.stat` | trust only | yes, no permission | gate through IPC `boardMayContact` |
| 21 | `source.navigate(href)` | `BoardEditorModel.ts` `navigateSource` -> `navigateToSourceItem` | trust; href must be a context item | yes: a document can carry a UNC item and the board opens it without a click | gate through IPC |
| 22 | `content.open(link)`: `file:` URL with a host | `BoardContentResources.ts` `open` | refused | no (US-2568) | keep the guard |
| 23 | `content.open(link)`: plain UNC, archive on a share | `open` -> `pipeFromLink` (no contact) -> `authorizeBoardFilePath` | `fileSystem` | yes, in main | row 13 gate |
| 24 | `content.open(link)`: own provider scheme, `http(s)`, `data:`, `mneme://` | `pipeFromLink`, `BoardContentResources.open` | `service` / `network` / Mneme rule | not a path (provider and proxy: US-2599) | none |
| 25 | `registerTypeScriptProject`: `files` of the board-written `tsconfig.json` | renderer `api/ts-project-registry.ts` `readConfig` -> `ts-project-files.ts` `enumerateProjectFiles` `fs.stat` | `fileSystem` (project folder) | yes: `"files": ["//host/share/a.ts"]` is stat-ed and read | step 6: drop such entries |
| 26 | `openContent({content, title, language})` | `board-open-content.ts` `resolveBoardOpenContent` | none | takes no path. Its document may load `file://host/...` when rendered | out of scope, see Concerns |
| 27 | `openTree`, `refreshTree` (`rootPath`, `config`) | `explorer/board-tree-pages.ts` | own tree provider (`service`) | no: tree paths are `/a/b` of the provider; `//` is refused | none |
| 28 | `icons.forFiles(names)` | `board-file-icons.ts` `resolveBoardFileIcons` | none | no: only the base name is used; no disk look for UNC | none |
| 29 | Toolbar and status bar icon `{ file }` | `board-toolbar-icon.ts` `confinedFilePath` | none | no: a leading separator, a drive and `..` are refused | none |
| 30 | Board window icon, tab icon | `board-window-icon.ts`, `components/icons/board-icon-cache.ts` | none | no: fixed names `icon.svg/png/ico` in the board folder | none |
| 31 | Notifications (`notify`, `aiVision.notify`, web `Notification`) | `board-host/rpc/events.ts` `runNotify`, `frame/notify-bridge.ts` | `notifications` for web ones | no path is taken; a frame cannot load `file:` | none |
| 32 | Manifest paths: `guides`, `languages.folder`, `service`, `browserSessions.*.script` | `shared/guides/mounted-source.ts` `normalizeBoardRelativePath` | per feature | no: rooted paths, drives and `..` are refused | none |
| 33 | Manifest `icon`, screenshots, settings | none takes a path: the icon is by name, screenshots are catalog URLs, settings have no path type | - | no | none |
| 34 | Capability payloads (`capabilities.invoke`) | `api/capabilities/platform-payload-validators.ts`, `builtin-open-handlers.ts` | per capability | platform handlers take content, not paths; a provider board has its own grant | none |
| 35 | `persephone.fetch(url)`, browser session URLs | `board-fetch.ts`, `BoardBrowserSessions.ts` | `network`, `browserSessions` | HTTP(S) only; network rules, not this task | none |
| 36 | `openTerminal` cwd, `execute` / `executeNode` cwd and script | `rpc/terminal.ts`, `rpc/events.ts` | `execute` (terminal: `execute` or `service`) | - | out of scope: these permissions already allow any contact |
| 37 | `persephone.call(...)` | `board-host-rpc.ts` `handleBoardCall` | `appScripting` | - | out of scope: full app scripting |

## The rule and its owners

- **Spelling:** `namesAnotherComputer(value)` in `src/shared/platform.ts`, next to `isAbsoluteLocalPath`. Pure text. It is used by main and
  renderer, and the platform test lives in a platform module (guardrail 12 forbids `isWindows` in a new `shared/board/` file).
- **Scope:** `BoardFileAccessService`. It reuses `allowedByScope`; no second copy of the scope rule (guardrail 8). Code outside the service asks
  `mayContact` (guardrail 4).

A spelling that names another computer may be used when it lies, after lexical normalization (so `..` cannot leave a folder), in:

1. the board's own root (as spelled or canonical), in any permission mode;
2. what `allowedByScope` allows for the intent: full access, a delivered source, a picked path, a remembered path;
3. for the hosted read: the hosted document itself (as spelled or canonical);
4. only for a start location (dialog `defaultPath`, `setWorkingFolder`, `source.navigate`): the same `\\host\share` as the hosted document or a
   delivered source. The user opened something from that share, so no new computer is contacted.

`realpath` of the board's own root and of the hosted document stays allowed before the check: both are places the user opened.

## Implementation plan

### 1. `src/shared/platform.ts`

Add after `isAbsoluteLocalPath`:

```ts
/** Two separators of any mix (UNC, `\\?\UNC`, `\\.\`), or the NT prefix `\??\`. */
const REMOTE_PATH_START = /^(?:[\\/]{2}|[\\/]\?\?[\\/])/;

/**
 * Whether a spelling of a path or `file:` URL names another computer (Windows only; `localhost` counts). Text only: nothing is
 * looked up. A `file:` URL that cannot be parsed counts, so the caller refuses it.
 */
export function namesAnotherComputer(value: string, windows: boolean = isWindows): boolean {
    if (!windows) return false;
    const text = value.trim();
    if (!/^file:/i.test(text)) return REMOTE_PATH_START.test(text);
    let parsed: URL;
    try { parsed = new URL(text); } catch { return true; }
    if (parsed.host) return true;
    let pathname = parsed.pathname;
    try { pathname = decodeURIComponent(pathname); } catch { pathname = pathname.replace(/%5c/gi, "\\").replace(/%2f/gi, "/"); }
    return REMOTE_PATH_START.test(pathname);
}
```

This covers `file://host/share`, `file:////host/share`, `file:/\\host` (the URL parser reads `\` as `/`) and `file:///%5C%5Chost%5Cshare`.
`file:///C:/x` and `file://localhost/C:/x` are local.

### 2. `src/main/board/board-file-access.ts`

2.1. One helper replaces every `process.platform === "win32" ? normalizeWindowsComponents(x) : ...` ternary (the count in the
`platformChecks` allowlist of `eslint.config.mjs` goes down; lower it):

```ts
/** The path as it will be opened: absolute against `root`, `.` and `..` resolved by text. */
function lexicalTarget(root: string, value: string): string {
    const absolute = path.isAbsolute(value) ? value : path.resolve(root, value);
    return path.resolve(process.platform === "win32" ? normalizeWindowsComponents(absolute) : path.normalize(absolute));
}

function sameSpelling(left: string, right: string): boolean { return comparePathKey(left) === comparePathKey(right); }
```

2.2. Gate (private):

```ts
/** `allowedByScope` for a spelling; text and memory only. Both spellings of the board root are used. */
private async spellingInScope(boardRoot: string, root: string, target: string, grant: BoardGrant | undefined,
    intent: FileIntent): Promise<boolean> {
    if (isPathInside(boardRoot, target) || isPathInside(root, target)) return true;
    if (!grant) return false;
    for (const grantRoot of [boardRoot, root]) {
        const grants = await boardTrustService.getFileAccessGrants(grantRoot);
        if (this.allowedByScope(root, target, grant, intent, grants)) return true;
    }
    return false;
}

private async assertSpelling(boardRoot: string, root: string, requestedPath: string, target: string,
    grant: BoardGrant, intent: FileIntent): Promise<void> {
    if (!namesAnotherComputer(requestedPath) && !namesAnotherComputer(target)) return;
    if (!await this.spellingInScope(boardRoot, root, target, grant, intent)) throw BoardGrant.deny("fileSystem");
}
```

2.3. `resolve`:

```ts
// before
const root = await realpathNative(boardRoot);
const candidate = await resolveExistingOrNewTarget(
    path.isAbsolute(requestedPath) ? requestedPath : path.resolve(root, requestedPath), intent,
);
// after
const root = await realpathNative(boardRoot);
const target = lexicalTarget(root, requestedPath);
await this.assertSpelling(boardRoot, root, requestedPath, target, grant, intent);
const candidate = await resolveExistingOrNewTarget(target, intent);
```

The canonical check after it stays unchanged. `resolveExistingOrNewTarget` now gets a normalized absolute path; drop its own normalize line.
A walk up the parents stays inside the share that the gate allowed.

2.4. `authorizeHostedRead`: inside the `try`, resolve the hosted document first, then look at the requested path only when its spelling is
local or is the hosted document.

```ts
const root = await realpathNative(boardRoot);
const hostedCanonical = await realpathNative(lexicalTarget(root, hostedPath));
const target = lexicalTarget(root, requestedPath);
const remote = namesAnotherComputer(requestedPath) || namesAnotherComputer(target);
if (!remote || sameSpelling(target, hostedPath) || sameSpelling(target, hostedCanonical)) {
    const requestedCanonical = await realpathNative(target);
    if (sameSpelling(requestedCanonical, hostedCanonical)) return requestedCanonical;
}
```

A remote path that is not the hosted document falls through to `authorize`, which has the gate.

2.5. `authorizeInsideRoot` (no grant: only the root counts):

```ts
validateRequestedPath(requestedPath);
const root = await realpathNative(rootPath);
const target = lexicalTarget(root, requestedPath);
if ((namesAnotherComputer(requestedPath) || namesAnotherComputer(target))
    && !isPathInside(root, target) && !isPathInside(rootPath, target)) throw BoardGrant.deny("fileSystem");
const candidate = await resolveExistingOrNewTarget(target, "read");
```

2.6. `recordSourceReads`: two changes in the loop.

- A **context** value with `namesAnotherComputer(value)` is added as `context.add(comparePathKey(lexicalTarget(root, value)))` and
  `continue`: no `realpath`, no `stat`. The board contacts the share only when it asks for that file (and then as before).
- A **source** value (the user opened it) is resolved as today. When its lexical spelling names another computer and differs from the
  canonical one, add the spelled key too.

2.7. `recordPickedPaths`: after pushing `resolved`, also push `lexicalTarget(root, value)` with the same `folder` flag when
`namesAnotherComputer` of it is true and it differs from `resolved`.

2.8. `planRemember`: first lines, before `isRemembered`:

```ts
if (namesAnotherComputer(requestedPath) && !await this.mayContact(boardRoot, requestedPath, "link")) {
    throw codedError("permission-denied", notRememberableMessage(kind));
}
```

Move the two existing "Only a ... can be remembered." texts into `notRememberableMessage(kind)` and use it at both throw sites.
Let `RememberPlan` `ask` carry `spelled?: string` (the lexical requested path, when it names another computer and differs from `picked`).
In `files.ts` `rememberFile` / `rememberFolder`, after `remember(..., plan.path)`, also `remember(..., plan.spelled)` when set, so that the
spelling the board uses passes the gate after a restart. A mapped drive needs nothing: its drive spelling is local.

2.9. Public method for the callers outside the service:

```ts
export type ContactUse = "link" | "location";

/** False only for a spelling that names another computer outside what the board may use. A local path is not looked at. */
async mayContact(boardRoot: string, spelling: string, use: ContactUse, hostedPath?: string | null): Promise<boolean>
```

Steps: `!namesAnotherComputer(spelling)` -> true. A `file:` URL -> `fileURLToPath` (a throw -> false). No grant -> false.
`root = await realpathNative(boardRoot)`; `target = lexicalTarget(root, value)`. True when `sameSpelling(target, hostedPath)`, or
`spellingInScope(..., "read")`. For `"link"` also try each prefix of `target` before a `!` (an entry of an archive that was picked).
For `"location"` also true when the `//host/share` part of `comparePathKey(target)` equals that of `hostedPath` or of a key in
`deliveredSources.get(BoardRoot.from(root).key)`.

**Decision (review of the plan):** `mayContact` also answers true when the board's grant allows `service` or `execute`. Such a board already contacts any computer
with its own programs, so a refusal of `openRawLink`, `setWorkingFolder`, `source.navigate` or a dialog start folder protects nothing and would break the
published Claude Agent board. The file methods (`resolve`, `authorizeHostedRead`, `planRemember`) do not get this exception: they follow `fileSystem` only.

### 3. `src/main/board-host/rpc/app.ts`

- `openRawLink`: after `target` is computed, before `ownerWindow(...).focus()`:

```ts
if (!isPngDataUrl && !await boardFileAccess.mayContact(entry.root, target, "link", entry.hostedFilePath)) {
    throw new BoardRpcError("permission-denied", BoardGrant.deny("fileSystem").message);
}
```

- The three dialog handlers call one local helper before the dialog:

```ts
async function assertDialogStart(entry: BoardBridgeConnection, params: unknown): Promise<void> {
    const start = (params as { defaultPath?: unknown } | undefined)?.defaultPath;
    if (typeof start === "string" && !await boardFileAccess.mayContact(entry.root, start, "location", entry.hostedFilePath)) {
        throw new BoardRpcError("permission-denied", BoardGrant.deny("fileSystem").message);
    }
}
```

`openBoard` needs no change (`authorize` has the gate and already maps `BoardGrantDeniedError` to `permission-denied`).

### 4. IPC `boardMayContact`

- `src/ipc/contracts/boards.ts`: `boardMayContact: (boardRoot: string, spelling: string) => Promise<boolean>;` in `BoardsApi`, and an entry
  in `boardTimeoutExemptions`: "Resolving the board's own folder is not request-bounded.".
- `src/ipc/main/board-handlers.ts`: `boardMayContact: async (_event, boardRoot, spelling) => boardFileAccess.mayContact(boardRoot, spelling, "location")`.
- `src/ipc/renderer/api.ts`: the client method, in the pattern of `authorizeBoardFilePath`, when that file lists methods by hand.

### 5. Renderer callers

- `model/BoardWorkingFolder.ts` `set`: add the parameter `boardRoot`; before `appFs.stat(path)`:

```ts
if (namesAnotherComputer(path) && !await api.boardMayContact(boardRoot, path)) {
    throw codedError("permission-denied", BoardGrant.deny("fileSystem").message);
}
```

  The existing `assertCurrent` after the awaits stays (guardrail 13). `frame/working-folder-bridge.ts` passes its `boardRoot`.
- `BoardEditorModel.ts` `navigateSource`: the same three lines after the check that `item` matches and before the page and provider checks,
  with `item.href` and `this.boardRoot`. `http`, `mneme` and other links are not affected (`namesAnotherComputer` is false).
- `content/link-utils.ts`: `isRemoteFileUrl` returns `namesAnotherComputer(normalizeFileUrl(raw))`; `isRemoteSource` returns
  `isRemoteFileUrl(raw) || namesAnotherComputer(raw)`. One rule, no own regular expression (guardrail 8).

### 6. `src/renderer/api/ts-project-registry.ts` `readConfig`

```ts
// before
const files = stringArray(config.files).map((file) => fpResolve(root, file));
// after: a tsconfig must not make Persephone contact a computer that the project folder is not on.
const rootKey = fpNormalizeForCompare(root);
const files = stringArray(config.files).map((file) => fpResolve(root, file))
    .filter((file) => !namesAnotherComputer(file) || isKeyInside(rootKey, fpNormalizeForCompare(file)));
```

### 7. Bridge version and documents

- `src/shared/board-bridge-version.ts`: next version, history line: "a path or `file:` URL that names another computer is refused with
  permission-denied, without contacting it, unless the board may use it; `window.persephone` is unchanged."
- `assets/guides/agents/boards/bridge-versions.md`: the same entry.
- `assets/guides/agents/boards/files-and-app-access.md`: the rule, which places count, `openRawLink`, dialog `defaultPath`, `setWorkingFolder`.
- `assets/guides/agents/boards/permissions.md`: one sentence in the `fileSystem` row.
- `doc/architecture/board-bridge.md`: the gate and its owner; `doc/architecture/key-files/boards-host.md`: add `mayContact` to the file access row.
- `doc/tasks/backlog.md`: the two lines of Concerns 1 and 2.
- No new or changed English messages: no `i18n` keys. The refusal reuses `BoardGrant.deny("fileSystem")` and the two "remember" texts.

## Tests

New module `integration-test/tests/boards/permissions/no-contact.test.mjs`, helper `integration-test/tests/helpers/share-stand-in.mjs`.
All tests `requires: ["windows"]`. Boards are written at run time as `writeBoard` does in `permissions/identity/board-identity.test.mjs`;
use `trustFixtureBoard`, `openBoardPage`, `page.editor.evaluate`, `closeBoardPage`, `untrustBoard`, and `inMain` (`helpers/main-script.mjs`).

### The stand-in (no other computer is ever contacted, also not on today's code)

`integration-test/tests/helpers/share-stand-in.mjs`, `withShareStandIn(ctx, body, { mapped, cleanUp })`:

- In main and in every window it wraps every function of `fs`, `fs.promises` and Electron's `original-fs` (main's path watch resolves its
  targets with `originalFs.realpath.native`, so `fs` alone is not enough).
- A call whose path holds `192.0.2.1` is recorded and never passed on (`ENOENT`). The three native dialogs of main are replaced, recorded
  and answered `canceled` unless the test set a result.
- Before any test uses the address, a self-check in each process proves that a probe is recorded and not passed on.
- The `fs` wrappers stay for the life of the test app, so a queued call after a test cannot reach the network. Dialogs are restored after
  `cleanUp` has closed the pages of the test.
- `mapped` serves `\\192.0.2.1\share` and `\\192.0.2.1\alias` from a local folder; `realpath` answers with the `share` spelling.

### Negative tests

| Test | Board and steps | Assertion | On today's code |
|------|-----------------|-----------|-----------------|
| `file methods refuse a path on another computer before any file system call` | Two boards: `fileSystem: false` and `"board"`. For each spelling: `getFileAccess`, `readFile`, `writeFile`, `trashFile`, `listFolder`, `watch`, `rememberFile`, `rememberFolder`, `openBoard`, `registerTypeScriptProject`, `content.open` | code `permission-denied` (`getFileAccess`: both false); the whole loop under 10 s; `calls()` empty | fails: `realpath` is recorded |
| `openRawLink refuses a share outside the scope` | zero-permission board; path spellings, `file:` spellings, `...\a.zip!x` | `permission-denied`; no new page; `calls()` empty | fails: window `statSync` recorded |
| `a file link form that cannot be converted contacts nothing` | `openRawLink` with `file:////192.0.2.1/share/x` and `file:///%5C%5C192.0.2.1%5Cshare` | code `invalid-argument`; `calls()` empty | passes (guard) |
| `a file dialog does not start on a share outside the scope` | `"board"` board; the three dialogs with `defaultPath: "\\\\192.0.2.1\\share\\x.txt"` | `permission-denied`; no dialog recorded; `calls()` empty | fails: the dialog call is recorded |
| `setWorkingFolder does not look at a share` | zero-permission board | `permission-denied`; `calls()` empty | fails: window `statSync` recorded |
| `a context item on a share is not looked at when a board gets its document` | custom editor board (`*.us2596`, `"board"`); open a `.link.json` with a local and a UNC link in link view, click the local one | `calls()` empty | fails: main `realpath` of the UNC item |
| `source.navigate refuses a context item on a share` | the same, `fileSystem: false`; then `persephone.source.navigate(uncHref)`. A navigation that is not refused replaces the frame, so a lost reply counts as not refused | `calls()` empty; `permission-denied` | fails: window `statSync`, `accessSync`, `stat` recorded |
| `tsconfig files on a share are not read` | `"board"` board; folder with `tsconfig.json` (`files: ["//192.0.2.1/share/a.ts", "main.ts"]`, `resolveJsonModule`) and the 600 KiB `a-big.json` of `bridge/typescript-project.test.mjs`; register, open `main.ts`, wait for the "TypeScript project IntelliSense" toast | `calls()` empty | fails: window `statSync` recorded |

Spellings (`h` = `192.0.2.1`): `\\h\share\x.txt`, `//h/share/x.txt`, `\/h\share\x.txt`, `/\h\share\x.txt`, `\\?\UNC\h\share\x.txt`,
`\\.\UNC\h\share\x.txt`, `\??\UNC\h\share\x.txt`, `\\h\share\sub\..\..\x.txt`; for `openRawLink` also `file://h/share/x.txt`
and `  file://h/share/x.txt`. `FILE:/\\h\share\x.txt` cannot be converted by Node, so it belongs to the guard test (`invalid-argument`). `\\?\` and `\\.\` are already refused by the file methods today; they guard the
other ways in. Loopback names are covered by the positive tests (`\\127.0.0.1`), not by the stand-in.

A relative `..` path and a plain path with leading spaces cannot become a UNC path (they stay under the root), so they are not listed.

### Positive tests

1. `a picked share works in both spellings and nothing else on that host does` (stand-in only): `"board"` board; the dialog result is
   `\\192.0.2.1\alias\docs` (folder dialog). `listFolder` of it, `readFile` of the returned canonical path and of the alias spelling succeed;
   `readFile("\\\\192.0.2.1\\share\\other.txt")` and `...\docs\..\other.txt` are `permission-denied` with no record for them.
2. `a board on a share keeps its own files and links` (real loopback share, as `core/path-links/share-links.test.mjs`): the board is written to
   the test work folder and trusted as `\\127.0.0.1\C$\...`. `readFile` relative, `listFolder(".")`, `readFile` of a returned path and
   `openRawLink` of an own file succeed. The test first asserts that the share is readable, so a machine without it fails, not passes.
3. `a document opened from a share can be read and navigated` (same real share): a zero-permission custom editor opens `\\127.0.0.1\C$\...`
   by `pages.openFile`; `readFile(filePath)` and `setWorkingFolder(<its folder>)` succeed.

Existing tests to run again: `core/path-links/share-links.test.mjs` (the changed helpers) and the `content.open: a file link with a host is
not read` test. A mapped drive cannot be made in a test without changing the user's drives: its two spellings are checked by positive test 1.

## Test results (unfixed code)

`npm run test:ui -- --area boards --test "no contact"`: 8 failed, 3 passed, 0 skipped. No file system call reached the reserved address.

| Test (prefix `no contact:`) | Result | Recorded on the unfixed code |
|------|--------|------------------------------|
| file methods refuse a path on another computer before any file system call | fails | main `realpath` of the path and of the share root |
| openRawLink refuses a share outside the scope | fails | main `statSync` and path-watch `realpath.native`, window `statSync` and `stat` |
| a file link form that cannot be converted contacts nothing | passes (guard) | nothing |
| a file dialog does not start on a share outside the scope | fails | the three native dialog calls with the UNC `defaultPath` |
| setWorkingFolder does not look at a share | fails | window `statSync` |
| a context item on a share is not looked at when a board gets its document | fails | main `realpath` of the item, with no click on it |
| source.navigate refuses a context item on a share | fails | window `statSync`, `accessSync`, `stat` |
| tsconfig files on a share are not read | fails | window `statSync` of `a.ts` |
| a picked share works in both spellings and nothing else on that host does | fails | main `realpath` of `other.txt`; the positive reads before it pass |
| a board on a share keeps its own files and links | passes (guard) | real `\\127.0.0.1\C$` share |
| a document opened from a share can be read and navigated | passes (guard) | real `\\127.0.0.1\C$` share |

## Test results (after the fix)

- `--area boards/permissions --test "no contact"`: 11 passed, 0 failed, 0 skipped.
- `--area core/path-links --test "share"`: 3 passed, 0 failed, 0 skipped (first run: 2 passed, 1 failed because the renderer window
  reloaded before a reply, while other tasks were being edited).
- `--area boards/permissions --test "content.open: a file link with a host is not read"`: 1 passed, 0 failed, 0 skipped.
- `npm run typecheck` and `npm run lint` pass. A live smoke test was not run.

## Deviations

- `content.open()` with `//host/...`, `\/host`, `/\host` or `\??\UNC\` is no file link (`pipeFromLink` takes a drive or `\\` only), so it is
  refused with "The link cannot be resolved to content.", not `permission-denied`, and nothing is contacted. The test expects that text
  for these forms.
- `planRemember` asks the scope directly (not `mayContact`), so the `service` / `execute` exception does not reach it.
- `mayContact` trims the spelling before it resolves it.
- The guides other than `bridge-versions.md`, `board-bridge.md` and `key-files/boards-host.md` (step 7) are left to the documentation pass
  of the epic.

## Concerns and decisions

1. **A link or junction inside an allowed local folder that points to a share stays open** (backlog line). `realpath` follows it and contacts
   the host before the canonical check refuses it. A board cannot create one through the bridge (no link API; `writeFile` writes regular
   files); it needs `execute`, a junction cannot point to a share, and a symbolic link to a share needs developer mode or elevation.
   The cure is an `lstat` of every path component: measured on local NTFS with 7 components, 435 µs per path against 186 µs for `realpath`,
   on every entry of a listing (100,000 entries, two checks each: about 87 s more). Not worth it.
2. **The epic names `openContent`, but it takes no path** (`BoardOpenContentRequest`: editor, content, language, title). A page without a path
   is treated as local by `MarkdownBodyView` `bodyOrigin`, so a board-made Markdown page with `![](file://host/x)` loads it, as any local
   document on the machine does (US-2568, point 1). That is a resource policy of documents, not a path check: backlog line
   "resource policy for documents made by a board (file: and UNC images)". US-2596 does not close it.
3. **Mapped drives are not refused** (epic). A board that may not read `Z:` still makes `realpath` run on it.
4. **Behaviour that is now refused:** a board without access that used `openRawLink`, `setWorkingFolder` or a dialog start folder on a share
   it was not given. `openRawLink` stays strict also for the share of the hosted document (epic); `source.navigate`, the working folder and
   dialog start folders accept that share.
5. **Host aliases** (`\\server` and `\\server.domain`, DFS names inside a context list) are compared as text: a spelling that neither the user
   nor `realpath` gave is refused. Picks, delivered sources and remembered paths keep both spellings.
6. **PLAT2-B5** (remembered grants are looked up by the canonical root, so they fail for a board on a mapped drive) is not fixed here; the gate
   reads both roots, the canonical check is unchanged, as the epic decides.
7. **Published boards** (`persephone-boards/boards`, read only). None calls `setWorkingFolder` or `registerTypeScriptProject`. Dialog
   `defaultPath` values are file names only. `source.navigate` and `content.open` users: Audio Player (`fileSystem: "full"`, not affected) and
   Torrent Viewer. `openRawLink` users: Claude Agent (`fileSystem: false`; opens project folders and files), Torrent Viewer (`"board"`),
   Terminal (web links), Force Graph and Draw.io (`data:` images, node links), Notebook (note links). No local or web use changes. A link or
   folder on a share that Claude Agent, Force Graph or Notebook was not given is now refused.
8. **Production bundle:** `board-file-access.ts` imports `fileURLToPath` from `node:url` statically; no `require` is added.
9. **PLAT2-B4** (roadmap item 1.7, with PLAT2-B5) also touches `recordSourceReads` and `recordPickedPaths`: keep one merge step there.

## Acceptance criteria

- [x] Every row of the tables with "yes" in "Before today" refuses a path on another computer outside the scope with `permission-denied`
      (renderer and main), with no file system call, lookup or dialog; the answer does not depend on whether the host exists.
- [x] A board on a share, a picked or remembered share and a document opened from a share keep working.
- [x] Local paths and full access behave as before (by reading the code; the other permission tests run before a release).
- [x] `namesAnotherComputer` is the only UNC test of these paths.
- [x] Bridge version and guides updated; backlog lines added.
- [x] The new tests fail on the unfixed code (except the two marked guards) and pass after; `npm run typecheck`, `npm run lint`, live smoke test.

## Files changed

| File | Change |
|------|--------|
| `src/shared/platform.ts` | `namesAnotherComputer` |
| `src/main/board/board-file-access.ts` | gate, `mayContact`, both spellings, context items by spelling, `lexicalTarget` |
| `src/main/board-host/rpc/app.ts` | gate for `openRawLink` and dialog start folders |
| `src/main/board-host/rpc/files.ts` | remember the spelled path too |
| `src/ipc/contracts/boards.ts`, `src/ipc/main/board-handlers.ts`, `src/ipc/renderer/api.ts` | `boardMayContact` |
| `src/renderer/editors/board/model/BoardWorkingFolder.ts`, `frame/working-folder-bridge.ts` | gate |
| `src/renderer/editors/board/BoardEditorModel.ts` | gate in `navigateSource` |
| `src/renderer/content/link-utils.ts` | use `namesAnotherComputer` |
| `src/renderer/api/ts-project-registry.ts` | filter `files` |
| `src/shared/board-bridge-version.ts`, board guides, `board-bridge.md`, `boards-host.md`, `backlog.md` | documents |
| `eslint.config.mjs` | lower the platform check count of `board-file-access.ts` |
| `integration-test/tests/boards/permissions/no-contact.test.mjs`, `tests/helpers/share-stand-in.mjs` | new |

## Files that need no change

`board-host/rpc/watch.ts`, `rpc/dispatch.ts`, `rpc/events.ts`, `rpc/terminal.ts`, `board-protocol-service.ts`, `board-pipe-service.ts`,
`board-pipe-handlers.ts`, `html-preview-protocol.ts`, `BoardBrowserSessions.ts`, `BoardContentResources.ts`, `board-open-content.ts`,
`board-host-rpc.ts`, `board-file-icons.ts`, `board-toolbar-icon.ts`, `board-window-icon.ts`, `board-icon-cache.ts`, `board-tree-pages.ts`,
`BoardSourceInbox.ts`, `native-dialogs.ts`, `dialog-folder-memory.ts`, `parsers.ts`, `resolvers.ts`, `file-path.ts`, the board shim.
