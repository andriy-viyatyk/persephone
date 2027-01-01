# Editor Creation Guide

> Read this before creating a new editor type.

## Prerequisites

Read these first:
- [Architecture Overview](../architecture/overview.md)
- [Editor System](../architecture/editors.md)

## Decision Tree

Three questions decide the shape of your editor:

1. **Does it work on editable text content?** (e.g. JSON, CSV, Markdown — yes; Image, Video, Browser — no)
   - **Yes** → extend `TextHostEditorModel` (`editors/base/TextHostEditorModel.ts`). It composes
     the `TextFileModel` content host, registers `CONTENT_HOST_TRAIT` (so the editor participates in
     switching automatically), and owns the whole host lifecycle. Skip to step 2.
   - **No** → extend `EditorModel` directly; your editor stores its own state. Skip to "Step 1:
     Folder structure" below.

2. **Does the editor write content back into the host?** (e.g. Grid edits — yes; Markdown
   preview — no)
   - **Yes** → route every write through `this.writeToHost(content, true)` and read external
     changes via `this.subscribeHostContent(handler)`. The pair uses an exact-content echo guard:
     the writer arms the value it sends, a matching callback is consumed, and every nonmatching
     callback clears pending tokens before the external content is handled.
   - **No** → the native body can bind `host.state` directly with `VanillaView.bind()`; no separate
     subscription registry is needed.

3. **Should the editor have its own sidebar panel(s)?** (e.g. Link Editor's Categories panel)
   - **Yes** → set `this.secondaryView = ["my-panel"]` in `setPage()` or `restore()`. See [Secondary Editors](../architecture/secondary-views/adding-a-panel.md).
   - **No** → skip.

## Step 1: Folder Structure

```
/src/renderer/editors/myeditor/
├── index.ts                 # EditorModule registration
├── MyEditor.ts              # EditorModel subclass
├── MyEditorBodyView.ts       # Native body
├── MyEditorView.ts           # Main native page view, when present
├── MyEditorView.css          # Its styles, in the layer `editor`
└── components/              # (optional) Editor-specific views
```

The main native page view lives in `XxxEditorView.ts`, where `Xxx` is the editor name. Keep
`index.ts` as the editor module registration and composition entry point; do not put the main view
class there. Other editor-local native views keep their descriptive `XxxView.ts` names.

## Step 2: Implement the EditorModel Subclass

### Non-text editor (no content host)

```typescript
// MyEditor.ts
import { TComponentState } from "../../core/state/state";
import { EditorId } from "../../../shared/editor-ids";
import { EditorModel, type EditorStateBase, type RestoreData } from "../base/EditorModel";

export interface MyEditorState extends EditorStateBase {
    filePath?: string;
}

export function getDefaultMyEditorState(): MyEditorState {
    return { id: crypto.randomUUID(), title: "", modified: false };
}

export class MyEditor extends EditorModel<MyEditorState> {
    readonly editorId = EditorId.myView;

    constructor(state: TComponentState<MyEditorState>) {
        super(state);
    }

    applyRestoreData(data: RestoreData<MyEditorState>): void {
        super.applyRestoreData(data);
        if (data.filePath) {
            this.state.update((s) => { s.filePath = data.filePath; });
        }
    }

    async restore(): Promise<void> {
        await super.restore();
        // load from this.state.get().filePath
    }
}
```

The base `applyRestoreData` does nothing: copy every persisted field there, or it is lost on restart. The base
`getRestoreData(): EditorDescriptor` persists the whole state; override it to strip runtime-only fields (as
`ImageEditor` strips blob URLs).

### Editor icons

The only custom editor-icon contract is `getIconElement?: () => Element | undefined`. A
`noLanguage` editor that owns a glyph should return a fresh DOM node, using
`createIconElement("name", props)` for registry icons or
`createIconComponentElement(icon, props)` for an icon component without a registry name. The node is
single-use: appending it to another host moves it, so build it at the point of use and never cache,
memoise, hoist, or share one node across tabs, panels, buttons, or menus. A wrong registry name
is a compile error, and `createIconElement` throws for it.

### Text-bearing editor (extends `TextHostEditorModel`)

`TextHostEditorModel` is the adapter for ordinary text-bearing editors. It composes
`ContentHostSlot` (`editors/base/content-host-slot.ts`), which owns the host lifecycle (trait,
transfer, restore sequence, host subscriptions, persistence, `confirmRelease`/`saveState`/
dispose). The adapter keeps the established subclass API, so a text-bearing subclass supplies
only its domain:

```typescript
// MyEditor.ts
import { TextHostEditorModel } from "../base/TextHostEditorModel";
import { TextFileModel } from "../content-host/TextFileModel";

export class MyEditor extends TextHostEditorModel<MyEditorState> {
    readonly editorId = "my-view";
    protected readonly displayName = "My Editor";   // error/notify strings

    adoptHost(host: TextFileModel): void {
        super.adoptHost(host);

        // React to external content changes (echo-guarded against writeToHost):
        this.subscribeHostContent((content) => this.parse(content));

        // Persist a view setting in the host's per-editor slot (survives
        // editor switches AND app restarts):
        this.mirrorHostSettings<{ compact?: boolean }>(
            (saved) => { if (saved.compact !== undefined) /* seed state */; },
            (s) => ({ compact: s.compact }),
            (s) => s.compact,                        // slice-bound mirror
        );

        this.parse(host.state.get().content ?? "");   // initial parse
    }

    private serializeBack(): void {
        this.writeToHost(JSON.stringify(this.buildData(), null, 4), true);
    }
}
```

Editors whose initial load must not run inside `adoptHost` itself (the Grid/Link
pattern) put it in `protected onHostAttached(host)` instead. The base runs that hook on all
these paths, once per editor: editor switch (`switchFrom`), `restore()` (session restore and
open-file; nothing runs at build time there), `createEditorFromContentHost` through
`bootstrapFromHost()` (for callers that never call `restore()`). It never runs on a bare `adoptHost`. `adoptHost(host)`
alone must be a complete way back after `extractContentHost()`: a failed switch returns the
document that way, without the load hook. Editors that parse during
adoption (the Mermaid/EnvVars pattern) need no hook. Clean up domain refs on switch-away in
`protected onHostExtracted()`. Custom subscriptions registered via
`this.registerHostSubscription(unsub)` are torn down automatically on re-adopt, switch-away,
and dispose.

When an editor must extend a different base class, keep the host lifecycle in a composed
`ContentHostSlot` instead of copying it. Supply owner options for any intentional differences in
title selection, editor-id stamping, fallback host creation, or host-state reactions; request
tolerant transfer at the call to `transferFrom` when the source may legitimately lack a host.
Board content and Board Info are examples: both compose the slot, while preserving
their distinct restore and host-less behavior. The slot is board-agnostic; board frame messages
should reach board models through `BoardEditorModel` methods rather than casts into a specific
subclass.

An editor that debounces its writes into the host overrides `protected flushPendingEdits()` to write
them synchronously; a save, a reload and an encryption change call it first.

The lifecycle hook order during a switch is:

1. Owner (`PageModel.switchMainEditor`) creates the new editor via `editorRegistry.createEditor(newId)`
2. `transferHostInto` (`editors/base/host-transfer.ts`) calls `newEditor.switchFrom(oldEditor)` —
   the base extracts the host through the old editor's `CONTENT_HOST_TRAIT`
   (`extractContentHost()`, which first writes the old editor's pending edits; no dispose),
   preserves the old editor's `id` for cache-file continuity, `adoptHost()`s the host, then calls
   `onHostAttached(host)` — and then `newEditor.restore()`
3. `transferHostInto` installs newEditor with `page.setMainEditor(newEditor)`. A throw in step 2
   rolls back: the old editor gets the host back and newEditor is disposed without writing into it.
   The same happens without an error message when the page got another main editor during the wait.
   Do not spell this sequence anywhere else.

**A lent host is still the old editor's document until the new editor is installed.** The slot remembers
the extracted host (`ContentHostSlot.document`); `contentHost`, `modified`, the descriptor, save, close
and `write` use it, so read the document through those (in a subclass: `documentHost`), not through
`_host`. The new editor owns it from the install on.

**A failed load never hides the document.** `TextHostEditorModel.restore` throws. A direct open calls
`restoreOpenedEditor` (`host-transfer.ts`) instead of `restore()`: when the load hook fails on a loaded
host, it moves the document to the Text editor with a message. A new open path that restores a new
editor uses it too.

## Step 3: Choose and implement the view shape

Choose the page chrome before writing the view:

- **Chrome-free**: use a plain root for standalone content that needs no shared toolbar.
- **`PageToolbarView`** — use for a non-text editor that needs the standard page toolbar but does not
  need text-host actions, script panel, footer, or editor overlay. The Image editor is the native
  toolbar example. The page toolbar's native view is the canonical implementation for
  non-text editors.
- **`EditorStatusBarView`** — the shared footer. It shows the page's pipe status (loading, done,
  error) and provider icon; with a `host` it adds the script toggle and encoding, and
  `contributions` fills its slot. `TextChromeView` mounts it for you; a non-text editor whose page
  has a content pipe (Image, Video, Archive, boards) mounts it below its body. `hideWhenEmpty` hides
  it while it would only say that the content is a local file (boards without a status). The pipe status
  lives only here, not in the top toolbar.
- **`TextEditorPageView`** — use for a text-host editor. It composes `TextChromeView`, which
  supplies the native host-aware toolbar, script panel, status bar footer, focus/key handling, and
  overlay slot. The editor's main `XxxEditorView` supplies body and contribution roots through
  `createParts(model)`; the shared page view maps them into the existing native slots.

Every editor module requires a native `View` arm. A DOM-heavy view should use
`VanillaView` and export it as `View`. Compose body views directly in the page view. Keep the root stable and
pass DOM nodes through native slots. Editor chrome is native and owns its host element, model
bindings, and disposal.

### Size editor bodies to their container

An editor body is often a flex child of the shared chrome. Set `minHeight: 0` on the flex panel
that must shrink when the body or a nested widget writes measured height into its own subtree. This
applies to the grid and the lists of the kit and to any other imperative or virtualized component that stores
its measured height in the DOM. Without the override, the flex item's default content-based minimum
can preserve the last measured size even after the container becomes smaller, causing the body to
overflow and cover sibling controls such as the script-panel splitter.

### Using the shared Monaco hosts

Use the shared hosts in `/src/renderer/editors/shared/` for Monaco widgets. The single-editor host
(`MonacoEditorHostView`) creates `monaco.editor.create`; the diff host
(`MonacoDiffEditorHostView`) creates `createDiffEditor`. Native consumers instantiate the view
directly and keep the host view from `onMount` when imperative access is needed.

These widgets are intentionally uncontrolled. `initialValue` or `initialOriginal` /
`initialModified` is consumed once at mount; later prop changes do not reconcile content. When model
state changes outside Monaco, call `host.setValue(next)` or `host.setDiffValues(original, modified)`
(`host.resetDiffValues` when the diff now shows another document and undo must not return).
Do not compare or write through `host.getEditor()` yourself: the host compares with the current
model, returns when the value is already equal, suppresses its own change callback during the write,
uses Monaco `setValue` for read-only editors, and uses `executeEdits` plus `pushUndoStop` for editable
editors so external updates preserve the undo stack and cursor behavior.

`onMount` returns the host view, not the raw editor. Use `host.getEditor()` only for widget-specific
operations that the host does not expose. There is no `theme` prop because Monaco themes are global;
`api/setup/configure-monaco.ts` owns the application theme. There is no `height` prop either: the
host root is sized by CSS, and the single and diff hosts deliberately use separate root classes
with their own flex-child width rules.

Model ownership is explicit. In the single-editor host, `createModel` creates a model owned by the
host; `setModel(model, "owned" | "borrowed")` releases an owned model it displaces, and borrowed models
remain the caller's responsibility. The diff host owns the pair it creates at mount and offers no model
swapping. Both detach the widget before disposing owned models and defer disposal to a macrotask.

The single-editor host also accepts an optional `modelUri` at mount and exposes
`replaceModelUri(uri)` for an owner-controlled transition between an in-memory model and a
file-backed model. Monaco's board-project IntelliSense uses this path so relative imports resolve
from the registered project file; keep URI selection and replacement in the owning editor body,
not in a generic host consumer. A URI already owned by another model degrades to an in-memory model
rather than creating a duplicate Monaco model.

### Native view example

```typescript
import { VanillaView } from "../../view/vanilla-view";
import type { MyEditor } from "./MyEditor";

export class MyEditorView extends VanillaView<{ model: MyEditor }> {
    public constructor(props: { model: MyEditor }) {
        super(props);
    }

    protected onMount(): void {
        this.bind(this.props.model.state, (state) => state.customData, (value) => {
            this.root.textContent = value;
        });
    }
}
```

For generated-content renderers or third-party/native hosts, import a stylesheet beside the
editor, in the layer `editor`, and scope its selectors below a semantic editor root. Controls, lists,
grids and dialogs come from persephone-ui-kit: [Writing UI in Persephone](../../src/renderer/controls/CLAUDE.md).

For a text-bearing native editor, construct `TextEditorPageView` in the main `XxxEditorView`,
register it with `child()`, and mount/update it alongside the editor body. Supply the retained body
and contribution roots through `createParts(model)`.

## Step 4: Export the EditorModule

```typescript
// index.ts
import { TComponentState } from "../../core/state/state";
import { MyEditor, getDefaultMyEditorState } from "./MyEditor";
import { MyEditorView } from "./MyEditorView";
import { defineEditorModule } from "../base/editorRegistry";

export const myEditorModule = defineEditorModule(MyEditor, {
    createEditor: () => new MyEditor(new TComponentState(getDefaultMyEditorState())),
    View: MyEditorView,
    // Standalone (no-host) editor that opens from a file path:
    // newEditorModel: async (filePath?: string) => { ... },
    // Standalone editor that claims a folder:
    // newEditorModelForFolder: async (anchorFolder: string) => { ... },
});
```

`defineEditorModule(MyEditor, def)` checks the model once at the registry-to-view boundary. Editor views take
`{ model: MyEditor }`, so their implementation can use the concrete model directly.

A standalone editor that claims files **must** have `newEditorModel`. Without it a file open wraps a text host, and
`wrapContentHost` throws "does not wrap a text host".

A text-host editor's default state carries `id: ""`; the registry stamps a real `instanceId` when one exists (host id,
restore descriptor, switch source). A standalone editor's default factory may call `crypto.randomUUID()`, as the image,
video, archive and category editors do.

## Step 5: Register the Editor

Registration is a **table** in `/src/renderer/editors/register-editors.ts` — add one row to
`EDITORS`:

```typescript
{ id: EditorId.myView, nameKey: "editors.myEditor", hasContentHost: true, load: async () => (await import("./myeditor")).myEditorModule },
```

For a user-facing editor, add `guidePath` with the guide-corpus path without `.md` (for example,
`"editors/my-editor"`). Screen-like editors may point at a page under `screens/` or another
top-level guide. Development-only editors may omit it.

The `load` closure MUST keep a literal `import("./…")` so Vite code splitting is preserved.
The loop derives `match` from `EDITOR_MATCHERS[id]` (add rules in
`/src/renderer/editors/base/editor-matchers.ts`). A matcher-free standalone editor makes no
matching claims. Row order breaks equal-tier matches, so append unless you have a reason not to.

### Row / Matcher Options

| Property | Where | Description |
|----------|-------|-------------|
| `id` | row | Unique built-in editor ID (must be in `EditorView` type) |
| `nameKey` | row | `MessageKey` of the display name (`shared/i18n/en/`, then every language pack) |
| `guidePath` | row | Canonical packaged guide path used by facade help and the active-page guide entry points; omit only for development-only editors |
| `hasContentHost` | row | `true` for text-bearing editors (extend `TextHostEditorModel`) |
| `mcpHint` | row | How an agent opens a page of this editor |
| `folderIcon` | row | Icon of a folder editor |
| `sessionOnly` | row | Predicate: this descriptor never reaches the window-state file |
| `load()` | row | Module importer (literal dynamic `import`) |
| `file` | matcher | File-name rule with a named tier; contributes to file-open resolution and file switch candidates |
| `language` | matcher | Language rule with a named tier and optional validity result; contributes to language switches, preview, validation, or language-only queries |
| `content` | matcher | `content?(): boolean`, scored `CONTENT_DETECTED`; influences host switch candidates, not file-open resolution |
| `folder` | matcher | Synchronous folder rule with a named tier; marker probes stay in the dedicated folder-marker helper |
| `host` | matcher | Host-state rule with a named tier; can gate a switch on live host state, such as Git Diff's `gitRepo` |

`EditorRegistry.rank(input)` is the single matcher evaluation path. Each registry query declares its
matcher axes, score direction, selection rule, and stable tie behavior in `QUERY_RULES`; adding a
matcher rule does not itself decide which queries consume it. For example, file-open resolution
uses the `file` axis, while a live-host switch can consider `host`, `file`, `language`, and
`content`. The `EditorCatalog` composes the built-in registry with registered extension sources
such as the board-owned `BoardEditorSource` for open resolution and switch candidates.

Folder editors use the `folder` matcher rule. `editorRegistry.resolveForFolder` selects the
highest-tier claimant, with `category-view` as the priority-0 fallback for every directory;
`getFolderEditors` returns claimants in ascending tier order for the switch widget.
A folder editor that participates in this flow should expose a verified `folderAnchor`, return
the same candidates from `findCompatibleEditors()`, and provide
`newEditorModelForFolder(anchorFolder)` so switching preserves its editor-specific path
interpretation. Keep marker and setting gates in the matcher, not in Explorer views or providers.

The `host-switch` query ranks the `host`, `file`, `language`, and `content` axes, then sorts
descending with registration order as the tie rule. A text-host switch list supplies the live
host language and its file path, falling back to the page title for extensionless or untitled
pages. Language-only rules can therefore offer Markdown, JSON, CSV, JSONL, HTML, or Mermaid views
without a matching file suffix, while specialized editors keep their filename/content safeguards.

### Tier Guidelines

Named tiers live in `editor-matchers.ts`; each `EditorRegistry` query specifies the axes, direction,
selection rule, and tie behavior it uses. The file-open query selects the highest matching file
tier; ties keep registration order:

| Tier | Value | Use |
|---|---|---|
| `MONACO_SWITCH`, `FILE_FALLBACK` | 0 | Monaco, the floor that resolves every file |
| `LANGUAGE_SWITCH`, `MARKDOWN_DEFAULT` | 10 | language switches; markdown preview preferred over source |
| `SPECIALIZED_FILE` | 20 | compound names (`*.grid.json`, `*.link.json`, `*.log.jsonl`) |
| `FILE_DIFF_HOST` | 25 | host-state switch for a file diff |
| `MONACO_HOST` | 50 | Monaco in the host switch list |
| `CONTENT_DETECTED` | 60 | content predicate matched |
| `EXCLUSIVE_FILE` | 100 | viewers with no text view (image, archive, video) |
| `PSEUDO_PATH` | 200 | `tree-category://` links |

A `.json` compound suffix also goes into `SPECIALIZED_JSON_PATTERNS`, or the JSON grid offers itself for it.

Host-switch ranking may use the `host`, `file`, `language`, and `content` axes. `CONTENT_DETECTED` can outrank `MONACO_HOST` in the switch widget; content matching
does not affect file-open resolution. The `EditorCatalog` compares built-in and extension-source
resolution tiers, with built-ins winning equal-priority ties.

A trusted or bundled board declaring `editorPriority` in its `board-manifest.json` competes on this same ladder and must **strictly** exceed the best built-in claimant to become the default. The bundled Excalidraw board uses `50`; it wins `.excalidraw` because Monaco is the remaining built-in fallback at `0`, while a trusted replacement at the same board priority wins by board-origin tie rules. See [Custom-Editor Boards](../architecture/editors/custom-editor-boards.md#custom-editor-boards).

Folder resolution uses a separate query over folder tiers: `0` is the `category-view` floor for every directory;
specialized folder editors such as Git Tree and Mneme use `20` only for their enabled, verified
marker directories.

## Step 6: Editor IDs

A new built-in ID goes in two hand-written places: the `EditorView` union in `renderer/api/types/common.d.ts` and the
`EditorId` object in `shared/editor-ids.ts` (`satisfies Record<string, EditorView>`, so a mismatch does not compile).
Commit the `assets/editor-types/` copy of the `.d.ts` (dev and build write it; never edit it by hand). Page descriptors
identify the editor through `editorId`; old `type` values are migrated in `api/pages/descriptor-migrations.ts`.

## Step 7: Optional — Add a Scripting Facade

If users should script your editor through `page.editor`:

1. Add the facade class `renderer/scripting/api-wrapper/MyEditorFacade.ts` with its descriptor rows.
2. Add `renderer/api/types/my-editor.d.ts` and re-export it from `types/index.d.ts`.
3. Call `registerEditorFacade` in `renderer/scripting/api-wrapper/register-editor-facades.ts`.
4. Add the id to `IFacadeEditorId` and the type to `IEditorFacade` in `renderer/api/types/page.d.ts`.

`GridEditorFacade.ts` is a complete example. Without step 3 `page.editor` silently returns a generic facade.

## Step 8: Optional — Add Sidebar Panels

If your editor needs sidebar panel(s), see [Secondary Editors](../architecture/secondary-views/adding-a-panel.md) for the full lifecycle. Quick version:

```typescript
class MyEditor extends EditorModel<MyEditorState> {
    setPage(page: IPageHost | null): void {
        super.setPage(page);
        if (page) {
            this.secondaryView = ["my-panel"];  // setter manages registration
        }
    }
}
```

Register the panel with `secondaryViewRegistry.register({ id, labelKey, label, loadModelClass, loadView })` in
`register-editors.ts`. `loadView` returns a module whose default export is a
`VanillaViewCtor<SecondaryViewProps<MyEditor>>`; use the owning model type so panel views
retain their model's concrete API. The secondary-view host owns the asynchronous load,
stable root, and retirement lifecycle. Fill the header with `createSideBarPanelHeader` and the
`headerHost` of the props (title, icon, actions), `update()` it when the title changes and `dispose()` it with
the view. Keep editor bodies out of secondary views unless the editor explicitly owns that panel.

## Traits

Optional capabilities, declared in `editors/base/editor-traits.ts`:

| Trait | Add it when the editor can |
|---|---|
| `TEXT_NAVIGATION_TRAIT` | go to a line, highlight text, focus (Monaco) |
| `FRAGMENT_NAV_TRAIT` | scroll to the `#anchor` of the opened link (Markdown) |
| `REOPEN_TRAIT` | take the new pipe when its open file is opened again (Video) |
| `TEXT_SELECTION_TRAIT` | give the selected text to "run script" (Monaco) |
| `FRESH_EMPTY_TRAIT` | tell that an untouched empty page may be replaced by the first opened file (Monaco) |

## Testing Your Editor

Smoke test it live: open by file extension, restart the app (content and state come back), switch Text and back
(text editors), open two files, try an empty, a large and a broken file. For a UI test see
[how to add](how-to-add.md#a-ui-test).

## Checklist

| # | Place | If you forget it |
|---|---|---|
| 1 | `renderer/editors/<name>/` | compile (the row's `load`) |
| 2 | `EditorView` (`api/types/common.d.ts`) and `EditorId` (`shared/editor-ids.ts`) | compile |
| 3 | Row in `editors/register-editors.ts`; `hasContentHost: true` for a text editor | **silent**: the editor never claims a file; a switch rebuilds instead of moving the host |
| 4 | `nameKey` message and every language pack | key: compile; packs: **silent** (`npm run i18n:check`) |
| 5 | `editors/base/editor-matchers.ts` (and `SPECIALIZED_JSON_PATTERNS` for `.json` suffixes) | **silent**: claims no file; the JSON grid also offers itself |
| 6 | Facade class, `api/types/<name>-editor.d.ts`, `types/index.d.ts`, `assets/editor-types/` | **silent**: generic facade |
| 7 | `registerEditorFacade` in `register-editor-facades.ts`; descriptor rows | registration: **silent**; rows: lint |
| 8 | `IFacadeEditorId` and `IEditorFacade` in `api/types/page.d.ts` | **silent**: typed as generic |
| 9 | `shared/platform-capabilities.ts`, when it serves `content.view` | **silent** |
| 10 | `api/creatable-items.ts`; `DEFAULT_PINNED_EDITORS` | **silent**: not in the create menus |
| 11 | `editors/link-editor/EditLinkDialogView.ts`: `targetEditorValues` and its `links.target*` label | **silent**: not offered as a link target |
| 12 | Guides: own page, `editors/index.md`, `agents/pages.md`, `scripting/api/page-editor-facades.md`; row `guidePath` | **silent** |

Also check:

- [ ] Persisted fields are restored in `applyRestoreData`.
- [ ] `dispose()` calls `super.dispose()` and releases domain resources. Host subscriptions registered with
      `registerHostSubscription` are released by the base.
- [ ] A page that moves to another window is disposed in the source: when `movedOut` is set, `dispose()` deletes or ends
      nothing the target uses. An editor with its own pending write overrides `hasPendingDraft`.
- [ ] The row's `load` keeps a literal `import("./…")` (code splitting).
- [ ] The `View` handles loading and error states (`AsyncEditorView` supplies the shared loading and error host).
- [ ] A failed `newEditorModel(filePath)` call is guarded and disposes the abandoned pipe.

## Examples

- **Simple viewer:** `/src/renderer/editors/image/` — image viewer with annotations and save, no content host
- **Text-bearing minimal:** `/src/renderer/editors/svg/` — read-only `VanillaView` preview over the host (`/src/renderer/editors/html/` adds an image-export capability)
- **Text-bearing complex:** `/src/renderer/editors/grid/` — JSON/CSV grid editor with the kit's `AVGrid`, full edit/save flow, shared content echo guard, and host-slot settings
- **Markdown renderer:** `/src/renderer/editors/markdown/` — native `TextEditorPageView` shell around the kit's Markdown viewer (`MarkdownView`), with Persephone's links, diagrams and block buttons
- **No-host with sidebar:** `/src/renderer/editors/explorer/` — Explorer sidebar editor with no main content area
- **Multi-process editor:** `/src/renderer/editors/browser/` — webview-based browser spanning three processes ([architecture doc](../architecture/browser-editor.md))
