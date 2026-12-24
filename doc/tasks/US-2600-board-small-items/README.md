# US-2600: Small items of the board area

Epic: [EPIC-279](../../epics/EPIC-279.md). Source: sections "Small items" and "Open refactorings of the first round" of
[14-board-editor.md](../../reviews/code-review-2026-12-24/14-board-editor.md).

## Goal

Close the small items of area 14 that are still open and need only a few lines. Record the larger or doubtful ones in the backlog.

## Background

### Triage against today's code

| Item | State | Action |
|------|-------|--------|
| `themes` permission vs the `theme.cycle` event | Open (`board-host-router.ts`: `"theme.cycle"` has no gate) | Backlog + one guide sentence |
| Copy/Cut on a password field | Open | US-2594 |
| `BoardWorkingFolder.set` overtaking calls | Open | Step 1 |
| Failed Excalidraw migration remembered | **Fixed** (`board-settings-bridge.ts`: `.catch` clears the promise) | None |
| `BoardSettingsStore` invalid JSON until reload | **Fixed** (`WatchedDataFile` keeps the bad file aside at start and re-reads in `ensureRead`) | None |
| Setting named `constructor` | **Fixed** (levels are built with `bareLevel`) | None |
| Unused `_manifest`; folder name in the Boards panel | Open | Step 2 |
| Panel's own containment rule | Open, only in `listToolsets` | Step 3 |
| Unused exports of `board-permission-copy.ts` | Open | Step 4 |
| Icon limit written twice | Open | Step 5 |
| JSON clone written twice; three lists of theme methods | Open | Step 6 |
| Failed board start leaves a blank page | Open (`BoardWebview.onMount`, `BoardHostView.preflightWebview`) | Step 7 |
| "30 seconds" in `chrome-bridge.ts` | Open. It is the timeout error text, not a comment; the discard timeout is 3 s | Step 8 |
| `bridge-versions.md` entry for 1.78.0 | **Fixed** (the entry exists) | None |
| `storage.delete`, `storage.keys`, `getTokens`, `preserveColors` docs | Open | Step 9 |
| `BoardStatusBarItems` / `BoardToolbarControls` dead code | Open | US-2593 |
| Orphan comments, `contentHostError` comment, broken characters | Open | US-2592 |
| `BoardNotificationFocus` copy | Open; backlog row already exists | None (see Concerns) |
| EDC-8 shared state half; BED-4 | Open | Backlog |

### Owners and helpers to reuse

- `src/renderer/core/utils/latest-request.ts` `LatestRequest`: "the latest request wins".
- `src/renderer/editors/board/board-identity.ts` `boardIdentity`: board names for shell surfaces. `PageTabsView.ts` already uses
  `boardIdentity.displayName(root, boardIdentity.manifestName(root))`.
- `src/renderer/api/boards/board-panel-discovery.ts` `isBoardPanelRootInside`: the containment rule of the Boards panel (`BoardRoot` keys).
- `src/shared/board/board-call-route.ts`: the board theme method names.
- `editorRaiser(model)` (`src/renderer/api/dialogs/agent-visibility.ts`), `api.appendBoardLog`: how a board editor reports a failure.

## Implementation plan

US-2600 runs last in the epic: search by symbol, line numbers will have moved.

### 1. Working folder: the last call wins

`src/renderer/editors/board/model/BoardWorkingFolder.ts`. Import `LatestRequest` from `../../../core/utils/latest-request`.
Add `private readonly latest = new LatestRequest();`. In `set`:

```ts
// before
if (path === null || path === undefined) {
    this.declaration = undefined;
    return;
}
// ... type and absolute-path checks (unchanged)
const stat = await appFs.stat(path);
if (!stat.exists) throw ...;
if (!stat.isDirectory) throw ...;
this.assertCurrent(context, session, isTrusted);
this.declaration = { value: path, generation: context.generation, frame: context.frame };

// after
if (path === null || path === undefined) {
    this.latest.cancel();
    this.declaration = undefined;
    return;
}
// ... type and absolute-path checks (unchanged)
await this.latest.run(
    async () => {
        const stat = await appFs.stat(path);
        if (!stat.exists) throw new Error(`setWorkingFolder(): directory does not exist: ${path}`);
        if (!stat.isDirectory) throw new Error(`setWorkingFolder(): path is not a directory: ${path}`);
    },
    () => {
        this.assertCurrent(context, session, isTrusted);
        this.declaration = { value: path, generation: context.generation, frame: context.frame };
    },
);
```

`clear()` also calls `this.latest.cancel()`. An overtaken call resolves without effect, also when its folder does not exist.

US-2596 adds a permission check to this method. Keep it before the `stat`: a synchronous check goes before `this.latest.run`, an asynchronous
one goes into the `load` function above the `stat`.

### 2. Boards panel: a permitted board is listed by its name

a. `src/renderer/editors/board/board-identity.ts`: add to `BoardIdentity`

```ts
/** The board's name: translated when a pack has it, else the manifest name, else the folder name. */
public name(root: string): string {
    return this.displayName(root, this.manifestName(root));
}
```

In `warm`, notify after the manifest name is stored: a table that another surface already resolved publishes no event.

```ts
// before
this.manifestNames.set(root, manifest.name?.trim() || fpBasename(root));
return ensureBoardDisplayText(root, manifest);
// after
const name = manifest.name?.trim() || fpBasename(root);
if (this.manifestNames.get(root) !== name) {
    this.manifestNames.set(root, name);
    for (const listener of this.listeners) listener({ kind: "text", root, reason: "resolve" });
}
return ensureBoardDisplayText(root, manifest);
```

b. `src/renderer/ui/tabs/PageTabsView.ts`: replace `boardIdentity.displayName(root, boardIdentity.manifestName(root))` by `boardIdentity.name(root)`.

c. `src/renderer/editors/board/BoardsTreeView.ts`:
- Delete the fields `warmedRoots` and `manifests`, the method `warmBoard`, its loop in `projectNodes`, and the imports of
  `board-display-text`, `readBoardManifest` and `NormalizedBoardManifest`. Import `boardIdentity` from `./board-identity`.
- In `onMount` replace the `onBoardDisplayTextChanged` subscription:

```ts
this.own(boardIdentity.onChanged((event) => {
    if (event.kind === "text") this.tree?.update(this.treeProps());
}));
```

- In `projectNodes`, `label:` becomes:

```ts
// An untrusted board does not choose what the list calls it.
label: this.props.isBoardTrusted?.(root) === false ? fpBasename(root) : boardIdentity.name(root),
```

d. `src/renderer/api/boards/board-display-text.ts`: remove the unused parameter.

```ts
// after
export function boardDisplayText(root: string, key: string, english: string): string {
```

Remove the second argument at every call (`boardSettingsDisplayName` in the same file, `board-editor-source.ts`, `request-board-trust.ts`,
`creatable-items.ts`, `board-identity.ts`, `board-shortcut.ts`, `board-window-identity.ts`, `BoardSecondaryView.ts`, `BoardInfoEditorView.ts`,
`BoardSettingsSection.ts`). `npm run typecheck` finds any missed one. Keep the `NormalizedBoardManifest` import: `ensureBoardDisplayText` uses it.

### 3. One containment rule

`src/renderer/editors/board/BoardsPanelEditorModel.ts`, `listToolsets`:

```ts
// after
listToolsets(): Array<{ root: string; name: string }> {
    const rootPath = this.rootPath;
    if (!rootPath) return [];
    return registeredTools.toolsets
        .filter(toolset => isBoardPanelRootInside(rootPath, toolset.root))
        .map(toolset => ({ root: toolset.root, name: toolset.name }));
}
```

Import `isBoardPanelRootInside` as a value from `../../api/boards/board-panel-discovery` (the file imports only a type from it today).

### 4. Unused exports

`src/renderer/api/boards/board-permission-copy.ts`: delete `LEGACY_PERMISSION_EXPLANATION`, `legacyBoardDeprecationWarning`,
`legacyBoardsDeprecationToast` and `FULL_ACCESS_DETAIL`. Keep the two `...ForUi` functions and all message keys (the views use them).

### 5. One icon limit

`src/ipc/board-bridge/frame-protocol.ts`: add `/** Most file names in one `fileIcons` request. */ export const BOARD_FILE_ICONS_MAX_NAMES = 500;`.
Use it in `src/board-shim/icons-api.ts` (replaces `FILE_ICONS_BATCH`) and `src/renderer/editors/board/board-file-icons.ts` (replaces `MAX_NAMES`).

### 6. One JSON clone and one list of theme methods

a. New `src/shared/board/board-theme-json.ts`: move the body of `cloneBoardJson` from `src/board-shim/themes-api.ts` unchanged (messages
"persephone.themes accepts ...") and export it under the same name. No imports. Use it in `themes-api.ts` and in
`src/renderer/api/boards/board-host-rpc.ts` (delete `cloneJson` there). `board-manifest-projection.ts` and `board-storage.ts` have their own
clones with other rules: leave them.

b. `src/shared/board/board-call-route.ts`:

```ts
const THEME_METHOD_NAMES = [
    "list", "get", "current", "derive", "contrast", "fork", "file", "save", "rename", "delete", "apply", "preview", "endPreview",
] as const;
export type BoardThemeMethod = (typeof THEME_METHOD_NAMES)[number];

export function isBoardThemeMethod(method: string): method is BoardThemeMethod {
    return (THEME_METHOD_NAMES as readonly string[]).includes(method);
}
```

`BOARD_THEME_METHODS` goes (its only reader is `board-host-rpc.ts`).

c. `board-host-rpc.ts`: in `handleBoardThemes` use `if (!isBoardThemeMethod(method)) throw ...` with the same message, and replace the switch:

```ts
function invokeThemeMethod(method: Exclude<BoardThemeMethod, "current">, callArgs: unknown[]): unknown {
    return Reflect.apply(app.themes[method], app.themes, callArgs);
}
```

`method` is checked against the list first, so no other member of `app.themes` can be reached.

d. `themes-api.ts`: make the compiler compare the `BoardThemes` type with the list (type only, after the `BoardThemes` declaration):

```ts
type Assert<T extends never> = T;
export type BoardThemesDrift = Assert<Exclude<keyof BoardThemes, BoardThemeMethod> | Exclude<BoardThemeMethod, keyof BoardThemes>>;
```

### 7. A board that cannot start says so

a. `src/shared/i18n/en/board.ts`: `startFailed: { message: "This board could not be started: {error}" },`.

b. New `src/renderer/editors/board/report-board-start-failure.ts` (the one owner of this report):

```ts
export function reportBoardStartFailure(model: BoardEditorModel, boardRoot: string, error: unknown): void {
    const reason = errMessage(error);
    void api.appendBoardLog(boardRoot, "error", `The board could not be started: ${reason}`).catch((): void => undefined);
    void ui.notify(t("board.startFailed", { error: reason }), "error", undefined, editorRaiser(model));
}
```

c. `BoardWebview.onMount`:

```ts
// before
void this.composition.start();
// after
void this.composition.start().catch((error: unknown) => {
    if (this.session?.isAlive) reportBoardStartFailure(this.props.model, this.props.boardRoot, error);
});
```

d. `BoardEditorView.ts`, `BoardHostView.preflightWebview`:

```ts
private async preflightWebview(): Promise<void> {
    try {
        const permitted = await requestBoardTrust(this.props.boardRoot, () => !this.isDisposed);
        if (permitted && !this.isDisposed) this.webview.mount();
    } catch (error: unknown) {
        if (!this.isDisposed) reportBoardStartFailure(this.model, this.props.boardRoot, error);
    }
}
```

The page keeps its toolbar, so the editor switch and **Reload board** stay available. Secondary views go through `BoardWebview`.

### 8. Timeout text

`src/renderer/editors/board/frame/chrome-bridge.ts`, `requestSave`:

```ts
const seconds = discard ? 3 : 30;
// ...
timeoutMs: seconds * 1_000,
timeoutError: () => new Error(`The board did not finish ${discard ? "discarding" : "saving"} within ${seconds} seconds.`),
```

### 9. Documentation gaps (text written at the end of the epic)

- `assets/guides/agents/boards/services.md` and `assets/guides/boards/bridge.md`: `storage.delete(key)` resolves `true` when the key existed,
  else `false`; `storage.keys()` resolves the sorted keys.
- `assets/guides/agents/boards/theme-and-assets.md` and `assets/guides/boards/theme-and-layout.md`: `getTokens()` (and `tokens`) is the map of
  the metric `--p-*` variables (spacing, gap, radius, size, font); they do not change with the theme.
- `doc/architecture/board-bridge.md`: `getTheme()` is live; `getTokens()` is constant.
- `assets/guides/agents/boards/toolbar-and-footer.md`: replace "`preserveColors: true` renders SVG through an image; raster files also render
  through an image" by "`preserveColors: true` keeps the SVG's own fills and strokes (the SVG is still rebuilt inline); raster files render
  through an image".
- `assets/guides/agents/boards/permissions.md`, row `themes`: add that `Ctrl+Alt+]` / `Ctrl+Alt+[` pressed in a board switch the app theme
  with or without this permission.
- `assets/guides/boards/getting-started.md`, Boards panel: a permitted board is listed by its manifest name (translated when available), an
  untrusted one by its folder name.

### 10. Backlog

Add to `doc/tasks/backlog.md`, section "Architecture Improvements", a block "Follow-ups from EPIC-279 (board editor)":

- [ ] **A board without `themes` can still cycle the app theme** by sending `theme.cycle` (no gate in `board-host-router.ts`). Harmless. The
  shim shares the board's realm, so the host cannot tell the user's key from the board's; a gate would break the shortcut inside boards. A real
  fix catches the key in main for the frame. (US-2600)
- [ ] **BED-4: Board Info as sections.** `BoardPropsInfo` holds the normalized manifest plus trust, install, source and service facts; the view
  is a list of section functions. Effort M; do it when Board Info next gains a field.
- [ ] **EDC-8, shared state half:** a board's shared state still lives in `BoardEditorModel`. It is small and works.
- [ ] **Tools & Editors lists name a board by its folder** (`boardIdentity.displayName(root)` in `EditorsTreeView`, `EditorCategoriesView`,
  `EditorCategoriesPopoverView`) while tabs and the Boards panel use the manifest name. (US-2600)
- [ ] **An unreadable `.boards` folder leaves the Boards panel blank,** without a message. (US-2426)

## Tests

One behavior here can be reached by a UI test: the name in the Boards panel.

**Rewrite** `integration-test/tests/sidebar/boards-discovery/boards-discovery.test.mjs`, test "Boards panel discovers direct .boards entries
without granting trust and refreshes live". The fixture `boards/boards-discovery/workspace/.boards/sample` already has the manifest name
"Discovered Sample"; no fixture change. Reuse `listedRoots`, `openBoardContextMenu`, `trustFixtureBoard`, `untrustBoard`.

- Before trust (unchanged, plus one line): the untrusted row contains "sample"; `expect(untrustedRow.text).not.toContain("Discovered Sample")`.
- After **Trust Board**: wait with `ctx.waitFor` until the `[data-name=boards-board]` row texts contain "Discovered Sample" and "Trusted Outside";
  assert that "Discovered Sample" is there once and no row equals "sample".
- Use `openBoardContextMenu(ctx, "Discovered Sample")` for **Untrust**.
- Fails on today's code: after trust the row still reads "sample".
- Run: `npm run test:ui -- --area sidebar/boards-discovery --test "discovers direct"`.

No test for the other items:

- Working folder order: two `stat` calls cannot be made to finish out of order from outside.
- Start failure: no input from outside makes `registerBoard` or `registerBoardFrame` reject. Check once in the live smoke with a temporary
  `throw` at the start of `BoardFrameSession.start` (toast, board log line, toolbar present), then remove it.
- Timeout text: the result of the discard request is ignored, so the discard text is never shown.
- Containment rule: it differs only on a case-sensitive file system.
- Steps 4 to 6: no behavior change. Live smoke: open a board that uses `persephone.icons.forFiles` and `persephone.themes.list()`.

## Test results

The rewritten test is in place. Run on the unfixed code on 2026-12-24 (`--area sidebar/boards-discovery --test "discovers direct"`, 0 skipped):

| Test | Result | Reason |
|------|--------|--------|
| Boards panel discovers direct .boards entries without granting trust and refreshes live | FAILED, as expected | After **Trust Board** the permitted rows stay `["sample", "trusted-outside"]`; the wait for "Discovered Sample" and "Trusted Outside" times out |

The assertions before the wait passed: the untrusted row reads "sample" and is light.

### Implementation (2026-12-24)

After the fix (`--area sidebar/boards-discovery --test "discovers direct"`): 1 passed, 0 failed, 0 skipped.

Steps 1 to 8 and 10 are done. Step 9 (guides) and the `key-files/boards-editor.md` line are written at the end of the epic.
`npm run typecheck` and `npm run lint` pass.

Deviations:

- `board-host-rpc.ts`: a refused theme argument or result now says "persephone.themes accepts ...", the text of the shared clone. The host's own
  "Theme bridge accepts JSON arrays only." for a non-array argument list stays.
- Backlog: the two table rows that US-2596 added (link to a share, images of a board-made document) are merged into the new block and into the
  EPIC-275 line. The Explorer rename of a simple or stream board's file is already covered by the EPIC-130 line ("non-content-host boards follow a
  moved source file"), so no line was added.

Not verified live: the start failure report (step 7), the smoke of `persephone.icons.forFiles` and `persephone.themes`
(steps 4 to 6).

## Concerns and decisions

- **No `BOARD_BRIDGE_VERSION` bump.** `window.persephone` does not change. Step 1 changes only which of two racing calls wins, as the guides
  already describe. Step 6 keeps the messages a board can receive. No `bridge-versions.md` entry.
- **`LatestRequest`, not a queue.** A queue would let one hanging `stat` (a slow share) hold back every later call.
- **Untrusted boards keep the folder name** in the list, so an unreviewed manifest cannot pose as another board there. With a language pack an
  untrusted board was listed by its translated name before; it now shows the folder name.
- **`theme.cycle` stays ungated:** the reason is in the backlog line.
- **`BoardNotificationFocus` is not merged.** The two classes differ in caching, in the liveness check and in how a tab is switched; one home
  needs an interface and two adapters. The existing backlog row stays.
- **A failed start gets a toast, not a placeholder page:** the case is rare and the toolbar already offers a way out. US-2598 owns placeholders.
- **A failed frame rebuild after a grant change** (`BoardFrameSession.applyGrant`) stays as it is: it is not the start path of this item.
- **New English message:** `board.startFailed` = "This board could not be started: {error}" (for the 17 language packs).
- **Published boards** (`persephone-boards`): none calls `setWorkingFolder`; the users of `themes` and `icons.forFiles` see no change.
- **Races:** the reports of step 7 check `isAlive` / `isDisposed` after the wait; step 1 checks the latest request and the frame.
- **Production bundle:** new modules use static imports only.

## Acceptance criteria

- [x] Of two `setWorkingFolder` calls the later one decides the value; `null` cancels a waiting call.
- [x] A permitted board has the same name in the Boards panel and on its tab; an untrusted one shows its folder name.
- [x] A board whose start throws shows a toast and writes a board log line.
- [x] One icon limit, one theme JSON clone, one list of theme method names; no unused export in `board-permission-copy.ts`.
- [x] The guide gaps of step 9 and the backlog lines of step 10 are written.
- [x] `npm run typecheck` and `npm run lint` pass; the rewritten discovery test passes.
- [x] `doc/architecture/key-files/boards-editor.md` names `report-board-start-failure.ts`.

## Files changed

| File | Change |
|------|--------|
| `src/renderer/editors/board/model/BoardWorkingFolder.ts` | Latest call wins |
| `src/renderer/editors/board/board-identity.ts` | `name(root)`, notify on manifest name |
| `src/renderer/editors/board/BoardsTreeView.ts` | Names from `boardIdentity` |
| `src/renderer/ui/tabs/PageTabsView.ts` | Uses `boardIdentity.name` |
| `src/renderer/api/boards/board-display-text.ts` and its callers (step 2d) | Unused parameter removed |
| `src/renderer/editors/board/BoardsPanelEditorModel.ts` | `isBoardPanelRootInside` |
| `src/renderer/api/boards/board-permission-copy.ts` | Unused exports removed |
| `src/ipc/board-bridge/frame-protocol.ts`, `src/board-shim/icons-api.ts`, `src/renderer/editors/board/board-file-icons.ts` | One limit |
| `src/shared/board/board-theme-json.ts` (new), `src/shared/board/board-call-route.ts` | One clone, one list |
| `src/board-shim/themes-api.ts`, `src/renderer/api/boards/board-host-rpc.ts` | Use them |
| `src/renderer/editors/board/report-board-start-failure.ts` (new), `BoardWebview.ts`, `BoardEditorView.ts` | Start failure report |
| `src/shared/i18n/en/board.ts` | `startFailed` |
| `src/renderer/editors/board/frame/chrome-bridge.ts` | Timeout text |
| `integration-test/tests/sidebar/boards-discovery/boards-discovery.test.mjs` | Rewritten assertions |
| Guides and docs of steps 9 and 10, `doc/architecture/key-files/boards-editor.md` | Text |

## Files that need no change

- `api/board-settings/BoardSettingsStore.ts`, `board-settings-bridge.ts`: the three items are fixed.
- `frame/board-notification-focus.ts`, `editors/browser/browser-notification-focus.ts`: backlog.
- `frame/board-host-router.ts`, `board-shim/frame-behaviours.ts`: `theme.cycle` stays.
- `src/shared/board-bridge-version.ts`, `assets/guides/agents/boards/bridge-versions.md`: no bump; the 1.78.0 entry exists.
- `src/main/board-host/rpc/app.ts`: it uses only `boardThemeMethodOf`.
