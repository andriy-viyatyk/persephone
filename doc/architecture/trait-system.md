# Trait System

## Overview

The trait system is a universal mechanism for **capability declaration and drag-and-drop type negotiation**. It is a foundational architectural primitive — on par with the state system and event channels.

### Problems it solves

1. **Drag-and-drop type safety** — A drag carries a typed, serializable payload, and a central registry describes what it can do. Drop targets do not compare ad-hoc strings or MIME types.

2. **Cross-type drops** — A category tree can accept links dragged from the link editor. The drop target checks whether the payload's traits include `LINK` — without knowing what dragged it.

### Trait-based data binding

`Traited<T>` also lets UIKit list components read any item shape: `ListBox`, `Select`, `MultiSelect` and `MultiListBox` use `LIST_ITEM_KEY` (`uikit/ListBox/types.ts`), `SegmentedControl` uses `SEGMENT_KEY`, and `RadioGroup` has its own key. The authoring rule is [UIKit Rule 3](../../src/renderer/uikit/CLAUDE.md#rule-3--trait-based-data-binding-listcollection-components).

---

## Core Primitives

All four types are in `/src/renderer/core/traits/traits.ts`, exported from `/src/renderer/core/traits/index.ts`.

### `TraitKey<T>`

A typed key for a specific capability. The phantom type `T` ensures `get()` returns the right implementation type.

```typescript
class TraitKey<T> {
    readonly symbol: symbol;
    constructor(readonly name: string);
}

// Usage: define a typed key once, use it everywhere
export const LINK = new TraitKey<LinkTrait>("Link");
```

### `TraitSet`

A bag of trait implementations. Supports method chaining.

```typescript
class TraitSet {
    add<T>(key: TraitKey<T>, impl: T): this;
    get<T>(key: TraitKey<T>): T | undefined;
    has(key: TraitKey<unknown>): boolean;
}

// Usage: define what a type "can be"
const linkTraits = new TraitSet()
    .add(LINK, {
        getItems: (data) => (data as LinkDragData).items,
        getSourceId: (data) => (data as LinkDragData).sourceId,
    });
```

### `Traited<V>`

Bundles a value with its capability descriptions.

```typescript
interface Traited<V = unknown> {
    readonly target: V;
    readonly traits: TraitSet;
}
```

### `traited()` and `isTraited()`

```typescript
// Create a Traited wrapper
function traited<V>(target: V, traits: TraitSet): Traited<V>;

// Type guard — distinguishes T[] from Traited<T[]>
function isTraited<V = unknown>(value: unknown): value is Traited<V>;
```

> **Why no auto-discovery?** Attaching a symbol property to an object was considered and rejected. Symbol properties are silently lost on object spread (`{...obj}`), `JSON.parse`/`stringify`, and Immer-produced copies. Only explicit `traited(data, traits)` is supported.

---

## TraitRegistry

Defined in `/src/renderer/core/traits/TraitRegistry.ts`.

`TraitSet` objects contain functions and **cannot survive serialization** — they cannot be stored in `dataTransfer` across windows. The registry bridges this gap: drag payloads carry a serializable `{ typeId, data }` pair, and drop targets look up the `TraitSet` from the registry by `typeId`.

```typescript
class TraitRegistry {
    register(typeId: TraitTypeId, traits: TraitSet): void;
    get(typeId: string): TraitSet | undefined;
    has(typeId: string): boolean;
}

export const traitRegistry = new TraitRegistry();  // Global singleton
```

### TraitTypeId enum

Every draggable type must have a `TraitTypeId`. Values are serializable strings.

```typescript
export enum TraitTypeId {
    ILink             = "ILink",
    BrowserTab        = "BrowserTab",
    PinnedLink        = "PinnedLink",
    PageTab           = "PageTab",
    GridColumn        = "GridColumn",
    MenuFolder        = "MenuFolder",
    PinnedEditor      = "PinnedEditor",
    OsFile            = "OsFile",       // OS files dropped from the desktop
    MnemeLink         = "MnemeLink",    // a Mneme tree node
}
```

`ILink`, `OsFile` and `MnemeLink` have registered TraitSets, so drop targets can query their traits. The other values are type discriminators only — the drop handler checks `payload.typeId === TraitTypeId.PageTab` directly and does not need trait resolution.

### Registration

Registration happens once when the registration module loads. Most trait modules register their own
sets. The renderer's `api/core-bootstrap.ts` registers `OsFile` and `ILink` because their accessors
use app-level services; application startup imports this composition module once. Keep those
registrations there rather than moving them back into the trait definitions.

```typescript
// src/renderer/content/tree-providers/mnemeLinkTraits.ts
traitRegistry.register(TraitTypeId.MnemeLink, mnemeLinkTraits);
```

> **Registered TraitSets:** `ILink` (`LINK` *and* `FILE_LINK` — a link to a local file also yields its bytes), `OsFile` (the `FILE_LINK` trait), and `MnemeLink` (both `LINK` *and* `FILE_LINK`). The remaining `TraitTypeId` values are type discriminators only. Cross-type drops include dropping links into a category tree, dropping **OS files, file-tree nodes, or links into a link collection**, and dropping **OS files, local-file links, or Mneme nodes into the Mneme tree** via the `FILE_LINK` trait (see "File content drops" below).

---

## Drag-and-Drop Utilities

Defined in `/src/renderer/core/traits/dnd.ts`.

### Drag source helpers

```typescript
/**
 * Serialize a typed payload into the native dataTransfer.
 * Sets MIME type "application/persephone-trait".
 * Also sets effectAllowed = "move".
 */
function setTraitDragData(
    dataTransfer: DataTransfer,
    typeId: TraitTypeId,
    data: unknown,
): void;
```

### Drop target helpers

```typescript
/** Read and parse the trait payload. Returns null if not a trait drag. */
function getTraitDragData(dataTransfer: DataTransfer): TraitDragPayload | null;

/**
 * Check if a drag event carries trait data.
 * Use in onDragEnter/onDragOver to decide whether to accept.
 * Checks dataTransfer.types — works correctly before drop completes.
 */
function hasTraitDragData(dataTransfer: DataTransfer): boolean;

/** Look up the TraitSet from the registry by payload.typeId. */
function resolveTraits(typeId: string): TraitSet | undefined;
```

### Payload shape

```typescript
interface TraitDragPayload {
    typeId: string;   // Matches a TraitTypeId value
    data: unknown;    // Type-specific serializable payload
}
```

### Only drags this document started (US-2145)

Any drag can carry the `application/persephone-trait` MIME type: a web page in a browser tab can set
it in its own `dragstart`, and Chromium hands that drag to the app window when it leaves the page.
`setTraitDragData` therefore stamps the serialized payload with a fresh per-drag `nonce` kept in this
document's memory, and `getTraitDragData` returns a payload only when its nonce matches the active
one (`hasTraitDragData` is false while no host drag is active). Document capture listeners end the
nonce on `dragend`, right after a `drop` (deferred, so drop handlers still see it), and on the next
`pointerdown` (a source removed mid-drag never delivers `dragend` to the document). Consequences:

- Call `setTraitDragData` only from a `dragstart` handler in the host document.
- Trait drags work only inside the window where they started; dragging a trait item into another
  Persephone window is ignored. Cross-window **tab** moves are unaffected: they use the separate
  `application/persephone-tab` MIME, whose target-side data only asks main's `DragModel` to pair it
  with the source window's own `dragend` event.
- OS file drops do not use the MIME type: `GlobalEventService.captureDrop` attaches their descriptor
  to the event (`getTraitDragDataFromEvent`), so they keep working.

---

## Pattern: Adding a New Draggable Type

Follow these steps when introducing a new draggable data item.

### Step 1 — Add a TraitTypeId

In `/src/renderer/core/traits/TraitRegistry.ts`, add the new type to the enum:

```typescript
export enum TraitTypeId {
    // ... existing values ...
    MyNewType = "MyNewType",
}
```

### Step 2 — Define the trait interface and payload shape

Create a file co-located with the editor (e.g., `myEditorTraits.ts`):

```typescript
import { TraitKey, TraitSet, TraitTypeId, traitRegistry } from "../../core/traits";

// Payload — must be JSON-serializable
export interface MyDragData {
    id: string;
    // add other fields as needed
}

// Trait interface — what consumers can do with MyNewType
export interface MyTrait {
    getId(data: unknown): string;
    // add more accessors as needed
}

export const MY_TRAIT = new TraitKey<MyTrait>("MyTrait");

const myTraits = new TraitSet()
    .add(MY_TRAIT, {
        getId: (data) => (data as MyDragData).id,
    });

// Register at module load time
traitRegistry.register(TraitTypeId.MyNewType, myTraits);
```

### Step 3 — Wire the drag source

Import the traits file in the drag source view so the `traitRegistry.register()` call runs, and call `setTraitDragData` from the native `dragstart` handler. A drag that must not start calls `preventDefault()`:

```typescript
// ui/tabs/PageTabView.ts (shortened)
private handleDragStart(event: DragEvent): void {
    const page = this.props.model;
    if (!canDrag(page)) {
        event.preventDefault();
        return;
    }
    setTraitDragData(event.dataTransfer!, TraitTypeId.PageTab, { key: page.id });
}
```

The view installs it with `this.listen(this.root, "dragstart", ...)`, so disposal removes the listener.

### Step 4 — Wire the drop target

Check `hasTraitDragData` in `dragenter` / `dragover` and call `preventDefault()` to accept, then handle `drop`:

```typescript
// ui/tabs/PageTabView.ts (shortened)
private handleDrop(event: DragEvent): void {
    const payload = getTraitDragData(event.dataTransfer!);
    if (payload?.typeId !== TraitTypeId.PageTab) return;
    const sourceId = (payload.data as { key: string }).key;
    if (sourceId !== this.props.model.id) pages.layout.moveTab(sourceId, this.props.model.id);
    event.preventDefault();
    event.stopPropagation();
}
```

That is an exact type check. To accept every type that shares a trait, resolve it instead, as `components/tree-provider/drop-dispatch.ts` does:

```typescript
const traits = resolveTraits(payload.typeId);
const linkTrait = traits?.get(LINK);
const items = linkTrait?.getItems(payload.data) ?? [];
```

---

## Pattern: Component-Level Reorder (Type Discriminator Only)

Some drags reorder items within a single component (tab reorder, grid column reorder, pinned editors). These don't need cross-type drops or trait resolution — the `TraitTypeId` is used only to confirm the drag originated from the right component. No `TraitSet` is registered.

The Tools & Editors categories use `PinnedEditor`. Its payload has a `kind`: `source` (an editor or registered board from the tree), `category-item` (a row already in a category) or `category-block` (a whole category). `editors/tools-hub/EditorCategoryColumnListView.ts` starts and accepts these drags; a drop on the tree (`EditorsTreeView.ts`) removes the item from its category. Check the payload shape before use, as `isEditorCategoryDragData` does.

Example from the native `BrowserTabsPanel.ts`:

```typescript
// Drag source
const onDragStart = (event: DragEvent): void => {
    event.stopPropagation();
    setTraitDragData(event.dataTransfer, TraitTypeId.BrowserTab, { tabId: tab.id });
};

// Drop target
const onDrop = (event: DragEvent): void => {
    event.preventDefault();
    const payload = getTraitDragData(event.dataTransfer);
    if (!payload || payload.typeId !== TraitTypeId.BrowserTab) return;
    const data = payload.data as { tabId: string };
    model.moveTab(data.tabId, tab.id);
};
```

---

## Pattern: Nested Element Drag Counting

HTML5 `dragleave` fires when the pointer moves from a target into a **child element**. Without a counter the drop highlight flickers at every child boundary. Count `dragenter` against `dragleave` and act only on the first enter and the final leave.

`uikit/shared/drag-enter-counter.ts` (`DragEnterCounter`) does the counting per target key: `enter(key)` is `true` for the first enter, `leave(key)` is `true` for the final leave, `clear()` on drop and drag end. `uikit/shared/drop-target-tracker.ts` (`DropTargetTracker`) adds one cancellable hover timer and `dispose()`:

```typescript
// a view or model with many rows (see uikit/Tree/TreeDndModel.ts)
private readonly dropTargets = new DropTargetTracker<string>();

onDragEnter(key: string): void {
    if (this.dropTargets.enter(key)) this.highlight(key);
}
onDragLeave(key: string): void {
    if (this.dropTargets.leave(key)) this.clearHighlight(key);
}
onDrop(): void {
    this.dropTargets.clear();
}
```

Used by `TreeDndModel` and `CategoryViewModel`. A single element may keep one number instead (`PageTabView`, `BrowserTabsPanel`, `PinnedLinksPanelView`, `folder-item-record.ts` (Menu Bar folder rows)); reset it on drop. An element with no interactive children needs no counter.

---

## Pattern: Reorder With a Drop Indicator

The list does not move while dragging: it shows where the item will go and reorders on `drop`. Hover cannot read the payload, so a **module-level variable** holds the dragged index:

```typescript
// editors/link-editor/PinnedLinksPanelView.ts (shortened)
let draggingPinIndex = -1;

private readonly handleDragStart = (event: DragEvent): void => {
    draggingPinIndex = this.props.index;
    setTraitDragData(event.dataTransfer!, TraitTypeId.PinnedLink, { index: this.props.index });
};

private readonly handleDragOver = (event: DragEvent): void => {
    if (!hasTraitDragData(event.dataTransfer) || draggingPinIndex < 0
        || draggingPinIndex === this.props.index) return;
    event.preventDefault();
    event.dataTransfer!.dropEffect = "move";
};

private readonly handleDrop = (event: DragEvent): void => {
    event.preventDefault();
    const payload = getTraitDragData(event.dataTransfer!);
    if (!payload || payload.typeId !== TraitTypeId.PinnedLink) return;
    const data = payload.data as { index: number };
    if (data.index !== this.props.index) this.props.model.reorderPinnedLink(data.index, this.props.index);
};

private readonly handleDragEnd = (): void => {
    draggingPinIndex = -1;
};
```

---

## Pattern: Tree Trait Integration

`Tree` has built-in trait drag-and-drop support via props — no custom handlers needed in the consumer. `TreeProviderView` passes:

```typescript
traitTypeId: TraitTypeId.ILink,        // makes rows draggable
getDragData: this.getDragData,         // payload for a drag
acceptsDrop: true,                     // enables drop highlighting
canTraitDrop: this.canTraitDrop,       // (source, payload, level, event) => boolean
onTraitDrop: this.onTraitDrop,         // (source, payload, level, event) => void
```

`TreeDndModel` installs the native `dragstart`, `dragenter`, `dragover`, `dragleave` and `drop` handlers and counts enters with a `DropTargetTracker`. Return `null` from `getDragData` to prevent dragging a specific node.

**A tree drag may carry N items.** In a multi-select tree (`multiSelect`, currently the Explorer
panel) a drag that starts on a *selected* row carries the whole selection; a drag on an
unselected row carries that row alone and leaves the selection untouched, the way Windows Explorer
behaves. `TreeProviderViewModel.dragItemsFor(node)` makes that call and feeds **both** payload
paths — `getDragData`'s `LinkDragData.items` and the native OS drag-out's path list. It prunes any
item living inside a dragged folder (the folder already carries them, and handing the OS
overlapping paths would copy the inner files twice) and never includes the tree root. Drop
consumers were already plural (`LinkDragData.items`, `FILE_LINK.getFiles`), so this changed the
payload size, not the contracts.

A drag source can choose its **trait-type id** instead of defaulting to `ILink`. `TreeProviderView` passes `provider.dragTraitTypeId ?? TraitTypeId.ILink`, so a provider whose nodes carry extra capabilities drags under its own registered TraitSet — e.g. `MnemeTreeProvider` returns `MnemeLink`, whose set implements `LINK` *and* `FILE_LINK`.

### Dragging files out to the OS (`onDragStartOverride`)

`Tree` also exposes `onDragStartOverride?(source, level, e) => boolean`, a first-chance `dragstart` hook that runs **before** the trait payload is built. Returning `true` signals that the handler took over the gesture (it already called `e.preventDefault()`); the `Tree` then skips its own trait-drag setup. This keeps UIKit free of Electron/IPC — the app layer supplies the native behavior.

`TreeProviderView` uses it so that **every** local-file-provider row drag is a native OS drag: it hands off to `webContents.startDrag` (via the `startOsFileDrag` IPC endpoint → `src/main/os/os-drag-service.ts`), producing a real Windows **CF_HDROP** drag that Windows Explorer and Microsoft Teams accept as a file copy. No modifier is needed.

One gesture serves both directions because a native OS drag dropped **back inside** a Persephone window re-enters as an ordinary OS file drop: `GlobalEventService.captureDrop` tags it (capture phase) with an `OsFile` (`FILE_LINK`) descriptor, so trait-aware drop targets receive it identically to a drop from Windows Explorer. The drag payload is therefore always `FILE_LINK` (never `LINK`/`sourceId`), which is why a drop into another Explorer folder is treated as an import rather than a same-source move — the move-vs-copy choice is instead offered at drop time (see the `FILE_LINK` import branch below). Non-file providers (Mneme, archive, link collections) don't start an OS drag; they keep the in-process HTML5 trait drag.

The folder-content view drags out the same way, through the same override prop on `LinksList` /
`LinksTiles` (see [secondary-views.md](secondary-views.md) §12). It has no second, in-process path:
because the override is gated to the local-file provider and returns `true` for every draggable
row there, the trait payload is only ever reached when nothing is draggable — so its list
components keep their single-item trait payload rather than carrying an unused plural one. The tree
needs both paths only because it also serves Mneme and link-collection providers, where the trait
drag is live.

**Hover cannot inspect the payload.** Chrome's protected mode releases only `dataTransfer.types`
during `dragenter`/`dragover` — the data itself arrives at `drop`. So a drop target's hover
decision is necessarily *type-level* (would this view accept a drag of this kind at all), and any
check that needs the actual items — above all "is this folder inside the set being dragged" — can
only run at drop time and must fail there, with a message, rather than by refusing the hover.

---

## Pattern: File Content Drops (`FILE_LINK`)

The `FILE_LINK` trait (`core/traits/fileLinkTraits.ts`) marks an object that can **yield file content**:

```typescript
interface IFileLink { name: string; filePath?: string; getBytes(): Promise<Uint8Array>; }
interface FileLinkTrait { getFiles(data: unknown): IFileLink[]; }
export const FILE_LINK = new TraitKey<FileLinkTrait>("FileLink");
```

A drop target dispatches **by trait + source + its own capability** — it never checks "what kind of object is this". `resolveTraitDrop` (in `components/tree-provider/drop-dispatch.ts`) resolves the payload's traits for the Mneme, File, Archive, and link-collection trees and for folder pages; `executeTraitDropAction` is the one executor, reached through `ProviderItemController.canDrop` / `drop`. The order is:

The source id of a tree is `treeDragSourceId(provider)`: the provider's `dragSourceId` when it declares one, else its `sourceUrl`. A link collection declares its file path, or the editor id while it has none, so it is asked for at drag and drop time.

1. `LINK` present **and** `getSourceId(data) === treeDragSourceId(provider)` → **move** within the provider (file rename, or category reassign for a collection) — same store, even across windows.
2. else `LINK` present **and** the target implements `importLinks` → **catalog add/move** by href (store link metadata; a duplicate href is *moved* into the target category, not duplicated).
3. else file content present (`FILE_LINK.getFiles(data).length > 0`) **and** the target implements `importFiles` → **import/copy** the bytes (`getBytes()` → store). For a provider whose `treeActionPolicy` allows moving real files (the local-file provider), the drop executor routes this to `dropOsFilesInto`, which offers a **Move / Copy / Cancel** choice (Move only when the items are real files with a `filePath`) and applies it via `transferLocalFiles` (`local-file-actions.ts`; `planCopy` / `runCopy` in `api/copy-files.ts`); other byte-backed targets (Mneme uploads) use the plain `importFiles` copy.
4. else **ignore** — there is no rename fallback, so a file-backed target never feeds a foreign href to `rename`.

A drop has one target path, `DropTarget.path`: the provider's list path, which moves, copies and both imports get.
A file row means its own folder. `MnemeTreeProvider.importFiles` also accepts an `mneme://` href, for scripts.

Two target capabilities decide branches 2 and 3:

- **`importLinks`** (catalog targets — a link collection) — stores link metadata by href.
- **`importFiles`** (byte-backed targets — Mneme uploads, File tree writes) — copies file content.

**Links are checked before file content (branch 2 before 3)** so that any node exposing a usable link href — a Mneme document, an http link, a local-file path — becomes a proper link when dropped on a target that catalogs by reference, rather than being copied as bytes. Only catalog providers implement `importLinks`; file-backed targets (File, Mneme, Archive) have no `importLinks` and fall through to the byte-copy branch, so dropping a node *into* a Mneme root still copies the document. Every link href is a usable, openable URL (a Mneme node's href is the canonical `mneme://{root}/{path}` — see [`mneme-link.ts`](../../src/renderer/content/mneme-link.ts)), so there is no "broken href" case to guard against.

Because dispatch keys on traits + capability, a producer becomes droppable with **zero target changes**:

- **`ILink`** — any link; `LINK` (identity) **+** `FILE_LINK` (a link whose href is a *local file* yields its bytes via `fs`; a URL yields none). So a local-file link copies into Mneme, while a URL link is ignored there; a file dragged from the File tree creates a link in a collection or copies into Mneme.
- **`OsFile`** — OS desktop files/folders; `FILE_LINK` only; `getBytes` reads from disk.
- **`MnemeLink`** — a Mneme tree node; `LINK` (so a same-root drop moves) **+** `FILE_LINK` (so a drop into a *different* Mneme root — or another window — copies the document via download → upload; `getBytes` reads the source over MCP through the shared connection).

The `LINK`/`FILE_LINK` split keeps each trait single-purpose: identity lives in `LINK`, content in `FILE_LINK`. A node can carry both; the dispatch order and the target's declared capabilities decide what actually happens.

---

## Current Registration Map

| TraitTypeId | Drag source | Drop targets | TraitSet registered |
|---|---|---|---|
| `ILink` | `LinksListView`, `LinksTilesView`, `TreeProviderView` | `TreeProviderView` and folder pages (link collection, Mneme tree) | Yes — `LINK` + `FILE_LINK` traits |
| `BrowserTab` | `BrowserTabsPanel` | `BrowserTabsPanel` (reorder) | No |
| `PinnedLink` | `PinnedLinksPanelView` | `PinnedLinksPanelView` (reorder) | No |
| `PageTab` | `PageTabView` | `PageTabView`, `RightPageTabsView` (reorder) | No |
| `GridColumn` | none (declared only) | none | No |
| `MenuFolder` | `folder-item-record.ts` (Menu Bar folder rows) | `folder-item-record.ts` (Menu Bar folder rows, reorder) | No |
| `PinnedEditor` | `EditorsTreeView`, `EditorCategoryColumnListView`, `BoardsTreeView` | `EditorCategoryColumnListView` (assign), `EditorsTreeView` (remove from category) | No |
| `OsFile` | OS desktop file drag (synthesized in the capture-phase drop handler) | `TreeProviderView` (Mneme tree, link collection import) | Yes — `FILE_LINK` trait |
| `MnemeLink` | `TreeProviderView` (Mneme tree) | `TreeProviderView` (Mneme tree) | Yes — `LINK` + `FILE_LINK` traits |

---

## Key Files

| Purpose | File |
|---------|------|
| Core primitives (TraitKey, TraitSet, Traited) | `/src/renderer/core/traits/traits.ts` |
| TraitRegistry + TraitTypeId enum | `/src/renderer/core/traits/TraitRegistry.ts` |
| Drag-and-drop utilities | `/src/renderer/core/traits/dnd.ts` |
| Public exports | `/src/renderer/core/traits/index.ts` |
| ILink trait definition | `/src/renderer/core/traits/linkTraits.ts` |
| App-backed `OsFile` and `ILink` registrations | `/src/renderer/api/core-bootstrap.ts` |
| Tree trait props | `/src/renderer/uikit/Tree/TreeModel.ts` |
