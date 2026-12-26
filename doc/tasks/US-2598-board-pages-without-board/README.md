# US-2598: Board pages without a board; bundled boards in Board properties

Epic: [EPIC-279](../../epics/EPIC-279.md). Findings: BED-B7, BED-B8, BED-B9, BED-B13 of
[14-board-editor.md](../../reviews/code-review-2026-12-24/14-board-editor.md).

## Goal

A board page that cannot show its board says why, keeps the page toolbar with the editor switch, and offers a way out. Board properties of a bundled
board says "Bundled with Persephone" and offers Disable / Enable. A catalog screenshot
shows either the image or the placeholder, never both.

## Background

Paths are under `src/renderer/` unless they start with another folder. All four findings were checked in the current code and still hold.

### Registry refresh (BED-B7): dropped

Not reproduced on the unfixed code (see Test results). No change to `custom-editor-registry.ts`.

### Placeholder pages (BED-B8)

- `editors/board/BoardEditorView.ts`, `syncBranch`: keys `not-found`, `untrusted`, `content-error`, or the running board. Only `BoardHostView` has a
  toolbar (`BoardToolbarView`, which holds the `SwitchWidgetView`). The view already subscribes `boardRegistry.subscribeMembership(this.syncBranch)`.
- A disabled bundled board is in `boardRegistry`'s `disabledByKey`, not in `byKey`: `isPermitted` is false, `isBundled` is true. The view shows
  "untrusted", and `request-board-trust.ts` returns `false` at once for a bundled board, so **Trust board** does nothing. In a standalone board window
  `requestBoardModeTrust` even closes the window.
- Owner of the switch: `api/boards/board-registry.ts` `setBundledDisabled(id, disabled)` (used by the Tools & Editors Disable / Enable menu through
  `api/creatable-items.ts`; no confirmation). The setting `disabled-bundled-boards` is synced to main, main publishes a new snapshot, and the
  membership event fires.
- `editors/base/PageToolbarView.ts` `PageToolbarView` holds history buttons and `SwitchWidgetView`. `editorCatalog.switchCandidates` adds the current
  editor when no source lists it, so the widget also appears for a disabled or untrusted board. For a board model the built-ins come from
  `findCompatibleEditors()`; a folder page uses `candidatesForFolder`.
- The switch already moves the document: content boards through `boardContentHostStrategy` (`editors/board/editor-switch-strategies.ts`,
  `transferHostInto`, same `TextFileModel`, unsaved text kept); simple and stream boards through `rebuildEditorOverFile`, which asks about unsaved
  state. No strategy changes.
- A page that restores as "not found" or "untrusted" keeps its unsaved text: `BoardContentEditorModel.restore` restores the host from the draft.

### Board properties (BED-B9)

- `editors/board-info/BoardInfoEditorView.ts` `renderProperties`: the badge is `trustedButReplaced ? ... : boardRegistry.isTrusted ? "Trusted" :
  "Not trusted"`; the action row always has Uninstall or Unregister. For a disabled bundled board there is no permission snapshot, so the block
  "Not trusted — no permissions granted" shows too.
- `api/boards/board-lifecycle.ts` `unregister()` returns `true` for a bundled board and does nothing. `app.boards.unregisterBoard`
  (`api/boards.ts`) therefore succeeds silently. The finding and the brief name `app.boards.unregister` and a Board Info facade `unregister`: the real
  member is `app.boards.unregisterBoard`, and `scripting/api-wrapper/BoardInfoEditorFacade.ts` has **no** unregister method (its help points to
  `boards.unregisterBoard`). One fix in `boardLifecycle.unregister` covers the agent.
- Other callers of `unregister`: `BoardInfoEditorModel.unregister` (button hidden for bundled after this task), `request-board-trust.ts`
  `removeBoard` (bundled returns earlier), `editors/tools-hub/EditorsTreeView.ts` (trusted boards only).
- `BoardInfoEditorModel` already reloads the properties on every `boardRegistry.subscribe` event.

### Screenshot (BED-B13), read from the code

`editors/board-info/BoardScreenshotView.ts` appends both the `<img>` and the icon `<svg>`. `applyVisibility` sets `image.hidden = !showImage`, but the
image has inline `display: block`, which beats `hidden`; and it removes `hidden` from the icon when the image **is** shown. No CSS file styles this
view. So today:

| State | Painted today | After this task |
|---|---|---|
| Loading | empty image box and the icon beside it | image element only (empty box, panel background) |
| Loaded | image and the icon beside it | image only |
| Failed | empty image box; the icon has a `hidden` attribute that the fix no longer relies on | icon only, centered |
| No URL | `src=""`, fails at once, then as Failed | icon only (callers normally create no view without a URL) |

## Implementation plan

### 1. Dropped (BED-B7 not reproduced)

The step numbers below are unchanged.

### 2. One name for "disabled bundled board" (`api/boards/board-registry.ts`)

```ts
/** A bundled board that the user turned off: still known as bundled, but not permitted. */
isDisabledBundled(root: string): boolean {
    const key = BoardRoot.tryFrom(root)?.key;
    return !!key && !this.index.byKey.has(key) && this.index.disabledByKey.has(key);
}
```

### 3. `editors/board/DisabledBoardView.ts` (new)

Copy the shape of `UntrustedBoardView.ts` (same panel, warning icon, one primary button). Props: `{ name: string; onEnable: () => void }`.
Title `t("board.disabledTitle")`, message `t("board.disabledMessage", { name })` (set in `onMount` and `onUpdate`), button
`name: "board-enable"`, `children: t("shell.enable")`.

### 4. `editors/board/BoardEditorView.ts`

1. Import `PageToolbarView` (`../base/PageToolbarView`), `DisabledBoardView`, `boardDisplayText` / `boardMetadataKeys`
   (`../../api/boards/board-display-text`), `fpBasename` (`../../core/utils/file-path`).
2. Add a local wrapper beside `ContentErrorView`:

```ts
type PlaceholderBody = BoardNotFoundView | UntrustedBoardView | DisabledBoardView | ContentErrorView;

/** A page without a running board: the page toolbar (history, editor switch) over the reason. */
class BoardPlaceholderView extends VanillaView<{ model: BoardEditorModel }> {
    public constructor(model: BoardEditorModel, public readonly body: PlaceholderBody) {
        super({ model }, createPanelElement({ name: "board-placeholder", direction: "column", flex: true, width: "100%" }));
    }

    protected onMount(): void {
        const toolbar = this.child(new PageToolbarView({ model: this.props.model, name: "board-placeholder-toolbar", borderBottom: true }));
        this.child(this.body);
        this.root.append(toolbar.root, this.body.root);
        toolbar.mount();
        this.body.mount();
    }
}
```

3. `type BranchView = BoardPlaceholderView | BoardHostView;`
4. In `syncBranch` the key gets one branch before "untrusted":

```ts
// before
: !boardRegistry.isPermitted(selectedRoot)
    ? "untrusted"
// after
: boardRegistry.isDisabledBundled(selectedRoot)
    ? "disabled"
    : !boardRegistry.isPermitted(selectedRoot)
        ? "untrusted"
```

5. `createBranch` wraps the three placeholder views in `new BoardPlaceholderView(this.model, ...)` and adds `"disabled"`:
   `new DisabledBoardView({ name: this.boardName(selectedRoot), onEnable: () => this.enableBoard(selectedRoot) })`.

```ts
private boardName(root: string): string {
    const bundled = boardRegistry.bundled().find((board) => BoardRoot.from(board.root).equals(root));
    const name = bundled?.manifest.name?.trim() || fpBasename(root);
    return boardDisplayText(root, undefined, boardMetadataKeys.name, name);
}

private enableBoard(root: string): void {
    const id = boardRegistry.bundledId(root);
    if (id) boardRegistry.setBundledDisabled(id, false);
}
```

6. `updateActiveBranch`: start with `const body = branch instanceof BoardPlaceholderView ? branch.body : branch;` and run the existing `instanceof`
   checks and `update` calls on `body`; add the `DisabledBoardView` case.

Nothing else is needed for Enable: the membership event changes the key to the running board, `BoardHostView` mounts, `requestBoardTrust` answers true
for an enabled bundled board, and the same content host serves the same text. `requestBoardModeTrust` runs for "untrusted" only, so a standalone window
with a disabled board stays open and offers Enable.

### 5. Name of a disabled board in the switch (`api/boards/board-editor-source.ts`, `describe`)

Without a registry entry the segment shows the folder name. Use the bundled manifest (import `boardRegistry`):

```ts
if (!match) {
    const bundled = boardRegistry.bundled().find((board) => BoardRoot.from(board.root).equals(root));
    const name = bundled?.manifest.editorName || bundled?.manifest.name?.trim();
    const label = name || fpBasename(root);
    return { label, boardRoot: BoardRoot.from(root).path };
}
```

An untrusted board keeps the folder name: nothing of its manifest is shown in the switch.

### 6. Agent view of the state (`scripting/api-wrapper/BoardEditorFacade.ts` and types)

- `api/types/board-editor.d.ts`: `BoardRenderState = "trusted" | "bundled" | "disabled" | "untrusted" | "not-found"`.
- `renderState`: after the not-found check add `if (boardRegistry.isDisabledBundled(state.boardRoot)) return "disabled";`
- `restricted()`: unchanged. A restriction would block every member, `renderState` included, so an agent could not read `disabled`; a disabled
  page runs no board content, so there is nothing to protect.
- `scripting/api-wrapper/board-editor-facade-definitions.ts`: add `disabled` to the `renderState` property text.

### 7. Board properties of a bundled board

`editors/board-info/BoardInfoEditorModel.ts`:

- `BoardPropsInfo`: add `isDisabled?: boolean`; in `loadProperties` set `isDisabled: boardRegistry.isDisabledBundled(root)` beside `isBundled`.
- Add:

```ts
setBundledEnabled(enabled: boolean): void {
    const root = this.state.get().props?.root;
    const id = root ? boardRegistry.bundledId(root) : undefined;
    if (id) boardRegistry.setBundledDisabled(id, !enabled);
}
```

`editors/board-info/BoardInfoEditorView.ts`, `renderProperties`:

- Badge: when `info.isBundled`, text `t(info.isDisabled ? "board.bundledWithPersephoneDisabled" : "board.bundledWithPersephone")`, color `warning`
  when disabled, else `success`. Otherwise unchanged.
- The "not trusted" block: add `&& !info.isBundled` to its condition. Add after it: when `info.isBundled && !info.permissions &&
  info.proposedPermissions`, show the title `t("board.proposedPermissions")` and `this.permissionList(info.proposedPermissions, false, displayName)`.
- Actions: append **Open board** only when `!info.isDisabled` (a disabled board has no editor to switch to). When `info.isBundled`, the second button
  is `{ name: info.isDisabled ? "board-info-enable" : "board-info-disable", children: t(info.isDisabled ? "shell.enable" : "shell.disable"),
  onClick: () => props.model.setBundledEnabled(!!info.isDisabled) }`; otherwise the existing Uninstall / Unregister button.

No confirmation, as in Tools & Editors. After Disable the page stays on Board properties, reloads by the registry event, and shows the disabled badge
with **Enable**. Other pages that show the board switch to the disabled placeholder.

`scripting/api-wrapper/BoardInfoEditorFacade.ts`:

- `BOARD_INFO_ELEMENTS`: add `board-info-disable` ("Disable a bundled board.") and `board-info-enable` ("Enable a disabled bundled board."),
  where "properties mode, action row".
- `properties`: add `...(properties.isBundled ? { isBundled: true, isDisabled: !!properties.isDisabled } : {})`; add `readonly isBundled?: boolean;`
  and `readonly isDisabled?: boolean;` to `IBoardInfoProperties` in `api/types/board-info-editor.d.ts`.
- `BOARD_INFO_HELP`: add "A bundled board cannot be unregistered or uninstalled; use the board-info-disable button."

### 8. Unregister of a bundled board fails clearly (`api/boards/board-lifecycle.ts`)

```ts
// before
if (boardRegistry.isBundled(root)) return true;
// after
if (boardRegistry.isBundled(root)) {
    throw new Error(`"${root}" is bundled with Persephone and cannot be unregistered. Disable it instead.`);
}
```

English literal, as the other script errors of this file. Update the doc comment of `unregisterBoard` in `api/types/boards.d.ts`: "Throws for a
bundled board."

### 9. Screenshot shows one element (`editors/board-info/BoardScreenshotView.ts`)

- `onMount`: create both elements, keep the listener, do not append them (`this.lastUrl` stays unset).
- `onMount` and `onUpdate` call `applyContent(props)`; the URL is assigned only when it changes, so an update does not reload or re-fail the image:

```ts
private applyContent(props: BoardScreenshotViewProps): void {
    if (props.url !== this.lastUrl) {
        this.failed = false;
        this.lastUrl = props.url;
        if (props.url) this.image.src = props.url;
        else this.image.removeAttribute("src");
    }
    this.applyVisibility();
}

private applyVisibility(): void {
    const showImage = Boolean(this.props.url) && !this.failed;
    this.root.replaceChildren(showImage ? this.image : this.placeholder);
}
```

- Remove the URL handling from `onUpdate` (it moved), and every use of the `hidden` attribute.

### 10. Messages (`src/shared/i18n/en/board.ts`)

| Key | Text |
|---|---|
| `board.disabledTitle` | This board is disabled |
| `board.disabledMessage` | {name} is turned off. Enable it to use it on this page. |
| `board.bundledWithPersephone` | Bundled with Persephone |
| `board.bundledWithPersephoneDisabled` | Bundled with Persephone (disabled) |

Reused: `shell.enable`, `shell.disable`, `board.proposedPermissions`. The 17 language packs get the four keys at the end of the epic.

## Tests

UI tests only; they have been run on the unfixed code (see Test results). Restart tests declare `requires: ["launch"]`. Generated boards go under
`ctx.fixture("boards/us2598/...")` (write them with `node:fs/promises`, as `tests/boards/permissions/identity/board-identity.test.mjs` does).
Reuse `trustFixtureBoard`, `untrustBoard`, `closeBoardPage`, `openBoardPage` (`tests/helpers/boards.mjs`) and `editTrustFile`
(`tests/boards/helpers.mjs`).

### BED-B8, disabled: `tests/boards/bundled/placeholder-pages.test.mjs`

"disabling a bundled board keeps the editor switch and Enable brings the drawing back"

1. Write a minimal drawing (the seed of `tests/boards/excalidraw/excalidraw.test.mjs`) into the work folder, open it, wait for `frameReady` and
   `editorIsMounted`, `editor.app.addImage(...)`, wait for `modified === true`.
2. `app.settings.set("disabled-bundled-boards", [...previous, "excalidraw"])`.
3. Assert: `[data-name="board-placeholder"]` contains `[data-name="page-editor-switch"]` with a second radio; `[data-name="board-enable"]` exists;
   `[data-name="board-trust"]` does not; `editor.renderState` is `disabled`.
4. Click `[data-name="board-enable"]`. Assert: `frameReady`, `elementCount === 2`, `modified === true`, and the file on disk still has one element.
5. Disable again, click the Text segment (selector as in `tests/editors/switching/helpers.mjs` `segment`). Assert: the page content has two elements
   and `modified` is true.
6. Restore the setting in `finally`. Fails today: no placeholder toolbar, no Enable button.

### BED-B8, not found and untrusted: `tests/boards/lifecycle/board-placeholders.test.mjs`

A generated content-host board (`editorKind: "content-host"`, `fileMasks: ["*.us2598c"]`, `editorPriority: 200`).

- "a page whose board folder is gone switches to Text with its unsaved text": trust, open a file, in the frame
  `persephone.host.setContent("unsaved text")`, wait for `modified`; `restartApp` that renames the board folder away. Assert the placeholder has the
  switch; click the Text segment; page content is `unsaved text`, `modified` true, the file on disk unchanged.
- "an untrusted board page switches to Text with its unsaved text": the same, but the mutate step removes the trust record with `editTrustFile`.
- Both fail today: there is no switch on the page. Restore the folder name, untrust and close in `finally`.

The content-error view uses the same wrapper; it has no separate test (a host load failure other than a draft error cannot be forced offline). A
standalone board window shows the same page view; it gets no separate test.

### BED-B9: in `tests/boards/bundled/placeholder-pages.test.mjs`

Two tests: "Board properties of a bundled board offers Disable and Enable" (steps 1, 2 and 4) and "unregistering a bundled board is refused with a
clear error" (step 3).

1. Open a drawing, `[data-name="board-toolbar-more"]` then `text="Board properties"`, wait for `editor.id === "board-info"`.
2. Assert: the page text has "Bundled with Persephone" and not "Not trusted"; `board-info-unregister` is absent; `board-info-disable` is present.
3. `ctx.call("boards.unregisterBoard", [boardRoot])` rejects with a message containing "bundled with Persephone".
4. Click Disable. Assert: editor stays `board-info`, `board-info-enable` shown, `board-info-open` absent, the setting contains `excalidraw`,
   `properties.isDisabled` true. Click Enable: the setting no longer contains it.
5. Fails today: "Not trusted", an Unregister button, and the call succeeds.

### BED-B13: add to `tests/boards/catalog/catalog.test.mjs`

"a catalog screenshot paints the image or the placeholder, never both"

1. As the screenshot test there: refresh the catalog, `boards.installPublished(VERSIONED_ID, { dir })` (not awaited), show the Board Info page.
2. Wait until `[data-type="board-screenshot"] img` is `complete`. In `window.screen.evaluate`, list the tag names of the root's children whose computed
   `display` is not `none` and that have client rects. Assert `["img"]`.
3. `img.dispatchEvent(new Event("error"))`, list again, assert `["svg"]`.
4. Fails today: both lists are `["img", "svg"]` or keep the image. Close the page and remove the work folder.

## Test results

Unfixed code, 0 skipped in every run. Run with `--area boards/bundled`, `boards/lifecycle` or `boards/catalog` plus `--test "<name part>"` (an area
is a folder, not a module file).

| Test | Result on the unfixed code | Reason of the failure |
|---|---|---|
| a Git catalog update during startup keeps folder and stream board pages (BED-B7) | passed twice (8 boards x 300000 entries, then 16 x 400000) | not reproduced; finding dropped, test module deleted |
| disabling a bundled board keeps the editor switch and Enable brings the drawing back | failed | the placeholder has Trust board, no Enable and no editor switch |
| Board properties of a bundled board offers Disable and Enable | failed | no "Bundled with Persephone", no Disable; "Not trusted" and Unregister are shown |
| unregistering a bundled board is refused with a clear error | failed | the call succeeds |
| a page whose board folder is gone switches to Text with its unsaved text | failed | the page offers no editor switch |
| an untrusted board page switches to Text with its unsaved text | failed | the page offers no editor switch |
| a catalog screenshot paints the image or the placeholder, never both | failed | image and icon are both painted, after load and after a load error |

After the fix (0 skipped): `boards/bundled` "bundled board" 3 passed; `boards/lifecycle` "switches to Text with its unsaved text" 2 passed;
`boards/catalog` "screenshot paints" 1 passed. `npm run typecheck` and `npm run lint` pass.

The disable test was adjusted: it chooses the Text segment with `clickSwitch` (the switch also offers Git Diff for a file in a repository) and
closes alerts. Turning a bundled board off under its running frame can make Excalidraw show "The Excalidraw library ... cannot be read
(permission-denied)": main withdraws the grant before the window replaces the frame. Disable in Tools & Editors takes the same path; not changed.

A test that leaves a board page modified must save it before it closes the page: otherwise the "Unsaved Changes" dialog of the cleanup hides the
real failure.

## Concerns and decisions

- **Switch on an untrusted page:** the built-in editors, plus what the catalog already lists for the file (other permitted boards, the "+" entry) and
  the current board as the selected segment. No content of the untrusted board runs.
- **Stream boards over a URL** have no built-in choices (`findCompatibleEditors` needs a local path), so their placeholder has only history buttons.
  No change.
- **Not fixed here:** a stream-host board that is untrusted at restore is built as a plain `BoardEditorModel` (it has no registry entry), and stays in
  that form after Trust until reopened. It is not in the findings; add it to the backlog at completion. No bundled board is stream-host.
- **`BOARD_BRIDGE_VERSION`:** no bump. `window.persephone` and the behavior of a running board do not change.
- **Published boards** (`persephone-boards/boards`): no code calls `unregisterBoard` on a bundled board; only `CLAUDE.md` notes mention the searched
  names. Nothing breaks.
- **Races:** `refresh` writes only as the newest generation (unchanged). The new buttons write a setting synchronously. No new state is written after
  an `await`. No plain `require`.

## Documents to change at completion

- `assets/guides/boards/published-boards.md`, `assets/guides/agents/boards/published-boards.md`, `assets/guides/scripting/api/app-proc-and-boards.md`:
  `unregisterBoard` throws for a bundled board.
- `assets/guides/boards/index.md`: Board properties of a bundled board has Disable / Enable; a disabled board's page offers Enable.
- `assets/guides/agents/boards/theme-and-assets.md`: `renderState` can be `disabled`.
- `doc/architecture/key-files/boards-editor.md`: placeholder pages (`BoardEditorView.ts`, `DisabledBoardView.ts`).

## Acceptance criteria

All met (implemented; the content-error page has no separate test).

- Not-found, untrusted, disabled and content-error pages show the page toolbar; switching moves the document with its unsaved text.
- A disabled bundled board shows "This board is disabled" with Enable, not Trust board; after Enable the board shows with the same text.
- Board properties of a bundled board shows "Bundled with Persephone" and Disable / Enable, never "Not trusted" or Unregister.
- `app.boards.unregisterBoard` of a bundled board fails with a clear message.
- A screenshot view shows the image or the icon, never both.
- `npm run typecheck` and `npm run lint` pass; the new tests pass.

## Files changed

| File | Change |
|---|---|
| `src/renderer/api/boards/board-registry.ts` | `isDisabledBundled` |
| `src/renderer/api/boards/board-editor-source.ts` | name of a bundled board without an entry |
| `src/renderer/api/boards/board-lifecycle.ts` | `unregister` throws for bundled |
| `src/renderer/editors/board/BoardEditorView.ts` | `BoardPlaceholderView`, `disabled` branch |
| `src/renderer/editors/board/DisabledBoardView.ts` | new |
| `src/renderer/editors/board-info/BoardInfoEditorModel.ts` | `isDisabled`, `setBundledEnabled` |
| `src/renderer/editors/board-info/BoardInfoEditorView.ts` | bundled badge and buttons |
| `src/renderer/editors/board-info/BoardScreenshotView.ts` | one child at a time |
| `src/renderer/scripting/api-wrapper/BoardEditorFacade.ts` | `renderState` `disabled` |
| `src/renderer/scripting/api-wrapper/board-editor-facade-definitions.ts` | property text |
| `src/renderer/scripting/api-wrapper/BoardInfoEditorFacade.ts` | elements, `isBundled` / `isDisabled`, help |
| `src/renderer/api/types/board-editor.d.ts`, `board-info-editor.d.ts`, `boards.d.ts` | types and doc comment |
| `src/shared/i18n/en/board.ts` | four messages |
| `integration-test/tests/boards/bundled/placeholder-pages.test.mjs` | new |
| `integration-test/tests/boards/lifecycle/board-placeholders.test.mjs` | new |
| `integration-test/tests/boards/catalog/catalog.test.mjs` | one test |

## Files that need no change

`api/app-startup.ts`, `editors/board/index.ts`, `editors/board/editor-switch-strategies.ts`, `editors/base/PageToolbarView.ts`,
`editors/board/BoardToolbar.ts`, `editors/board/UntrustedBoardView.ts`, `editors/board/BoardNotFoundView.ts`,
`api/boards/request-board-trust.ts`, `api/boards.ts`, `api/creatable-items.ts`, `api/boards/installed-board-refresh.ts`,
`src/main/**`, `src/board-shim*`, `src/shared/board-bridge-version.ts`.
