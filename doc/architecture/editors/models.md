# Editor models

What an editor model is: the base classes, the content host and its trait, icons, tab titles and the tab menu. Views are in [rendering](rendering.md), switching in [switching](switching.md).

## EditorModel Base Class

```typescript
abstract class EditorModel<
    TState extends EditorStateBase = EditorStateBase,
    E extends ComponentQueueEvent = ComponentQueueEvent,
    Q = never,
> extends TModel<TState> {
    readonly id: string;
    readonly editorId: EditorView | BoardEditorId | InternalEditorId; // e.g. "grid-json", "image-view"
    readonly state: TOneState<TState>;
    readonly traits: TraitSet;
    readonly queue: ComponentQueue<E, Q>;
    readonly contentHost: TextFileModel | null;
    readonly filePath: string | undefined;
    readonly sourceLink: StoredLinkData | undefined;
    readonly language: string | undefined;
    readonly displayTitle: string;
    page: IPageHost | null;             // back-reference, set via setPage()

    // Lifecycle (three-phase)
    applyRestoreData(data: Partial<TState>): void;
    switchFrom(oldEditor: EditorModel): void;   // content-host transfer (throws if unsupported)
    restore(): Promise<void>;

    // Navigation hooks
    setPage(page: IPageHost | null): void;
    beforeNavigateAway(newEditor: EditorModel): void;
    onMainEditorChanged(newMainEditor: EditorModel | null): void;
    survivesNavigation(sourceLink?: ILinkData): boolean;  // true → skip save-prompt (editor stays on page)
    keepAliveOnNavigation(): boolean;   // true → stay attached with NO view when replaced as main
                                        // (invisible ownership handle — e.g. a busy Board whose
                                        // spawned processes must outlive its iframe)

    // Persistence
    getRestoreData(): EditorDescriptor;
    confirmRelease(closing?: boolean): Promise<boolean>;
    dispose(): Promise<void>;

    // Secondary view membership (managed by setter, see secondary-views.md)
    secondaryView: string[] | undefined;

    // Icon (see "Editor icons" below)
    noLanguage: boolean;                 // default false
    getIconElement?: () => Element | undefined; // self-supplied DOM icon for noLanguage editors

    // Page-area presentation hint
    showBackgroundOrnament: boolean;     // default false; when true the page area
                                         // pins the decorative Ornament bottom-right,
                                         // behind content (Settings, About)

    // Page-tab context menu (see "Page-tab context menu" below)
    onGetMenuItems(): MenuItem[];        // default delegates to contentHost
}
```

`EditorModel<T, E, Q>` extends `TModel<T>` and keeps editor-specific request and response types on
its `ComponentQueue<E, Q>`. Cross-editor APIs use the erased `EditorModelInstance` type. Optional
behaviors with one or few implementations live in traits owned by their feature modules rather
than accumulating as hooks on this base class.

Editors expose their own lifecycle and release confirmation methods; `TDialogModel.canClose` is a dialog guard, not a universal editor contract.

## TextHostEditorModel Base Class

Every text-bearing editor that wraps a `TextFileModel` host extends
`TextHostEditorModel` (`/src/renderer/editors/base/TextHostEditorModel.ts`), a thin adapter
between `EditorModel` and the concrete editors (Monaco, Grid, Markdown, Mermaid, SVG, HTML,
Link, EnvVars, FileDiff, LogView). It composes a `ContentHostSlot`
(`/src/renderer/editors/base/content-host-slot.ts`), which owns the host-adoption lifecycle:

- `CONTENT_HOST_TRAIT` registration (host transfer on editor switch), `switchFrom`,
  `restore` (with the fallback-to-empty-host error path), the public `adoptHost(host)`
  (teardown → `descriptorChanged` forward → title/id stamp → host `state.editor` tag →
  `setPage` propagation), identity-only `getRestoreData`/`applyRestoreData`,
  `confirmRelease`/`saveState`/`setPage`/`dispose`, and the `contentHost`/`host` accessors
  plus `findCompatibleEditors`/`getNavigatorTarget`.
- A **host-subscription registry**: subclasses attach domain subscriptions via
  `registerHostSubscription(unsub)`; the whole set is torn down together on re-adopt, on
  trait extraction (switch-away), and on dispose — a subclass cannot leak a subscription by
  forgetting a release handle.
- A **content echo guard**: editors that serialize back into the host call
  `writeToHost(content, byUser?)`, and read external changes via
  `subscribeHostContent(handler)`. The shared guard matches the exact written content; a matching
  notification is consumed, while every nonmatching notification clears pending tokens before the
  handler processes the genuine external change.
- A **host-settings mirror**: `mirrorHostSettings(apply, snapshot, selector?)` seeds editor
  state from `host.getEditorState(editorId)` and mirrors later changes back with
  `setEditorState`, so per-editor view settings (Markdown `compactMode`, Mermaid
  `lightMode`, Grid columns/filters, …) survive both editor switches and app restarts.

When a view setting has an application default, the editor may seed the host slot before
installing the mirror, but the host value is authoritative once the slot exists. Monaco's Text
Editor uses this shape for `wordWrap`: it reads `editor.word-wrap` only for a newly shown page,
then preserves the page-local choice across editor switches and restarts.

The slot accepts owner options for title selection, editor-id stamping, fallback-host creation,
and attach/extract/state-change hooks. This keeps the lifecycle shared while preserving the
different title, restore, and host-state behaviors required by each owner. Board models compose
the same slot directly because they must retain their own inheritance: `BoardContentEditorModel`
adds the board's content-host error state and file-path fallback, while `BoardInfoEditorModel`
uses a no-fallback, tolerant transfer and retains its host-less file/folder behavior. The slot
does not import board code.

Subclass hooks: `displayName` (error/notify strings), `adoptHost` override (call `super`
first, then wire domain subscriptions / kick an in-adoption parse), `onHostAttached(host)`
(initial load — runs once per attached host: on `switchFrom`, in `restore()` for session restore
and open-file, and through `bootstrapFromHost()` for callers that never call `restore()`. It does NOT run on a bare `adoptHost`), `onHostExtracted()` (clear domain refs when a successor extracts the host), and
`untitledName()` (title fallback, e.g. `"untitled.link.json"`).

The board editors do not extend it: `BoardContentEditorModel` already extends
`BoardEditorModel` (single inheritance), and `BoardInfoEditorModel` deliberately deviates
from the standard lifecycle. Both compose `ContentHostSlot` with owner-specific options rather
than duplicating host transfer, persistence, subscriptions, and disposal. Board content changes
cross the frame bridge through `BoardEditorModel` virtual methods; the content-host board
implements those methods and uses the slot's guarded content subscription and write. Grid also
uses `writeToHost` and `subscribeHostContent`, so editor writes and genuine external changes share
the bounded exact-content echo guard.

## Editor icons

The glyph that represents an editor — on its page tab, in the Tools & Editors list, and at the start of its sidebar panel headers — comes from one of two sources, decided per editor:

- **`noLanguage` editors** (`noLanguage = true`) supply their own icon through `getIconElement` — e.g. `this.getIconElement = () => createIconComponentElement(GitIcon)`. These are editors with no Monaco language (Git Tree, Archive, Explorer, Storybook, …). An editor that sets `noLanguage` but no `getIconElement` shows no icon.
- **Language editors** (`noLanguage = false`, the default) derive a file-type icon from their
  `language` + `title` via the native resolver in
  `components/icons/language-icon-resolver.ts`, which resolves the language map, compound-extension
  patterns like `*.link.json` → Links, the OS system icon, then a default.

This decision is centralized in the shared **DOM-first editor-icon resolver** ([`components/icons/icon-elements.ts`](../../../src/renderer/components/icons/icon-elements.ts)):

```typescript
createEditorIconElement({
    noLanguage: model.noLanguage,
    getIconElement: model.getIconElement,
    language: model.language,
    title: model.title,
});
```

`createEditorIconElement` accepts a duck-typed source rather than importing `EditorModel`, so `components/icons` stays decoupled from the editors layer. It prefers an editor's `getIconElement()` when available, then the language/file DOM resolver, and returns either `{ kind: "element", element }` or `null`. The resolver forces **no size and no color**: icons carry their own sizing, and leaving `color` unset lets the surrounding header color cascade — monochrome `currentColor` icons follow the header state, while explicitly-colored icons keep their own hue.

`getIconElement()` must return a fresh detached node for each call. A DOM node is single-use: passing the same node to a tab and a panel, or to two menu hosts, moves it to the later host and makes it disappear from the first. Build editor glyphs at the point of use rather than caching or sharing them. The theme icon module (`theme/icons.ts`) is a builder contract: `SvgIconComponent` exposes a required `createElement` function and optional `viewBox`; native callers use the builders in `components/icons/icon-elements.ts` and `theme/icons.ts`.

The Tools & Editors list keeps its **own** per-item icon in [`creatable-items.ts`](../../../src/renderer/api/creatable-items.ts) (it lists editor *types*, not live models), so a new editor icon must be set there too if the editor appears in that list.

## Page-tab titles and sound controls

`EditorModel.displayTitle` is the editor-owned presentation title for a page. It defaults to the
model's English `title`; `tab-title-registry.ts` applies the formatter registered for the editor id
when the tab or open-tabs sidebar needs a localized display value. The stored editor title and
script-facing page title remain English. Board titles use the shared `boardIdentity` service for
localized manifest names while preserving the model's title ownership rules.

Sound controls use the optional `IAudibleEditor` contract in `base/audible-editor.ts`. Editors that
own audio expose current audibility, mute state, whether to show a sound control while silent, and
the mute-all action through that contract. Tab presentation can then read audio state without
depending on individual editor classes; legacy editor-state fields remain a compatibility fallback.

## Page-tab context menu

A page tab's right-click menu has two tiers. The **tab-level** items (Close, Close Others, Close to Right, Open in New Window, Duplicate, Pin/Unpin) are built in `PageTabView.handleContextMenu`; which of them appear comes from `tabMenuAvailability` (`api/pages/page-tab-state.ts`), and they call only page/`PagesModel` operations. A locked board page shows only the editor items. The **editor-specific** items come from the editor model itself, through a single hook:

```ts
onGetMenuItems(): MenuItem[] {           // EditorModel default
    return this.contentHost?.onGetMenuItems?.() ?? [];
}
```

`PageTabView.handleContextMenu` appends `mainEditor.onGetMenuItems()` after the tab-level items and stamps `startGroup: true` on the first contributed item, so the tab owns the divider between the two tiers.

The default routes to the content host, which is the extensibility seam:

- **Text-bearing editors** get the full text-file menu for free — `TextFileModel.onGetMenuItems()` returns it, and every editor that wraps a `TextFileModel` host inherits it without per-editor code.
- **Non-text editors** override `onGetMenuItems()` to contribute their own items (Git Tree → "Open Git Root Folder" / "Copy Remote URL"; Image/Archive → the file-path items; Board → "Copy Board Path" / "Open Board Folder"). The Board editor appends its items after the base result so a content-host board retains its inherited text-file menu.
- An editor with nothing to add inherits the base default and a null content host, returning `[]` — so no disabled/irrelevant items appear.

The menu items themselves live in [`editors/shared/editor-menu-items.ts`](../../../src/renderer/editors/shared/editor-menu-items.ts):

- `textFileMenuItems(host)` — Save / Save As / Rename / file-path items / encryption group. The single home of the text-file menu; `TextFileModel.onGetMenuItems()` returns it, and `TextFileModel` owns `promptRename()` (the rename dialog).
- `filePathMenuItems(filePath)` — Show in File Explorer + Copy File Path. Reusable by any editor with an on-disk path (the text host, plus standalone Image / Archive editors). Disabled (not hidden) when the path is absent.

## Text content host

`TextFileModel` owns retained content and settings, file I/O, encryption and the content pipe, including the draft of unsaved text. `EditorModel.contentHost` exposes it for text-bearing editors.

Text-bearing editors hold a `TextFileModel` through `contentHost`. The trait transfers that same model between editors without re-reading or disposing it.

## CONTENT_HOST_TRAIT

Switchable text-bearing editors expose `CONTENT_HOST_TRAIT` so any owner can transfer their host to a new editor instance:

```typescript
const CONTENT_HOST_TRAIT = new TraitKey<IContentHostTrait>("content-host");

interface IContentHostTrait {
    extractContentHost(): TextFileModel;     // detach — old editor must NOT dispose it
    adoptContentHost(host: TextFileModel): void;  // take it back after a failed switch
    releaseContentHost(): void;              // drop it without flushing or hooks
}
```

The transfer runs through the **new** editor's `switchFrom(oldEditor)` (implemented by
`ContentHostSlot`, delegated to by `TextHostEditorModel` and composed by the board holders): it
reads the old editor's `CONTENT_HOST_TRAIT`, calls
`extractContentHost()` (which writes the old editor's pending edits, tears down its host subscriptions
and detaches without disposing), preserves the old editor's `id` for cache-file continuity, then
`adoptHost()`s the extracted host. Content, file path, modifications, I/O state, encryption
all survive the switch untouched because the host is the same object.
