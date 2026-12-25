# Vanilla views

How to write the DOM side of a `VanillaView`: update hazards, binding, the props pump, dynamic children, virtualized
views, imperative widgets and deferred work. The classes, the model split and the lifecycle are in the
[model-view pattern](model-view-pattern.md).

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

Never replace a UIKit primitive's generated `data-type` with an app-specific value. Primitive CSS
is keyed by that attribute, so overriding it detaches every attribute-keyed rule for the primitive,
including selection, drag, hover, and slot styling. Add a class or a separate data attribute for
application-specific state.

`VanillaView.listen()` returns an idempotent release function in addition to registering the normal
dispose cleanup. Keep that handle when the target can be removed or replaced while the view stays
alive, and call it before detaching the target. A stable root listener can be installed once and
delegated to current descendants instead. Virtualized cell wrappers are a deliberate third case:
`ListBoxView`, `TreeView`, `LinksListView`, and `LinksTilesView` install their base listeners once
per retained wrapper, not once per occupant; pooled wrappers keep those listeners while they are
recycled, and their owning view disposes them. Do not convert that bounded wrapper strategy into
per-render registration or dispose a row view merely because its wrapper left the visible window.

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
[`KeyedList`](../../src/renderer/uikit/shared/keyed-list.ts)-managed container. For conditional
owned roots, use [`SubtreeSwap`](../../src/renderer/uikit/shared/subtree-swap.ts); both helpers
are direct imports from `uikit/shared/`.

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

This convention does not eliminate channels for values that do not exist at construction time. A
DataGrid instance created during a mounted grid branch reaches its host through the deferred `onGrid` callback —
a lifecycle notification rather than an ordinary child prop. A secondary-view header is **not** such
a channel: `headerHost` is a plain `HTMLDivElement` the panel stack owns and hands to the panel view
as a normal prop.
Likewise, editor roots that capture a stable
model may reject an unexpected model-identity replacement at their boundary. These cases are
separate from the `VanillaView.update()` equality decision.

The native attribute contract remains intentionally broad. `NativeHTMLAttributes` and component
`Omit` surfaces are compatibility types; each view should define the props it owns separately and
exclude them from root forwarding with `splitProps`. A checked
`CompleteKeys<SectionItemOwnProps, typeof TREE_OWN_KEYS>` assignment (in `SectionItemView`) verifies that the owned-key tuple includes every
field of the own-props type; define the tuple with `as const satisfies readonly (keyof SectionItemOwnProps)[]`. This
replaces handwritten rest-prop blacklists. Residual attributes and listeners are applied during the
initial mount pass, with targeted setters for verified live fields. The shared `dom-props.ts` module
also owns `setOrRemoveAttr`, `toggleAttr`, and `cssLength`.

### Stable callbacks are fields

Every `onX` handler that crosses a props or update boundary is a bound method stored as a field and
created once. Do not allocate an arrow handler inside a props builder or an update path. A
documented example is [`DataGridView.ts`](../../src/renderer/uikit/DataGrid/DataGridView.ts),
which installs stable callback trampolines and updates their behavior through current props.
`TreeProviderView.treeProps()` passes stable callback fields. When a stable callback reads external
state that affects cell output, the owner supplies the changing value through `TreeProps.repaintSignal`,
which joins Tree's global repaint inputs. This keeps callback identity separate from rendered data;
callbacks whose output is fully determined by row items need no additional signal.

The reason is recorded in the header of
[`DataGridView.ts:10-32`](../../src/renderer/uikit/DataGrid/DataGridView.ts#L10-L32):
`VanillaView.update()` has no equality gate, so a parent can re-push fresh props on each update;
replacing a stable callback with a new function identity turns that pump into needless downstream
work even when handler behavior has not changed. A stable field can still read the view's current
props or model state when it is invoked, so identity and behavior are separate concerns.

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

[`KeyedList`](../../src/renderer/uikit/shared/keyed-list.ts) and
[`SubtreeSwap`](../../src/renderer/uikit/shared/subtree-swap.ts) are the only sanctioned answers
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
([`vanilla-view.ts`](../../src/renderer/uikit/shared/vanilla-view.ts)); inside `onUpdate()`,
`this.props` is therefore already the new value. It has no shallow-equality gate. A child that needs live data must bind to the relevant model state or expose a
targeted setter; a props update should be reserved for construction-style configuration. This is the house
convention, not an enforced type contract: many call sites still pass data through `update()`.

Do not add a shallow-equality gate inside `VanillaView.update()`: it would hide the call sites that
should use a subscription or setter and can make verification pass for the wrong reason.

## Virtualized DOM views

Large collection views use av-grid's `RenderGrid`, reached through
the [`uikit/DataGrid`](../../src/renderer/uikit/DataGrid/) boundary. Its `RenderGridModel` owns the
render window, sticky-region geometry, scroll/resize handling and dirty-cell information;
`RenderGrid` owns the DOM shell and the pooled elements, and schedules paints from the model's
repaint callback.
Fixed-height consumers use `RenderGrid` directly.

`MeasuredRowGrid` is av-grid's companion for rows whose heights are known only after rendering. A
cell renderer may nominate a content element through its `measure` callback; the companion's
`ResizeObserver` feeds committed heights back into the grid's row geometry. The companion owns
observation and measurement policy, while `RenderGridModel` remains the sole owner of render-window
and geometry calculation. Both forms expose the actual scroll element and consumers pass the
small `GridModelCapability` shape rather than leaking more engine details.

The cell contract is deliberately framework-free: `renderCell` returns an `HTMLElement` or
`undefined`, and the renderer applies the computed pixel geometry to that element with
`applyCellStyle` from [`uikit/shared/cell-style.ts`](../../src/renderer/uikit/shared/cell-style.ts).
This is required for both fixed-height and measured-row grids: `MeasuredRowGrid` owns observation
and row-height updates, but delegates cell positioning to each renderer. A cell renderer should
update an existing `previous` element when possible, use `recycle()` only for a detached pooled
element, and overwrite every property it owns because pooled elements retain their previous
contents, attributes, classes, and listeners. The engine's `RerenderInfo` is a dirty set: report the
smallest changed scope (`cells`, `rows`, `columns`, or `all`, or every row from one row down when rows
moved) so a state change does not repaint
unrelated visible cells.

Use a consumer-owned reuse key when different cell kinds own incompatible subtrees. Reuse is then
restricted to compatible pooled cells; a renderer still performs a total update for both
`previous` and `recycle()` paths. Virtualized cells must own their DOM subtrees directly: do not dispose a child view merely because its cell was
evicted. Dispose pooled child views with the owning grid view, or explicitly discard a poisoned
record when an update throws.

`ListBoxView` and `TreeView` compose this engine for virtualized rows. Their model state and view
props must expose every value that changes cell output through a stable repaint signature or an
explicit state-to-view callback. Do not rely on an incidental parent render to recreate a row
renderer: in a vanilla view there is no render pass to hide a missing dependency. Geometry that
depends on a scrollbar or a newly attached container is recomputed from the view's measured DOM,
and scroll-to-row requests that arrive before a usable paint remain pending until the paint path
can satisfy them.

`ListBoxModel` is a plain props model, not a `TComponentModel` and has no component driver. It owns
resolved items and selection projection, compares incoming props through
[`createRepaintTracker`](../../src/renderer/uikit/shared/repaint-tracker.ts), and returns the
corresponding dirty-row or full-grid repaint information to `ListBoxView`. The tracker keeps row,
global, and local inputs in separate identity groups; add a prop to the group matching the rows it
invalidates, and omit values already detected by `RenderGridModel.inputChanged()`.

For a caller-controlled selection predicate that reads mutable external state, either replace the
predicate identity when its answers change or pass a changing `ListBoxProps.selectionSignal`.
`MultiListBox` uses the latter to keep its membership predicate stable while repainting selection
changes. A signal is invalidation-only; it does not become the selection value.

`PooledRowHost` is the shared boundary for fixed-height row collections built on `RenderGrid`. It
owns the grid wrapper pool, retained row views, wrapper event routing, and teardown. A view adapter
supplies row count, kind, create/update, and event behavior. `ListShellArms` owns the stable-root
loading, empty, and real-list transitions and calls into the pooled host only while real rows are
shown. Tree and list consumers use these helpers so wrapper and grid lifetime rules stay consistent.

Repaint-signature callback entries are compared by identity. A predicate such as `isSelected` may
read a mutable set or other model field, but changing that field in place is not an invalidation
signal: replace the predicate with a new closure when its answers change. Compare the underlying
values first so unrelated state updates keep the same predicate and do not request a global repaint.
The same rule applies to list views such as `FileListView`; a stable predicate over mutable
selection state can otherwise leave row attributes stale. A callback whose identity is intentionally
stable may still read current state when invoked; identity is the repaint signal, not a snapshot
requirement.

When a plain collection changes without replacing every rendered row, publish the invalidation
scope beside the version signal in the same state notification. The scope may be a row index set,
a contiguous range, or an explicit `"all"` sentinel for a full replacement. The view maps it to
the grid's dirty-row update; it must not consume a side channel that assumes exactly one reader.
Keep a full invalidation for changes that alter every row's projection, such as a global display
option or a complete filtered projection. In development, an assertion or warning should catch a
version change with unchanged row count and an empty invalidation scope.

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
[`uikit/shared/fill-slot.ts`](../../src/renderer/uikit/shared/fill-slot.ts). It owns the supplied
host and replaces text or DOM-node content with generation-safe cleanup. If the requested native
nodes already exactly match the host's direct children, it leaves them attached while still
advancing the generation; text content is deliberately not compared. Do not mutate a fill-slot
host directly; the host's direct-child shape is part of the component contract.

Do not reuse a `DocumentFragment` as a slot value: slot filling appends the supplied node, which
consumes a fragment on the first fill and leaves later refills empty. A one-shot fragment is valid
when it will not be handed to `fillSlot` again; use an array, persistent element, or mounted view
root for content that may be projected more than once.

When checking a panel, assert visibility separately from content: `textContent`
includes text in a `display: none` subtree. Use `offsetParent` for ordinary-flow elements; for
fixed-position overlays such as popovers, dialogs, menus, and tooltips, use
`getBoundingClientRect()` together with computed visibility because `offsetParent` is `null` by
design.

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
