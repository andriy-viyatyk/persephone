# Vanilla views

How to write the DOM side of a `VanillaView`: update hazards, binding, the props pump, dynamic children, virtualized
views, imperative widgets and deferred work. The classes, the model split and the lifecycle are in the
[model-view pattern](model-view-pattern.md), and what to take for a control, a list or a dialog in
[Writing UI in Persephone](../../src/renderer/controls/CLAUDE.md).

"Update" on this page is that of a `VanillaView`. A component of persephone-ui-kit is different: its `update` takes only what
changes, compares it with what it has, and keeps what the user enters.

## Vanilla update and event hazards

`VanillaView.update(props)` stores the new props before it calls `onUpdate(props)`. Therefore
`this.props` is already the new value inside `onUpdate`; it is never the previous props. If a view
needs to compare old and new values, keep the old snapshot explicitly and update it after the
comparison.

Store writes are synchronous notifications. A handler that writes to a model may cause the view
to refresh its fields and per-row records before the handler returns. Capture values needed after
the write before performing it, and do not read a mutable `this.*` field or row record after a
write unless the refreshed value is explicitly what the handler wants. Reading a mutable view field
after a write can create a race that typecheck, lint, and production builds will not detect.

Never replace the `data-type` that a view of `controls/` or `createPanelElement` has written, and never assign `className` on its
root: stylesheets hang on both, those of the kit on `pk-…`. Add a class with `classList` or a separate data attribute for
application-specific state.

`VanillaView.listen()` returns an idempotent release function in addition to registering the normal
dispose cleanup. Keep that handle when the target can be removed or replaced while the view stays
alive, and call it before detaching the target. A stable root listener can be installed once and
delegated to current descendants instead. Virtualized cells are a third case: `PooledRowHost` installs its listeners once for each
wrapper and not for each occupant; the wrappers keep them while they are recycled, and the owning view disposes them. Do not turn
that into a registration at each render, and do not dispose a row view because its wrapper has left the visible window.

```typescript
const release = this.listen(transientButton, "click", this.handleClick);
// Before replacing/removing transientButton:
release();
transientButton.remove();
```

## Binding and direct DOM work

Use `bind(state, selector, apply)` for a state-to-DOM projection that must remain synchronized. The
initial application is immediate and the callback is guarded after disposal. It returns an
idempotent release handle; a binding to a fixed source may rely on the view's final cleanup, while
a replaceable source must retain the handle and call it before binding the replacement. Release
the old source first, then subscribe to the new one so the new source's current value is applied
immediately. A callback should capture its source identity and ignore an already-dispatched
notification from a source that has since been released. Repeatedly calling `bind()` for a changing
source without releasing the prior handle stacks subscriptions.

Selectors must read only the reactive state argument. Do not reach through the model to a lazy
getter or a directly-assigned field: those values are not dependencies observed by the state
subscription. If a derived value is needed, derive it from the state snapshot (or use a helper that
accepts that snapshot) so every reactive input participates in comparison. A selector must not
allocate a fresh array; derive mapped arrays in the apply callback instead. Do not use `bind` as a
replacement for all DOM work: structure, input/event feedback, root attributes, focus, and
layout-sensitive reads remain explicit view code. View fields hold DOM references; models receive
view-owned refs through explicit commands or setters and never query the document.

```typescript
protected onMount(): void {
    this.title = document.createElement("span");
    this.root.append(this.title);
    this.driver.mount();
    this.bind(this.driver.model.state, (state) => state.title, (title) => {
        this.title.textContent = title;
    });
}
```

For an event or state subscription that is owned by a view, use `ownSubscription()` so the single
function-disposer contract is visible at the ownership boundary:

```typescript
this.ownSubscription(model.state.subscribe(this.handleStateChange));
```

Keep the returned release handle when the source can be replaced. Release the old subscription
before registering the replacement; this prevents both stale callbacks and unbounded disposer
growth during rebinding.

DOM structure should use `document.createElement`, explicit properties, and `append`. Static,
code-owned `innerHTML` is acceptable when clearer, but runtime data must never be interpolated
into markup. `replaceChildren` is allowed for a region the view owns outright, never for a
[`KeyedList`](../../src/renderer/view/keyed-list.ts)-managed container. For conditional
owned roots, use [`SubtreeSwap`](../../src/renderer/view/subtree-swap.ts).

## The props-pump convention

The native view boundary has a deliberate split: props configure a child when it is constructed;
live data reaches the child through a shared model that the child subscribes to, or through a
targeted setter method. `update(props)` is therefore an exceptional configuration operation, not a
render pass for pushing current data through every descendant.

[`PageContentView`](../../src/renderer/ui/app/PageContentView.ts) is the worked reference. It takes
only `{ pageId }` as construction-time configuration, finds the page, and subscribes to
the `pages` model itself. A parent may retain a slot or other structural identity while the child owns
the live subscription for the data it renders. If a child cannot subscribe to a model, expose the
smallest targeted setter needed for that live value rather than rebuilding a props object and
calling `update()` for every state dispatch.

This convention does not eliminate channels for values that do not exist at construction time, such as a grid that a mounted branch
makes and hands to its host by a callback. Likewise, editor roots that capture a stable
model may reject an unexpected model-identity replacement at their boundary. These cases are
separate from the `VanillaView.update()` equality decision.

### Native attributes

A view that is a native button or input passes its other props on to the element with `NativeProps`
([`view/dom-props.ts`](../../src/renderer/view/dom-props.ts)). It gets the names of the props that the view handles itself:

```typescript
// controls/ButtonView.ts
export interface ButtonProps extends NativeButtonAttributes, ButtonOwnProps {}

const OWN: Record<keyof ButtonOwnProps | "type", true> = {
    name: true, title: true, disabled: true, variant: true, size: true, icon: true, children: true, type: true,
};

private readonly native = new NativeProps(this.root, OWN);
```

The type of `OWN` makes a new prop a compile error until it is listed. `native.apply(props)` writes only what has changed, so an
attribute that a menu or popover has written to the button stays. `native.clear()` belongs into `own()`. Don't write a list of
other props by hand, and add an attribute to `NativeAttributes` only when a view uses it.

### Stable callbacks are fields

Every `onX` handler that crosses a props or update boundary is a bound method stored as a field and
created once, when the receiver compares it or hands it on. Do not allocate it in a props builder or an update path.
`renderCell` in [`PooledRowHost`](../../src/renderer/view/pooled-row-host.ts) is the strict case: the grid compares it by identity, and a
new function would repaint every visible cell at every update.

`VanillaView.update()` has no equality gate, so a parent can push fresh props at each update; a new function identity turns that
into needless work below even when its behaviour has not changed. A stable field can still read the view's current
props or model state when it is invoked, so identity and behavior are separate concerns. `NativeProps` takes a new handler without
registering a listener again, so `onClick` of a button may be an arrow.

An inline arrow in a construction-time descriptor is legitimate when that descriptor is built once
and retained, such as a menu item or toolbar button. It does not create identity churn on an update
path and costs nothing in that case. This exception is about the lifetime of the descriptor, not a
permission to put arrows back into a props builder that runs during updates.

### Selector authoring

Check the implementation of
[`TOneState.subscribe()`](../../src/renderer/core/state/state.ts) before judging a selector.
The overload with `subscribe(listener, selector)` evaluates the selector at subscription time and
after each dispatch, then delivers only when `compareSelection(last, next)` reports a change.
`compareSelection` recursively compares plain-object fields, but compares arrays, `Map`, `Set`,
`Date`, and `RegExp` values by identity
([`compareSelection`](../../src/renderer/core/state/state.ts)).

Consequently, a selector must never return a freshly allocated array:

```ts
// Wrong: a new array is unequal by identity on every dispatch.
(state) => state.pages.map((page) => page.id)
```

That selector fires its listener on every dispatch, including dispatches unrelated to pages. It is
strictly worse than the whole-state selector it appears to improve on, and the regression is silent:
typechecking, linting, and the build do not detect it. Return a direct state reference, a primitive,
or a plain object containing only those values. A fresh plain object is safe when its fields are
direct references or primitives because plain objects are compared recursively. Derive mapped
values in the apply callback, as `PagesView.managerProps()` does
([`PagesView.ts`](../../src/renderer/ui/app/PagesView.ts)).

A whole-state selector `(state) => state` on a small model-owned state is correct when the view
renders most of that state. Narrowing it is churn, not an improvement. The target is a whole-state
selector on hot, global, frequently-dispatched state. Do not call a wide selector a defect until
these comparison semantics and the actual state shape have been checked.

The overload without a selector is different: `state.subscribe(() => ...)` registers the listener
directly and fires it on every dispatch
([`state.ts`](../../src/renderer/core/state/state.ts)). On hot state, project the fields
you read, as `PageTabsView` does for the page fields and effective editor flags
([`PageTabsView.ts`](../../src/renderer/ui/tabs/PageTabsView.ts)).

Projection is not permission to substitute a convenient stored field for a derived value without
proof. The `PageTabsView` projection (`syncPageLayoutSubscriptions()`) uses the stored
`state.encrypted` flag while the effective
`TextFileEncryptionModel.encrypted` value is derived from content and password
([`documentKind`](../../src/renderer/editors/content-host/document-state.ts)).
That substitution is safe only while every write path maintains the invariant. Here, the host's
writers of `content` set `state.encrypted` from `documentKind` in the same update (for example
[`TextFileModel.changeContent()`](../../src/renderer/editors/content-host/TextFileModel.ts)).
Any projection that relies on such an invariant must cite the maintaining write path at the
projection site; otherwise it can silently stop updating or report the wrong derived value.

### Dynamic children: two structural patterns

[`KeyedList`](../../src/renderer/view/keyed-list.ts) and
[`SubtreeSwap`](../../src/renderer/view/subtree-swap.ts) are the only sanctioned answers
for dynamic children. Use `KeyedList` for a collection: it validates keys, removes and detaches
missing records, creates new records, preserves retained nodes while reconciling order, and then
updates each record. Use `SubtreeSwap` for one conditional branch: the same key is a no-op, and a
changed key is created detached, inserted before the old root, then the old branch is disposed and
detached. Both helpers own the structural operation and its lifetime.

Full-DOM clear-and-rebuild in an update path is an anti-pattern. `replaceChildren` remains appropriate for a region the view owns outright, but not
as a substitute for keyed collection reconciliation or conditional subtree swapping.

### The `update()` contract

`update(props)` carries configuration, not live data. `VanillaView.update()` stores the new props and
calls `onUpdate()` only after mount
([`vanilla-view.ts`](../../src/renderer/view/vanilla-view.ts)); inside `onUpdate()`,
`this.props` is therefore already the new value. It has no shallow-equality gate. A child that needs live data must bind to the relevant model state or expose a
targeted setter; a props update should be reserved for construction-style configuration. This is the house
convention, not an enforced type contract: many call sites still pass data through `update()`.

Do not add a shallow-equality gate inside `VanillaView.update()`: it would hide the call sites that
should use a subscription or setter and can make verification pass for the wrong reason.

## Virtualized DOM views

Take a list, a tree or a grid of the kit first: they draw only the rows in view by themselves
([lists and trees](../../src/renderer/controls/CLAUDE.md#lists-and-trees)). The engine below them, the package
`@persephone-ui/render-grid`, is for what they can't show:

| Rows | Take | Example |
|---|---|---|
| of one height, with views of your own, also in several columns | `PooledRowHost` (`view/pooled-row-host.ts`) | `editors/link-editor/LinksTilesView.ts`, `components/file-search/FileSearchView.ts` |
| whose height is known only after they are drawn | `MeasuredRowGrid` of the package | `editors/log-view/LogBodyView.ts` |

Its documentation is `ui-kit/packages/render-grid/docs/api.md`. `RenderGridModel` owns the window of rows, the geometry, scrolling and
what has to be painted; `RenderGrid` owns the elements and the pool. Don't keep a copy of that state, and pass
`GridModelCapability` to an owner that only scrolls or repaints.

- **A cell is an element with an owner.** `renderCell` returns an `HTMLElement` and puts it in its place with `applyCellStyle`
  ([`view/cell-style.ts`](../../src/renderer/view/cell-style.ts)). `PooledRowHost` does both for you.
- **Elements are used again**, with their contents, attributes, classes and listeners. Write everything at each update, also what
  is not there now. Different kinds of rows have different keys (`kindFor`, `setReuseKey`), so that one never gets the element of the other.
- **Leaving the window is not the end.** Row views are disposed with the grid view, with a change of the kind, or after an update that threw.
- **An icon or another single node** may be kept for an item, but before you skip a refill compare the host and not only the
  node: `node.parentNode === host`. Another cell may have taken it.
- **Nothing repaints by itself.** Report the smallest scope that has changed (`RerenderInfo`: `cells`, `rows`, `columns`, `all`, or from one row
  down). State that a row reads and that isn't in its item needs a repaint of its own. Without it the row is wrong until
  something else repaints it, which looks like a drawing error and not like the missing call that it is.
- **When a collection changes without new rows, publish what has changed with the version**, in the same state update: some rows, a
  range, or `"all"` (`renderChange` in `LogViewEditor`). Keep `"all"` for a change in every row. A change of the version with the
  same number of rows and an empty scope is a mistake: warn about it in development.
- **Rows and highlight change in one state update.** The height of the contents is applied with the next paint, so a scroll to a new
  row before that ends at a wrong place, without an error. The model has a method that scrolls after the paint.

A view that decides by several inputs whether to do something at an update has a `DepsGate`
([`view/deps-gate.ts`](../../src/renderer/view/deps-gate.ts)): an array of a fixed length, asked at most once in each update.

### Direct-DOM checklist

`VanillaView` supplies no behaviour implicitly. Exercise each interaction path against this list:

- **Own the scroller.** Pass or expose the actual scrolling element; never locate it through an
  implementation id or another component's markup.
- **Preserve bubbling focus semantics.** Use `focusin`/`focusout` where an ancestor must see focus
  changes, and handle platform focus transitions that emit no DOM focus event (for example,
  interaction with an embedded frame) through the existing interaction signal.
- **Preserve layout-only components.** A component that contributes no visible box still affects
  layout. Use root adoption or `display: contents` where a wrapper would break a flex chain, and set
  `min-height: 0` on nested flex panels that must shrink. A view that measures its own root must
  retain a real box instead; `display: contents` has no box for `ResizeObserver` or geometry reads.
- **Repeat fill layout on `display: contents` branches.** A `display: contents` wrapper cannot be
  a flex item, so every mutually exclusive child branch that must fill the host must carry its own
  `flex: 1` and `min-height: 0`. Do not put the declaration only on the wrapper or on one branch;
  the missing branch is the one that will collapse when it renders.
- **Make teardown order explicit.** Capture state from an owner while child views are still ready;
  do not reach through a child during `onDispose`. Clear ownership/bookkeeping before teardown that
  may throw, and contain or report child failures so one cell cannot abort the enclosing paint.
- **Test behaviour, not just structure.** Typechecking and geometry checks cannot prove focus,
  wheel routing, embedded-frame activation, editing round trips, drag/drop, dialog actions, or
  state restoration. Exercise the real path, including cold mount, recycling, and teardown.

## Hosting an imperative widget

An imperative third-party widget belongs in a `VanillaView`. The view owns widget creation,
subscriptions, model ownership, and disposal. It can expose the raw widget through a deliberately
named escape hatch such as `getEditor()` without making consumers depend on the widget for lifecycle
or synchronization policy.

For uncontrolled widgets, distinguish mount-only initial props from later commands. A prop named
`initialValue` is not a controlled value: subsequent external writes go through a view method, which
owns equality checks, callback suppression, and any undo-preserving write sequence. Ownership-aware
views must distinguish owned and borrowed models, release displaced owned models only after the
widget no longer references them, never dispose borrowed models, and defer disposal when the widget
releases references asynchronously. Widget geometry belongs to scoped static CSS on the view root,
not to a generic adapter prop.

For a native slot inside a vanilla view, use `fillSlot` from
[`view/fill-slot.ts`](../../src/renderer/view/fill-slot.ts). It owns the supplied
host and replaces text or DOM-node content with generation-safe cleanup. If the requested native
nodes already exactly match the host's direct children, it leaves them attached while still
advancing the generation; text content is deliberately not compared. Do not mutate a fill-slot
host directly; the host's direct-child shape is part of the component contract.

Do not reuse a `DocumentFragment` as a slot value: slot filling appends the supplied node, which
consumes a fragment on the first fill and leaves later refills empty. A one-shot fragment is valid
when it will not be handed to `fillSlot` again; use an array, persistent element, or mounted view
root for content that may be projected more than once.

When checking a panel, assert visibility separately from content: `textContent`
includes text in a `display: none` subtree. Use `offsetParent` for ordinary-flow elements. A menu, popover, dialog or tooltip of the
kit is in the document only while it is open.

## Deferred work and focus

A deferred callback must name the lifecycle, layout, or event boundary it waits for. If no such
dependency exists, make the call directly. For a callback that needs the next visible paint, use
`afterPaint()` or `focusAfterPaint()` from
[`core/utils/scheduling.ts`](../../src/renderer/core/utils/scheduling.ts), retain the returned
cancellation function, and release it from the owning view. A timer or animation frame that can
run after disposal should use the protected owner scheduler: `VanillaView` and `TModel` expose
`schedule.raf()`, `schedule.timeout()`, and `schedule.delayer()`, all owned by the instance's
disposable store. For layout-dependent work, use the explicitly named
`schedule.firstLayout(element, run)` or `schedule.settledLayout(element, run, quietMs = 200)`.
`firstLayout` fires at the first positive content rectangle and may complete synchronously for an
already-laid-out element; `settledLayout` waits for the initial observation and then a quiet period
after the last resize, even when the element is already laid out. Choose the boundary that the
measurement needs rather than adding a delay inside a callback. `schedule.raf()` has one coalescing
slot, so a second request replaces the first;
independent concurrent loops must keep separate raw handles. Work outside these helpers—such as
uncancellable promises, direct subscriptions, and unowned callbacks—must still be cancelled or
guarded by the owner's disposal/liveness state. Monotonic
version values that act as command tokens are consumed by a view; they are not substitutes for a
render signal and must not be removed merely because the command's argument repeats.
