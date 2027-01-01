# Model-View Pattern

This document describes the model-view pattern used for complex components in Persephone. Renderer
components use framework-free `VanillaView` classes and native DOM slots. A component of persephone-ui-kit has its
behaviour itself: it is a child of the view, and the model has only the state of the application.

This page covers the pattern, its classes, the implementation steps and the lifecycle. How to write the DOM side
(binding, props, selectors, dynamic children, virtualized views, deferred work) is in [Vanilla views](vanilla-views.md).

## Overview

The model-view pattern separates UI rendering (View) from business logic and state management (Model):

- **View**: a `VanillaView` class responsible for rendering UI and binding native event handlers
- **Model**: Class containing all logic, state, and event handlers

This separation provides:
- Cleaner, more testable code
- No cyclic dependencies in lifecycle code
- Possibility for alternative views reusing the same model
- Better code organization for complex components

## Editor chrome shapes

Editor views have three intentional shapes:

- **Chrome-free**: a standalone root with no shared shell.
- **`PageToolbarView`**: a non-text editor's page root plus the standard toolbar. Use it when the
  editor needs toolbar actions but not text-host controls, script panel, footer, or overlay.
- **`TextChromeView`**: the native host-aware shell for text editors. It owns the toolbar, focus/key
  handling, script panel and content-host footer; the editor-specific body sits in
  its `SlotContent` children slot.

Export a native main view as `EditorModule.View`; `AsyncEditorView` mounts it directly.
Page views compose their body views directly. `TextChromeView` and `PageToolbarView` compose
native child views and DOM slots.

The native main-view shape is used by the text-bearing editor set, including `svg`, `html`,
`markdown`, `grid`, `mermaid`, and `log-view`; the env-vars, board, and
file-diff bodies follow the same `VanillaView` shape. About guides also construct the Markdown body directly.

## When to Use

### Use Model-View Pattern When:
- A view has substantial state, event handling, or lifecycle work
- A view is long or difficult to test as one unit
- Several views need the same state transitions or domain operations

### Don't Use When:
- The view has only a small amount of local DOM state
- Component is small and easy to understand
- Simple presentational components

## Core Classes

### TComponentState (state.ts)

State shared by models and native views:

```typescript
import { TComponentState } from "../../core/state/state";

// Create state
const state = new TComponentState(defaultState);

// Read state
const current = state.get();

// Update state
state.set(newValue);
state.update((draft) => { draft.field = value; });

// Subscribe to changes in a native view or model owner; the listener gets no argument
const release = state.subscribe(() => {
    renderField(state.get().field);
});
```

### TComponentModel (model.ts)

Base class for component models:

```typescript
import { TComponentModel } from "../../core/state/model";

class MyViewModel extends TComponentModel<MyState, MyProps> {
    useProp = (): void => {
        // Access props
        const value = this.props.someValue;
        // Access (this.state.get()) and update state
        this.state.update((s) => { s.field = value; });
    };
}
```

### Native component-model driver

Creates and manages the model instance from a `VanillaView`:

```typescript
class MyView extends VanillaView<MyProps> {
    private readonly driver: ComponentModelDriver<MyState, MyProps, MyViewModel>;

    public constructor(props: MyProps) {
        super(props);
        this.driver = createComponentModelDriver(props, MyViewModel, defaultState);
        // Not in onDispose(): that hook is skipped for a view that was never mounted
        this.own(() => this.driver.dispose());
    }

    protected onMount(): void {
        this.driver.mount();
        this.bind(this.driver.model.state, (state) => state.field, (field) => {
            this.root.textContent = String(field);
        });
    }

    protected onUpdate(props: MyProps): void {
        // this.props is already the new value here; it cannot show what changed
        this.driver.update(props);
    }
}
```

## Implementation Pattern

### Step 1: Define State

```typescript
const defaultMyViewState = {
    isOpen: false,
    selectedIndex: 0,
    items: [] as string[],
};

type MyViewState = typeof defaultMyViewState;
```

### Step 2: Create Model Class

Handlers that a model hands to a view as callbacks must be arrow properties, not prototype
methods. A view commonly stores and invokes such a callback as a bare reference; a prototype
method then loses its model receiver when it reads `this` (`onClick: model.handleClick` passes no
receiver if `handleClick` is a method). Keep value-producing getters as getters; this rule applies to methods used as callbacks.

```typescript
interface MyViewProps {
    data: SomeData;
    onSelect?: (item: string) => void;
}

class MyViewModel extends TComponentModel<MyViewState, MyViewProps> {
    // Keep DOM-owning details in the view; expose a narrow typed port only
    // when model/facade behavior needs a mounted view capability.

    // Computed properties (getters)
    get selectedItem(): string | undefined {
        const { items, selectedIndex } = this.state.get();
        return items[selectedIndex];
    }

    // Event handlers (arrow functions for correct 'this' binding)
    handleClick = (index: number) => {
        this.state.update((s) => {
            s.selectedIndex = index;
        });
        this.props.onSelect?.(this.state.get().items[index]);
    };

    handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Enter") {
            this.state.update((s) => { s.isOpen = !s.isOpen; });
        }
    };

    // Lifecycle methods
    init = () => {
        window.addEventListener("resize", this.handleResize);
    };

    dispose = () => {
        window.removeEventListener("resize", this.handleResize);
    };

    private handleResize = () => {
        // Handle resize
    };
}
```

### Step 3: Create the native view

```typescript
class MyView extends VanillaView<MyViewProps> {
    private readonly driver: ComponentModelDriver<MyViewState, MyViewProps, MyViewModel>;

    public constructor(props: MyViewProps) {
        super(props);
        this.driver = createComponentModelDriver(props, MyViewModel, defaultMyViewState);
        this.own(() => this.driver.dispose());
    }

    protected onMount(): void {
        this.driver.mount();
        this.bind(
            this.driver.model.state,
            (state) => ({ isOpen: state.isOpen, selectedIndex: state.selectedIndex }),
            ({ isOpen, selectedIndex }) => {
                this.root.dataset.state = isOpen ? "open" : "closed";
                this.root.replaceChildren(isOpen ? document.createTextNode(String(selectedIndex)) : document.createTextNode(""));
            },
        );
        this.listen(this.root, "click", () => this.driver.model.handleClick(0));
        this.listen(this.root, "keydown", this.driver.model.handleKeyDown);
    }

    protected onUpdate(props: MyViewProps): void {
        this.driver.update(props);
    }
}
```

The lifecycle rules are in [Explicit model lifecycle and updates](#explicit-model-lifecycle-and-updates).

## Model and native view driver

`TComponentModel` owns props, state, handlers, and computed behavior. Driver-backed models
have an explicit `props` → `setProps` → `init` → `dispose` lifecycle. Put subscriptions and
asynchronous work in `init()` or model methods with clear cleanup; put DOM measurements and layout
reads in explicit view lifecycle hooks.

The model remains independent of DOM creation and rendering. The view owns a stable DOM root and
uses native events; the model receives domain values and callbacks rather than framework-specific
event objects. Two narrow exceptions are intentional: a model may read DOM geometry when that
measurement is the model's purpose, and it may own listeners for a bounded pointer-capture gesture that it starts and
cleans up as one operation. These exceptions must not become
general rendering or document-querying responsibilities.

### Mounted-view ports

When a model or facade must invoke a capability that exists only while a view is mounted, keep the
DOM or widget in the view and expose a narrow typed port through `editors/base/view-port.ts`.
The view attaches its port on mount and retains the returned detach callback for unmount or model
replacement. Detach clears only its own registration, so cleanup from an older view cannot erase a
newer attachment. The model reads the optional port and preserves its established no-view result or
error. Do not use the port to move rendering, DOM creation, or layout reads into the model.

## Vanilla lifecycle

`VanillaView<P>` is the framework-free lifecycle base at
[`src/renderer/view/vanilla-view.ts`](../../src/renderer/view/vanilla-view.ts).
Concrete views extend `VanillaView` directly; compose shared behavior through owned child views
rather than extending another view class, so every view remains inside the lifecycle checks.
Every concrete `VanillaView` declares a public constructor because the base constructor is
protected:

```typescript
class ExampleView extends VanillaView<ExampleProps> {
    public constructor(props: ExampleProps) {
        super(props);
    }
}
```

The constructor creates the stable root and may construct the model driver, view-owned state, and
child views whose ownership it claims. Whatever the constructor touches it must have created;
anything created by `onMount()` is touched only by `onMount()` and later. Constructors do not
install listeners, subscriptions, timers, or measurements, and constructor-created resources
register `own()` cleanup immediately. `mount()` builds child DOM and installs bindings; the owner
attaches the root before calling it when layout measurement matters. An `update(props)` before
mount stores props without calling `onUpdate`; `onMount()` renders from the stored props. Later
updates modify existing DOM without replacing the root. Inside `onUpdate`, `this.props` is already the
new value, so it cannot show what changed; see
[update and event hazards](vanilla-views.md#vanilla-update-and-event-hazards).

`claimViewOwnership()` and `child()` only establish ownership; they do not mount the child. An owner
that claims a view directly must mount it exactly once before handing its root to a keyed list, slot,
or other structural inserter, and must arrange disposal itself when it is not using `child()`.

Disposal is idempotent and depth-first: owned children are disposed first, then registered
resources in FIFO registration order, then `onDispose()`. Every cleanup is attempted and the first
error is rethrown after the full cleanup snapshot. If `onMount()` throws, the base rolls back the
registered children/resources, marks the view inert, skips `onDispose()` for the half-built view,
and rethrows the original mount error; a failed instance cannot be retried. The base makes the
view inert but does not detach its root; the adapter or structural helper that attached the root
owns detachment. A `VanillaView` claimed with `child()` leaves its parent's list when it is
disposed; use `releaseChild()` when the root must be detached as well, and for an owned view that is
not a `VanillaView`.

Both `VanillaView` and `TModel` own a `DisposableStore`. A helper that belongs to an owner may use a
dedicated `owner.disposables.child()` store so its cleanup occupies one stable slot in the parent's
FIFO order. The helper must still make its own `dispose()` idempotent and reject late registrations
after the helper or owner is disposed.

## Explicit model lifecycle and updates

For a vanilla view, use `createComponentModelDriver` from
[`src/renderer/core/state/model.ts`](../../src/renderer/core/state/model.ts), pump updates through
`driver.update(props)`, call `driver.mount()` from the view's mount hook, and register
`driver.dispose()` with `own()` when the driver is constructed. The driver performs its initial
prop pump during construction, before `mount()` calls `init()`. If `setProps()` only handles
post-mount changes, guard it with an `initialized` flag and set that flag from `init()` after the
initial state has been established. `dispose()` remains safe when the view is disposed before
mount and drains model-owned resources.

## Choosing a boundary

Views compose other views and components of the kit directly. A short end-to-end reference is
[`PagePipeStatusView`](../../src/renderer/components/pipe-status/PagePipeStatusView.ts) with `PagePipeStatusModel`: the driver, a state
subscription, a popover, native events and static CSS. Do not add a general-purpose renderer adapter
for ordinary DOM nodes or views.

## Derived values and prop updates

`TComponentModel` does not provide a lazy memo primitive. Values derived from props or state are
plain model fields, maintained at the write site so their invalidation is explicit and consumers
observe current values during synchronous notifications.

### Synchronous derive-on-write

When a setter changes an input, recompute every affected derived field in dependency order before
publishing the state change or notifying a view. Guard prop-derived work by input identity when
needed (keep the last input in a field: `this.props` is already the new value inside `setProps()`), and skip expensive derivations on unrelated writes when the dependency classification makes
that safe.

```typescript
class MyViewModel extends TComponentModel<MyState, MyProps> {
    // Derived field — maintained when the input changes
    filteredItems: Item[] = [];
    private items: Item[] | undefined;

    // this.props already holds the new props here, so compare with the last input
    setProps = (props: MyProps): void => {
        if (props.items === this.items) return;
        this.items = props.items;
        this.filteredItems = props.items.filter((item) => item.active);
    };

    // In View: model.filteredItems
}
```

The field is current before the next state/view consequence runs. If a derivation is genuinely
expensive and cannot be eagerly maintained, introduce an explicitly invalidated cache alongside
the write path that invalidates it; do not hide invalidation behind a dependency array.

### No derived field inside of `state.update`

While the function that is given to `state.update` runs, `this.state.get()` and every field derived from it still have the old values. A
value that is computed from them there is one step behind, without an error. Compute it before the update from explicit
values, and read conditions from the draft.

### Lifecycle Summary

| Primitive | Where to Define | When Evaluated |
|-----------|-----------------|----------------|
| Derived field | Model class | When an input setter or `setProps()` changes its dependencies |
| `init()` | Class | On explicit driver mount |
| `setProps(props)` | Class | After each driver prop pump, including the initial pump |
| `dispose()` | Class | On explicit driver/view disposal; owned cleanup is drained |

### Native update constraint

The native driver pumps props explicitly through `driver.update(props)`. Keep prop-to-state seeding
behind an identity guard in `setProps()` when the initial constructor pump must not trigger it; a
fixed-length `DepsGate` is appropriate when several inputs control the same update. Put DOM
measurement and layout reads in the View's mount/update hooks, and make asynchronous model work
cancellable so it cannot publish after disposal.

When a model state has many fields, subscribe to only the stored fields the View actually renders
with `VanillaView.bind(state, selector, render)`. Return direct references, primitives, or plain
objects of those values from selectors; never allocate an array in a selector. Derive mapped arrays
in the apply callback or maintain them as model fields at the write site, depending on ownership,
so structural/reference comparison does not turn a selector into an always-fire path. At an
owner/view boundary where a getter reconstructs a model list, use `sameItems` from
[`core/utils/utils.ts`](../../src/renderer/core/utils/utils.ts) to compare length and element identity
instead of comparing the fresh array reference. See [The props-pump
convention](vanilla-views.md#the-props-pump-convention).

---

## Examples in Codebase

| Component | Model | Description |
|-----------|-------|-------------|
| `GridEditor` | `GridEditor` / `GridEditorView` | Grid editor with filters and sorting |
| `MarkdownEditor` | `MarkdownEditor` / `MarkdownEditorView` | Markdown preview with scroll state |
| `ImageEditor` | `ImageEditor` / `ImageEditorView` | Image viewer with zoom and pan |
| Settings sections | `BrowserProfilesSectionModel`, `McpSectionModel`, and focused section views such as `MicrophoneAudioSectionView` | Composite settings operations and external status subscriptions; single-key controls use the reusable settings field views |

## Benefits

1. **Stable handlers** - Model methods are stable (the class instance does not change)
2. **No cycled dependencies** - State updates don't recreate handlers
3. **Easy testing** - Test model class without rendering
4. **Alternative views** - Same model, different UI (desktop/mobile)
5. **Cleaner code** - Logic separated from rendering
6. **Better organization** - State, handlers, computed values grouped in model

## Anti-patterns to Avoid

1. **Don't put rendering logic in model** - Model computes values, view renders them
2. **Don't access DOM directly in model** - Use refs and methods
3. **Keep view lifecycle explicit** - Use `VanillaView` lifecycle methods and model methods
4. **Don't treat `setProps()` as a pre-init hook** - The driver performs an initial prop pump before `init()`; guard post-mount work when necessary
5. **Don't use a selector for plain model fields** - Subscribe to reactive state and use explicit prop/update handling for plain fields
6. **Don't leave asynchronous model work uncancellable** - Release subscriptions and reject or cancel deferred work during `dispose()`
