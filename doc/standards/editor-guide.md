# Editor Creation Guide

> Read this before creating a new editor type.

## Prerequisites

Read these first:
- [Architecture Overview](../architecture/overview.md)
- [Editor System](../architecture/editors.md)

## Decision Tree

Three questions decide the shape of your editor:

1. **Does it work on editable text content?** (e.g. JSON, CSV, Markdown — yes; PDF, Image, Browser — no)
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
   - **Yes** → set `this.secondaryView = ["my-panel"]` in `setPage()` or `restore()`. See [Secondary Editors](../architecture/secondary-views.md).
   - **No** → skip.

## Step 1: Folder Structure

```
/src/renderer/editors/myeditor/
├── index.ts                 # EditorModule registration
├── MyEditor.ts              # EditorModel subclass
├── MyEditorBodyView.ts       # Native body
├── MyEditorView.ts           # Main native page view, when present
└── components/              # (optional) Editor-specific components
```

The main native page view lives in `XxxEditorView.ts`, where `Xxx` is the editor name. Keep
`index.ts` as the editor module registration and composition entry point; do not put the main view
class there. Other editor-local native views keep their descriptive `XxxView.ts` names.

## Step 2: Implement the EditorModel Subclass

### Non-text editor (no content host)

```typescript
// MyEditor.ts
import { TOneState } from "../../core/state/state";
import { EditorModel } from "../base/EditorModel";
import { IEditorState } from "../../../shared/types";

export interface MyEditorState extends IEditorState {
    customData: string;
    isLoading: boolean;
}

export class MyEditor extends EditorModel<MyEditorState> {
    readonly editorId = "my-editor";

    constructor() {
        super(new TOneState<MyEditorState>({
            id: crypto.randomUUID(),
            type: "myType",
            title: "untitled",
            modified: false,
            language: undefined,
            filePath: undefined,
            editor: "my-editor",
            customData: "",
            isLoading: false,
        }));
    }

    async restore(): Promise<void> {
        const { filePath } = this.state.get();
        if (!filePath) return;
        this.state.update((s) => { s.isLoading = true; });
        // const content = await loadContent(filePath);
        this.state.update((s) => {
            s.isLoading = false;
            // s.customData = content;
        });
    }

    getDescriptor(): HostDescriptor {
        const { customData, isLoading, ...persisted } = this.state.get();
        return { kind: "myType", state: persisted };
    }
}
```

### Editor icons

The only custom editor-icon contract is `getIconElement?: () => Element | undefined`. A
`noLanguage` editor that owns a glyph should return a fresh DOM node, using
`createIconElement("name", props)` for registry icons or
`createIconComponentElement(icon, props)` for an icon component without a registry name. Do not
return a framework element or use the removed `getIcon` contract. The node is single-use: appending it
to another host moves it, so build it at the point of use and never cache, memoise, hoist, or share
one node across tabs, panels, buttons, or menus. For a registry name that is wrong,
`createIconElement` produces an empty `<svg>`; inspect for that symptom when a migrated glyph is
missing.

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
  toolbar example. The page toolbar's native view is the canonical implementation for converted
  non-text editors. The toolbar clips its content; pass `overflowVisible: true` only when a toolbar
  control deliberately draws over the editor body, as the Video Player's URL input does while
  focused.
- **`EditorStatusBarView`** — the shared footer. It shows the page's pipe status (loading, done,
  error) and provider icon; with a `host` it adds the script toggle and encoding, and
  `contributions` fills its slot. `TextChromeView` mounts it for you; a non-text editor whose page
  has a content pipe (Image, Video, Archive, boards) mounts it below its body. The pipe status
  lives only here, not in the top toolbar.
- **`TextEditorPageView`** — use for a text-host editor. It composes `TextChromeView`, which
  supplies the native host-aware toolbar, script panel, status bar footer, focus/key handling, and
  overlay slot. The editor's main `XxxEditorView` supplies body and contribution roots through
  `createParts(model)`; the shared page view maps them into the existing native slots.

Every editor module requires a native `View` arm. A converted or new DOM-heavy view should use
`VanillaView` and export it as `View`. Compose body views directly in the page view. Keep the root stable and
pass DOM nodes through native slots. Editor chrome is native and owns its host element, model
bindings, and disposal.

### Size editor bodies to their container

An editor body is often a flex child of the shared chrome. Set `minHeight: 0` on the flex panel
that must shrink when the body or a nested widget writes measured height into its own subtree. This
applies to av-grid/DataGrid hosts and to any other imperative or virtualized component that stores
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
state changes outside Monaco, call `host.setValue(next)` or `host.setDiffValues(original, modified)`.
Do not compare or write through `host.getEditor()` yourself: the host compares with the current
model, returns when the value is already equal, suppresses its own change callback during the write,
uses Monaco `setValue` for read-only editors, and uses `executeEdits` plus `pushUndoStop` for editable
editors so external updates preserve the undo stack and cursor behavior.

`onMount` returns the host view, not the raw editor. Use `host.getEditor()` only for widget-specific
operations that the host does not expose. There is no `theme` prop because Monaco themes are global;
`api/setup/configure-monaco.ts` owns the application theme. There is no `height` prop either: the
host root is sized by CSS, and the single and diff hosts deliberately use separate root classes
with their own flex-child width rules.

Model ownership is explicit. `createModel` creates a model owned by the host. `setModel(model,
"owned" | "borrowed")` releases an owned model it displaces; borrowed models remain the caller's
responsibility and are never disposed by the host. The host detaches the widget before disposing
owned models and defers disposal to a macrotask. For a diff editor, apply the same rule to the
original and modified model pair.

The single-editor host also accepts an optional `modelUri` at mount and exposes
`replaceModelUri(uri)` for an owner-controlled transition between an in-memory model and a
file-backed model. Monaco's board-project IntelliSense uses this path so relative imports resolve
from the registered project file; keep URI selection and replacement in the owning editor body,
not in a generic host consumer. A URI already owned by another model degrades to an in-memory model
rather than creating a duplicate Monaco model.

### Native view example

```typescript
import { VanillaView } from "../../uikit/shared/vanilla-view";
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
editor and scope its selectors below a semantic editor root. Do not add a general-purpose
`className` or `style` escape hatch to UIKit to carry those rules.

For a text-bearing native editor, construct `TextEditorPageView` in the main `XxxEditorView`,
register it with `child()`, and mount/update it alongside the editor body. Supply the retained body
and contribution roots through `createParts(model)`; no framework element or error-boundary adapter
is needed.

## Step 4: Export the EditorModule

```typescript
// index.ts
import { TComponentState } from "../../core/state/state";
import { MyEditor, defaultMyEditorState } from "./MyEditor";
import { MyEditorView } from "./MyEditorView";
import { defineEditorModule } from "../base/editorRegistry";

export const myEditorModule = defineEditorModule(MyEditor, {
    createEditor: () =>
        new MyEditor(new TComponentState({ ...defaultMyEditorState })),
    View: MyEditorView,
    // Only for standalone (no-host) editors that open FROM a file path
    // (link decode / path-derived state) — text-bearing editors never need it:
    // newEditorModel: async (filePath?: string) => { ... },
    // Only for standalone editors that claim a filesystem folder:
    // newEditorModelForFolder: async (anchorFolder: string) => { ... },
});
```

`defineEditorModule(MyEditor, def)` checks the model once at the registry-to-view boundary. Editor views take
`{ model: MyEditor }`, so their implementation can use the concrete model directly.

Default states carry `id: ""` — never generate an id in the module; the registry stamps a
real `instanceId` when one exists (host id, restore descriptor, switch source).

## Step 5: Register the Editor

Registration is a **table** in `/src/renderer/editors/register-editors.ts` — add one row to
`EDITORS`:

```typescript
{ id: "my-editor", name: "My Editor", hasContentHost: true, load: async () => (await import("./myeditor")).myEditorModule },
```

For a user-facing editor, add `guidePath` with the guide-corpus path without `.md` (for example,
`"editors/my-editor"`). Screen-like editors may point at a page under `screens/` or another
top-level guide. Development-only editors may omit it.

The `load` closure MUST keep a literal `import("./…")` so Vite code splitting is preserved.
The loop derives `match` from `EDITOR_MATCHERS["my-editor"]` (add rules in
`/src/renderer/editors/base/editor-matchers.ts`). A matcher-free standalone editor makes no
matching claims. Row order breaks equal-tier matches, so append unless you have a reason not to.

### Row / Matcher Options

| Property | Where | Description |
|----------|-------|-------------|
| `id` | row | Unique built-in editor ID (must be in `EditorView` type) |
| `name` | row | Display name shown in UI |
| `guidePath` | row | Canonical packaged guide path used by facade help and the active-page guide entry points; omit only for development-only editors |
| `hasContentHost` | row | `true` for text-bearing editors (extend `TextHostEditorModel`) |
| `load()` | row | Module importer (literal dynamic `import`) |
| `file` | matcher | File-name rule with a named tier; contributes to file-open resolution and file switch candidates |
| `language` | matcher | Language rule with a named tier and optional validity result; contributes to language switches, preview, validation, or language-only queries |
| `content` | matcher | Fast content predicate with a named tier; influences host switch candidates, not file-open resolution |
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

- `0` — Fallback: monaco, the floor that guarantees every file resolves
- `10` — Rendered view preferred over source: markdown preview
- `20` — Compound file names: `*.grid.json`, `*.link.json`, `*.log.jsonl`, `*.env.json`, `*.grid.csv`
- `50` — Available to custom board editors; no built-in `.excalidraw` claimant remains
- `100` — Exclusive viewers with no text view: image, archive, video
- `200` — Pseudo-paths: `tree-category://` links

Host-switch ranking may use the `host`, `file`, `language`, and `content` axes. The `CONTENT_DETECTED`
tier (`60`) can outrank Monaco's `MONACO_HOST` tier (`50`) in the switch widget; content matching
does not affect file-open resolution. The `EditorCatalog` compares built-in and extension-source
resolution tiers, with built-ins winning equal-priority ties.

A trusted or bundled board declaring `editorPriority` in its `board-manifest.json` competes on this same ladder and must **strictly** exceed the best built-in claimant to become the default. The bundled Excalidraw board uses `50`; it wins `.excalidraw` because Monaco is the remaining built-in fallback at `0`, while a trusted replacement at the same board priority wins by board-origin tie rules. See [Custom-Editor Boards](../architecture/editors.md#custom-editor-boards).

Folder resolution uses a separate query over folder tiers: `0` is the `category-view` floor for every directory;
specialized folder editors such as Git Tree and Mneme use `20` only for their enabled, verified
marker directories.

## Step 6: Update Shared Types (if introducing new IDs)

The public built-in editor union and the dynamic board editor ID shape are separate; use the
built-in union when registering a new native editor:

- **`EditorView`** (the built-in editor ID union — required for any new registered editor ID). Add
  the ID to `/src/renderer/api/types/common.d.ts`; `/src/shared/editor-ids.ts` derives the
  `EditorId` constants from that union. `/src/shared/types.ts` re-exports `EditorView` for
  internal consumers. The Vite `editorTypesPlugin` (configured in `/vite.renderer.config.ts`)
  auto-copies `.d.ts` files from `src/renderer/api/types/` to `assets/editor-types/` on build —
  never hand-edit `assets/editor-types/`. Adding the ID gives scripts autocomplete and typo
  detection on editor-facing APIs.

- Page descriptors identify the registered editor through `editorId`; session compatibility for old `type` values is handled by the dated descriptor migration in `api/pages/descriptor-migrations.ts`.

## Step 7: Optional — Add a Scripting Facade

If users should script your editor through `page.editor`:

1. Add the facade class to `/src/renderer/scripting/api-wrapper/MyEditorFacade.ts` — wraps the `EditorModel` subclass directly.
2. Add the type declaration to `/src/renderer/api/types/my-editor.d.ts`.
3. Add the editor id to the single factory map in `PageWrapper.ts`.
4. Re-export the type from `/src/renderer/api/types/index.d.ts`.

See `/src/renderer/scripting/api-wrapper/GridEditorFacade.ts` for a complete example.

## Step 8: Optional — Add Sidebar Panels

If your editor needs sidebar panel(s), see [Secondary Editors](../architecture/secondary-views.md) for the full lifecycle. Quick version:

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

Register the panel in `/src/renderer/editors/base/secondary-views/secondary-view-registry.ts`. A registration
returns `VanillaViewCtor<SecondaryViewProps<MyEditor>>`; use the owning model type so panel views
retain their model's concrete API. The secondary-view host owns the asynchronous load,
stable root, and retirement lifecycle. Build headers with `SideBarPanelHeaderView` against the
provided `headerHost`, pass DOM `Node` slots, and keep editor bodies out of secondary views unless
the editor explicitly owns that panel. Do not register a replaced record view with `this.child()`.

## Testing Your Editor

1. **Open by file extension:** create a file with your extension and verify it opens correctly
2. **Session restore:** close and reopen the app — the page should restore with content + state intact
3. **Editor switch (text-bearing only):** open the file in Monaco, switch to your editor via the toolbar dropdown, then back — verify content + modifications survive
4. **Multiple instances:** open multiple files of your type in different tabs
5. **Edge cases:** empty file, large file, file with parse errors

## Checklist

- [ ] `MyEditor` extends `TextHostEditorModel<MyEditorState>` (text-bearing) or `EditorModel<MyEditorState>` (no host) with a unique `editorId`
- [ ] Constructor calls `super()` with a `TOneState` seeded from `IEditorState` fields
- [ ] Non-host editors: `restore()` handles the initial async load; text-bearing editors inherit `restore()` and wire domain logic in the `adoptHost` override (calling `super.adoptHost(host)` first)
- [ ] `getRestoreData()` returns persisted state (stripped of runtime-only fields) — text-bearing editors inherit the identity-only base and extend it only for extra durable fields
- [ ] A page that moves to another window is disposed in the source: `dispose()` must not delete or end anything the target uses outside the protected cache files when `movedOut` is set; an editor with its own pending write overrides `hasPendingDraft`
- [ ] `dispose()` calls `super.dispose()` and cleans up domain-only resources (host subscriptions registered via `registerHostSubscription` are torn down by the base)
- [ ] For text-bearing editors: `displayName` set; host content writes go through `writeToHost`; view settings ride `mirrorHostSettings`
- [ ] `EditorModule` exports `createEditor` + required native `View` (plus `newEditorModel` for standalone file-open editors, `newEditorModelForFolder` for standalone folder editors)
- [ ] Row added to the `EDITORS` table in `register-editors.ts`; matcher added to `EDITOR_MATCHERS` in `editor-matchers.ts` if the editor matches files/languages
- [ ] User-facing editor has a guide page under `assets/guides/editors/` or the appropriate screen guide and the row's `guidePath` points to its canonical path; development-only editors may omit the mapping
- [ ] The row's `load` keeps a literal `import("./…")` — preserves code splitting
- [ ] Error states and loading states are handled in the native `View` (`AsyncEditorView` supplies the shared loading and native error host)
- [ ] File-open failures are covered at the correct boundary: guard standalone `newEditorModel(filePath)` calls and dispose any abandoned transient pipe; handle synchronous content-host attach failures and rely on the native error host for the later `View` module load
- [ ] (Optional) Scripting facade added with type declaration

## Examples

- **Simple viewer:** `/src/renderer/editors/image/` — read-only image viewer, no content host
- **Text-bearing minimal:** `/src/renderer/editors/svg/` — read-only `VanillaView` preview over the host (`/src/renderer/editors/html/` adds an image-export capability)
- **Text-bearing complex:** `/src/renderer/editors/grid/` — JSON/CSV grid editor with a native `DataGridView`, full edit/save flow, shared content echo guard, and host-slot settings
- **Markdown renderer:** `/src/renderer/editors/markdown/` — native `TextEditorPageView` shell with a native body and hand-written HAST-to-DOM rendering
- **No-host with sidebar:** `/src/renderer/editors/explorer/` — Explorer sidebar editor with no main content area
- **Multi-process editor:** `/src/renderer/editors/browser/` — webview-based browser spanning three processes ([architecture doc](../architecture/browser-editor.md))
