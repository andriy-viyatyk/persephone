---
title: "Browser actions, selectors, and locator reads"
audience: both
summary: "Click, type, drag and press keys, choose selector engines and chains, and read element state and text."
---

# Actions, selectors, and locator reads

Return to [Browser automation](./browser.md) for host members, snapshots, page models, profiles, and browser-specific limits.
Waits, navigation, network responses, dialogs, and page predicates are in [Browser waits](./browser-waits.md)
(`guides.agents["browser-waits"]`).

## Locators and actions

Trusted CDP input is the default. Use `{ synthetic: true }` only when legacy DOM events or value
assignment are specifically needed. The synthetic path can choose the first matching element and
sets the value of an element it does not know. It is not strict or trusted, and it ignores disabled
and read-only. A synthetic key with `target` goes to that element.
Input and reads also work on a page or tab that is not visible, and the user's active page stays; a board
screenshot is the exception ([Testing boards](./boards/testing.md)). A `wheel`, `screenshot` or `role=` lookup
that gets no drawn page (a minimized or covered window, or a busy page) fails with `page-not-rendered` instead
of staying pending: restore the window, call `pages.showPage(pageId)`, then retry. In a minimized window, input and
locator reads make the page `visible` while they run; `evaluate` and `waitForFunction` read it as it is.

Selector actions resolve visible matches strictly: multiple visible matches fail immediately.
Narrow the selector, use a snapshot ref, or choose a zero-based `{ nth }` index among visible
matches. Actions retry until the default 5-second timeout (or `timeout`) while checking that the
element is attached, visible, stable (same box for two animation frames), enabled, and receives
pointer events; a replaced element or a navigating page keeps it (and `waitFor`) waiting. `{ force: true }`
skips all those checks and clicks whatever is on top at that point. `position` is relative to the
element border-box. `type()` and `clear()` also wait while the field is read-only. They wait after the
focus click, which can unlock the field; the timeout error says `Element is read-only`.

Trusted `hover()` sends native CDP mouse movement and applies CSS `:hover` in browser and board guests.
`click()` checks visibility before moving the pointer, so call `hover(container)` first for a
hover-revealed target or rely on its default `hoverFirst` retry after a not-visible result. That retry forces `:hover` on the target and its composed ancestors. Pass `{ hoverFirst: false }`
to disable that reveal. `hover(sel, { nth })` keeps `:hover`; a click reveal makes `nth` index all
matches. `releaseFromTestRun()` leaves no `:hover`. `window.screen` does not force CSS pseudo state.

Before a trusted click presses, automation moves to the target, waits one animation frame (up to
50 ms), and checks what is under the pointer. If hover handling replaces the target, it resolves
and checks again, up to three rounds. For browser and board left clicks, `checkClick` defaults to
true: after release, automation checks that the page dispatched a `click`. If press and release
landed on different elements, or both arrived but no click followed, the error code is
`click-not-dispatched`; the error names the two elements when they changed. The same code is given when
the page certainly received no pointer event at all; where that cannot be told (for example a disabled
control, a frame under the pointer, or a page with its own capture listeners on `window`) there is no error.
Pass `{ checkClick: false }` for pages that intentionally act on press without dispatching a click. The
check does not apply to `window.screen` or coordinate `clickAt()`.

A click that closes its own popup while releasing counts as delivered.

Actions scroll targets within their containers before hit testing; a still-clipped target reports its
clipping container. `focus(locator)` focuses without clicking. Targeted keyboard calls click by
default; pass `{ target: locator, focus: "focus" }` to `pressKey`, `keyDown`, or `keyUp` to avoid it.
A key for a `target` goes to the frame of that element. A key without `target` goes where the focus
is, also into a cross-site iframe.

`drag` accepts a destination locator or `drag(source, { by: { x, y } }, { steps, holdMs })`;
`by` starts at the resolved source point. A locator drag can use an outside-box `targetPosition` once
its destination anchor is actionable. `steps` sets movement count; `holdMs` delays after press.
`clickAt({ x, y })` and `dragTo({ from, to })` use viewport CSS pixels in the selected browser tab or
board frame. A locator drag that cannot show both ends at once presses on the source, then scrolls.

Use `mouseDown`, `mouseMove`, and `mouseUp` when the page updates while a button is held. Locator targets are resolved with hover's actionability checks;
coordinate targets use the host viewport CSS pixels. The default button is left. `mouseMove` sends
one event by default; `{ steps }` interpolates up to 1000 events from the tracked point. Moves retain
the full held-button state, and `mouseUp()` releases at the last point when no target is supplied.
`mouseUp` without a matching held button fails. For browser right-clicks, the existing context-menu
policy stays active until release; `{ nativeMenu: true }` opts into Persephone's menu.

`wheel({ deltaX, deltaY }, target?)` sends trusted wheel deltas unchanged in CSS pixels. It uses the
last tracked point when target is omitted and fails until a pointer point has been established.
Adopted `ctx.usePage` pages release held keys and buttons during test cleanup. Browser tab and popup
teardown release their state; retiring board frames and lost app contexts discard stale state.

```js
await editor.mouseDown("#start");
await editor.mouseMove("#end", { steps: 12 });
const liveCount = await editor.count(".selected-day"); // inspected while left is held
await editor.mouseUp();
const committedCount = await editor.count(".selected-day");
```

Browser pages accept hidden aliases such as `dblclick`, `fill`, `press`, `textContent`, and
`inputValue`; these stay out of `$help`. `fill` replaces the value; `press` takes the key first.
Unknown names such as `getByRole` get a one-line suggestion for a supported equivalent.

Automation right-click runs the page handler and suppresses Persephone's menu by default; pass
`{ button: "right", nativeMenu: true }` to opt in. A physical right-click on the same tab within
about 500 ms after a page-prevented automation menu can lose the app menu once.

| Input | Behavior |
|---|---|
| Text, search, email, URL, tel, password, number; textarea | Trusted focus, select existing content, then `Input.insertText`. |
| `contenteditable` | Trusted focus and validated trusted selection, then insertion. |
| `slowly: true` | Mapped characters use real key events; unmapped Unicode is inserted one character at a time. |
| `submit: true` | Presses trusted Enter after typing. |
| date, time, datetime-local, month, week, color, range | Validated native value assignment and untrusted `input`/`change`. |
| file input | Use `setInputFiles`; no native chooser opens. |
| Other non-editable elements | `type()` fails with a clear error. |

`type()` replaces content and `clear()` removes it, also for `window.screen` board-frame refs.

`select()` picks options of a native `<select>` programmatically (arrays work for `multiple`) and dispatches
untrusted `input`/`change`. Each string is an option's value, else its label (exact, white space
normalized); a miss lists the first options, except for a field that looks like it holds a secret.
It checks visible, enabled and stable, but not the pointer hit-test.
Use trusted click plus keys for custom dropdowns.
`check()`/`uncheck()` wait for the control and click its visible label when it is hidden or covered.

For keys, `pressKey("Control+C")` targets the focused element; `target` focuses a locator first. A key is one character or a name (`Enter`, `ArrowLeft`; any
case) after optional `Control`, `Alt`, `Shift`, `Meta` joined by `+`; unknown names fail. `keyDown()`
holds one key until `keyUp()`; held modifiers also apply to mouse actions, not to the focus click of
`pressKey`/`type`. Trusted Ctrl+C writes the OS clipboard until the
[page test clipboard](./browser-test-tools.md#page-scoped-test-clipboard) is armed.
On a browser page, `pressKey` also reaches browser shortcuts (zoom, reload, DevTools, `Alt+Left/Right`),
also from an iframe. `Ctrl+L` works only from Persephone chrome; `Ctrl+F` also from the page.

### Autocomplete fields and chips (mail recipients, tags, search suggestions)

```js
await editor.type({ ref: "e13554" }, "name@example.com");   // the combobox, e.g. "To recipients"
await editor.pressKey("Enter", { target: { ref: "e13554" } }); // commit the highlighted suggestion
await editor.snapshot({ root: { ref: "e13552" }, interactive: true }); // the field's container
```

- A committed value usually shows up as an `option "<value>"` (or a `button`) inside the field's
  `listbox`/`group`, and the combobox flips back to `[collapsed]`. That line is the chip; do not
  click it (clicking a chip opens or removes it).
- The suggestion popup is often attached outside the dialog, so a `root`-scoped snapshot may not
  show it. Pressing Enter is enough; you do not need to find the suggestion.
- Commit (Enter) or close (Escape) the suggestions before moving on. An open popup covers the next
  fields, and `click`/`fillForm` then fail as "covered".
- Refs die when an app re-renders a container. On a "take a new snapshot" error, snapshot again and
  use the fresh ref instead of retrying the old one.

## Other operations

For document-start scripts, fake page time, and browser storage state, see [Browser test tools](./browser-test-tools.md)
and the [web-app regression test guide](./web-app-tests/index.md). Storage-state files contain
authentication secrets and belong only in an existing git-ignored local folder.

```js
const editor = pages[id].editor;
await editor.drag(source, { by: { x: 40, y: 0 } }, { steps: 12, holdMs: 100 });
await editor.clickAt({ x: 120, y: 80 }); // dragTo({ from, to }) uses the same viewport coordinates
await editor.fillForm([
  { name: "Email", locator: "input[name=email]", action: "type", value: "person@example.test" },
  { name: "Updates", locator: "input[name=updates]", action: "check" },
]);
await editor.setInputFiles("input[type=file]", ["C:/data/report.csv"]);
await editor.screenshot({ target: { ref: "e12" }, format: "jpeg", quality: 70 });
const answer = await editor.evaluate("(a, b) => a + b", { args: [2, 3] });
await editor.setViewport({ width: 900, height: 700 }); // browser pages only
```

`fillForm()` applies fields sequentially and names the first failing field; earlier changes remain.
`setInputFiles()` accepts existing local files on hidden or visible file inputs. `evaluate()` accepts
JSON-safe function args; string arrow functions are invoked. A code string may use `await` at top level:
it then runs as in the DevTools console and its last value is awaited. End it with the value (no `return`),
and write an object literal in parentheses: `({ a: await load() })`. `await(x)` or `await [x]` as the first
`await` is read as a name; wrap such code in `async () => { … }`. Screenshots support PNG/JPEG and
quality for JPEG. Browser pages support `fullPage`; `target` and `fullPage` cannot be combined.
An element screenshot waits for its `target` (`timeout`) and scrolls to it; a miss is an error.
A `target` selector with several visible matches needs `{ nth }`. An element in a frame can be a
screenshot or drag target.

MCP may suggest a site extension after several pages of one site. Finish the current task first, then offer one if the work recurs; read `guides.agents["site-extensions"]` before building it. Turn these tips off in Settings → MCP Server / Mneme.

After restore, tab metadata is available without loading background tabs. Guest operations targeting a background tab can start it without switching the active tab.

## Real browser pop-ups

`editor.popups` lists live real windows opened by this page, including nested windows. Each entry
has a runtime-only `id`, immediate `openerId`, `url`, `title`, and `loading`; tab dispositions still
appear as ordinary tabs. A pop-up request handled by this browser page opens as a new active inner
tab in that page. Use popup IDs with content methods' `{ tabId }` option, including
`evaluate()`, input, screenshots, and navigation waits. An OAuth page can return its result through
`window.opener.postMessage`; wait on the popup with `waitForURL()` or `waitForNavigation()` while
the opener receives the message. `closePopup(id)` runs the popup's `beforeunload` handler and
rejects if the page refuses to close. Close pop-ups when finished. `closeTab()`, `switchTab()`,
`fullscreen()`, `back()`, `forward()`, and `navigateAndWait()` accept tabs only; back/forward and
`navigateAndWait()` operate on the active tab. Pop-ups close with their opener tab or page and are
never restored. Browser privacy rules still apply.

`popup-opened` announces the ID; `popup-closed` follows on close. `events.wait()` avoids polling.

## Selector engines and locator forms

String locators use one shared grammar. CSS remains available (`css=` names it), alongside these engines.
All of them search open shadow roots too; for that and for iframes see
[Frames and shadow DOM](./browser-frames.md).

| Engine | Example | Match |
|---|---|---|
| `role=` | `role=button[name="Save"]` | Chromium accessibility role and name. |
| `label=` | `label=Email` | Associated label (minus nested controls), `aria-labelledby`, or `aria-label`. |
| `placeholder=` | `placeholder=Search` | The placeholder attribute. |
| `testid=` | `testid=save` | Exact, case-sensitive `data-testid`. |
| `title=` / `alt=` | `title=Refresh` / `alt=Logo` | The corresponding attribute. |
| `text=` | `text="Saved"` | Existing visible-text matching. Quoted text is exact after whitespace normalization. |
| `ref=` | `ref=e12 >> text=Save` | A snapshot ref as the first step, in any frame. |
| `frame=` | `frame=#pay >> role=button` | Enters the `<iframe>` that the step finds; the steps after it run inside. |

Names and attribute values generally match a case-insensitive substring; quoted values with `s`
(for example, `role=button[name="Save"s]`) match case-sensitive exact text, and `/pattern/flags`
in a role name or `label=` is a regular expression (the other prefixes read it as plain text). Role names and states come from Chromium's accessibility tree, the same
source used for ordinary snapshot role/name lines. Names are whitespace-normalized. `text=` keeps
its existing quoted-exact behavior; add `i` for substring matching or `s` for exact case-sensitive
matching. Role state filters include `checked`, `disabled`, `expanded`,
`level`, `pressed`, and `selected`; supported values are described by the state itself (for example
`[checked=false]` or `[pressed=mixed]`).

`[include-hidden]` asks the role engine to include ignored accessibility matches when Chromium
returns them. It cannot reveal every visually or semantically hidden node: Chromium's AX query does
not return `display:none` or `aria-hidden` nodes. Pointer-generic snapshot lines can display
substitute descendant text; use `role=` for the Chromium role/name fact.

Use `>>` to chain steps; each next step searches inside the preceding matches. `nth=N` is a step
that selects from the raw ordered candidate list, with negative values counting from the end:
`li >> nth=-1`. CSS steps also accept `:has-text("Save")` and `:visible` suffix filters. The object
form is convenient for composed locators, for example
`{ role: "button", name: "Save", exact: true, within: { ref: "e12" }, visible: true, nth: 0 }`;
locator kinds include `role`, `label`, `placeholder`, `testId`, `title`, `alt`, `text`, and `selector`,
with `name`, `exact`, `within`, `hasText`, `visible`, and `nth` modifiers. A role name may also be
`{ regex, flags? }`; `within` accepts any locator form. A direct `{ ref }` keeps its frame scope;
a `ref=` string step must be first and can name an element in any frame.
`snapshot({ root })` takes every locator form and `{ ref }`, also a ref inside a frame.

For actions, `{ nth }` counts visible matches after final action visibility filtering. This differs
from selector `nth=N`, which chooses from the raw ordered list before that filtering. Actions require
one visible match by default and retry transient attachment/visibility/actionability issues. Read
methods are immediate: `count` and `allInnerTexts` allow multiple matches; `isVisible` returns false
for zero but is strict for multiple; `isEnabled`, `isChecked`, and `innerText` require exactly one.
`boundingBox` is strict for multiple, returns null when the match is not visible, and reports
viewport CSS pixels, also for an element in a frame. Reads count all matches
(hidden too) and `{ nth }` picks from all, unlike actions; `getText`, `getValue`,
`getAttribute`, `getHtml` and `waitFor` use the first match. `innerText(locator, { nth: 0 })` reads the
rendered text of the first match; `getText` (browser pages) reads its raw `textContent`, hidden parts included, and gives
`null` for no match.
`innerText` is untrimmed; `query`'s `text` is trimmed and bounded. `isChecked` supports native and
ARIA checkable controls (mixed or unsupported state throws); `isEnabled` follows native `disabled`
and inherited `aria-disabled`.

A name in both an open dialog and the page fails strict mode; scope it:
`dialog[open] >> role=button[name="Discard"s]`.

`query(locator, { fields })` returns `{ matches, truncated }`, capped at 200 elements. Defaults are
`role`, `name`, `text`, `visible`, `enabled`, `checked`, `tag`, and `ref`; request `value` or
`attributes` explicitly. Only requested fields are returned. Page values can contain sensitive data;
text and attribute strings are bounded. `role` and `name` are Chromium accessibility facts, or null
when no usable AX node exists. Raise the outer call's `maxLength` if the serialized response is cut;
it does not raise the 200-row cap.
