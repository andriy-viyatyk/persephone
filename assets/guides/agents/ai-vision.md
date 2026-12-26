---
title: "AI Vision — give a board or web app its own object model"
audience: agent
summary: "Authoring reference for publishing an object model from a board or a web page so it appears to an agent at pages[i].editor.app, with descriptors, elements, highlight, refresh, and notify."
---

# AI Vision — give a board or web app its own object model

For Persephone's own page tree, `page` and `pages.activePage` always identify the active work page.
A right-pinned page may display in a popover over it without becoming active; inspect
`pages.popoverPage` for that page. The `pages` node discovers `openPopover(id)`, `closePopover()`,
and `pinTab(id, side?)`; page and page-tab nodes expose `pinSide`, while `pinned` means left-pinned.

This page is for agents building a board or web app opened in Persephone. Learn to publish its
object model so another agent can drive it by path — reading properties, calling methods, and
pointing at controls — instead of guessing from a snapshot.

If instead you are **driving** a board or page that already publishes one, you want the `.app`
sections of [Boards](./boards/index.md) and [Browser automation](./browser.md). This page is the other
half: how to make `.app` exist.

`main.session.locked` reports session lock when the desktop session exposes it; lock event delivery
depends on that session. `windows[i].desktopVisible` requires a shown, unminimized window and unlocked
session. Windows can also detect other virtual desktops; Linux workspace visibility is not detected.
`main.unseenMode` controls throttling. See [Agent events](./events.md) for lock and unlock notifications.

## Inspecting a page's content pipe

The active page's primary content pipe is available to MCP agents at `pages[pageId].pipe` when the
page has one. Its read-only `stages` and `summary` properties expose the provider and transformer
status; stage details can include progress and transfer rate. This path is separate from the
page-authored `.app` model and does not require `aiVision.expose()`:

```text
call pages["<id>"].pipe
call pages["<id>"].pipe.stages
call pages["<id>"].pipe.summary
```

MCP can inspect those properties but cannot call pipe methods or subscribe with
`onStatusChange()`. Use a script when live callback notifications are needed. See the
[`io` API reference](../scripting/api/io.md#icontentpipe) for script subscriptions.

## What the other agent gets

A published model appears at **`pages[pageId].editor.app`** — a live subtree of Persephone's own
`call` tree, with the same behavior as a built-in node:

```text
call  pages["<id>"].editor.app                 -> your summarize() output + a hint listing members
call  pages["<id>"].editor.app.$help           -> your help text
call  pages["<id>"].editor.app.$describe       -> your descriptor as structured data
call  pages["<id>"].editor.app.items[2].title  -> a live value
call  pages["<id>"].editor.app.addItem  args ["Buy milk"]
call  pages["<id>"].editor.app.highlight  args ["save", "Press this to save"]
```

Without a model, the inside of your app is reachable only as `snapshot()` text, the opaque refs it
returns, and `evaluate()`. That is the right surface for an arbitrary web page and a poor one for
an app you wrote yourself: snapshot text has no types, no methods, no writable properties and no
stable names, and `evaluate()` asks the agent to guess at your internals.

**The engine stays on the host.** You publish a *data contract* — a description of your object's
shape plus the functions behind it — and Persephone runs the resolver, the hints and `helpSearch`
over it. Hint paths are built from the shape you published, so they are correct by construction and
there is nothing to keep in sync on your side. What the host does *not* do is validate your
arguments: `args` are passed to your function as given, so check them yourself and throw a readable
error.

`$describe` is the programmatic counterpart to `$help`: `members` and `children` as data. It
invokes nothing. Boards do not install `ai-vision` — Persephone supplies the matching shim — but a
web app that publishes its own model should use `ai-vision` 2.0 or later (1.x pages still work).

**A path reaches only what you declared.** Below a value without a descriptor it reads plain data:
object entries, array items, `length`. Methods (`items.slice(0, 5)`), assignments and class
instances are refused with an error, so declare a method or a `writable` member for them.

## Boards

### You do not install anything

Persephone inlines its shim into every board frame, so `window.persephone.aiVision` is already
there and always matches the host. **Never add `ai-vision` to a board's dependencies** — a
vendored copy would drift from the host's. Two entry points:

| Call | Purpose |
|---|---|
| `persephone.aiVision.expose(root)` | Publish `root` as the board's model; returns the remote handle. |
| `persephone.aiVision.createElements(declarations)` | Wire curated on-screen controls; returns `{ members, provide }`. |

Guard both so the board still runs when opened outside Persephone, and so it survives an older
app build:

```js
const P = window.persephone;
const aiVision = P && P.aiVision;
if (aiVision) { /* everything below */ }
```

### 1. Describe an ordinary object

There is no class to extend and no registration call: take the object your UI already drives and
add an `aiVision` descriptor to it. The `members` list is an allow-list — anything you do not
declare is invisible, and nothing is discovered by reflection.

```js
const app = {
    aiVision: {
        kind: "TodoApp",
        summary: "The Todo board's live object model for the open .todo.json file.",
        overview: "Read items for the filtered view.\nSet selectedList or searchText to change it.",
        help: "Longer prose: what this app is, what the ids mean, what is immediate and unconfirmed.",
        members: [
            { name: "fileName", kind: "property", summary: "Name of the open file, or an empty string." },
            { name: "items", kind: "property", node: true, indexable: true, summary: "The filtered, ordered items." },
            { name: "searchText", kind: "property", writable: true, summary: "Free-text filter over titles and comments." },
            { name: "addItem", kind: "method", signature: "addItem(title: string, list?: string)",
              summary: "Add an item and return its id. The optional list must already exist." },
            { name: "deleteItem", kind: "method", signature: "deleteItem(id: string)",
              summary: "Remove an item by id.",
              caution: "Deletes immediately — no confirmation and no undo." },
        ],
        summarize: () => ({ kind: "TodoApp", fileName, items: data.items.length }),
    },
    get fileName() { return fileName; },
    get items() { return itemsNode; },
    get searchText() { return sel.searchText; },
    set searchText(value) { setSearchText(value == null ? "" : String(value)); },
    addItem, deleteItem,
};
```

Descriptor fields worth knowing (the full contract is in the `ai-vision` package README):

| Field | Meaning |
|---|---|
| `kind` | Stable type name; the host deduplicates repeated member hints by it. |
| `summary` | One sentence, shown wherever the node is listed. |
| `members` | The allow-list. Nothing outside it resolves. |
| `overview` | Compact first-step map shown on the node's hint and `$help`. |
| `help` | Long-form text (or a sync function returning it) for `<path>.$help`. |
| `summarize` | Sync or async JSON-able instance summary — what a bare read of the node returns. |
| `index` | Sync lookup behind `items[3]` / `items["id"]`; `undefined` means no such item. |
| `children` | Optional live child listing; cheap, side-effect free; hints show 20 (`childrenLimit`). |
| `elements` | Declarations for curated on-screen controls (below). |
| `restricted` | Sync gate returning text; the whole subtree then stops resolving. |

Member fields: `name`, `kind` (`property` | `method`), `summary`, and optionally `signature`,
`help` (detail shown only by `<path>.<member>.$help`), `caution`, `writable` (allows assignment),
`node: true` (the value is another described node, so search may follow it), `indexable`.

Four rules pay off later:

- **Write for someone who cannot see your UI, in one sentence per member.** Say what an id is,
  what must already exist, what is a filter and what is a write. Option details, limits and
  examples go in the member's `help`; every agent pays for each member line, few read `help`.
- **`help` holds workflows and gotchas, not a second member list.** No source paths or history.
- **Put `caution` only on what an agent would not guess:** deletes or overwrites, runs code, waits
  for the user. A visible UI change is not a caution.
- **Nest with `node: true`.** A collection node with its own `index` and item descriptor is what
  makes `items[0].title` resolve and `helpSearch` reach inside.

### 2. Expose it — from the main view only

```js
const remote = aiVision.expose(app);
```

Registration is posted to the host **only from the board's main view** (`persephone.view === "main"`).
Calling `expose()` in a secondary-view frame is harmless and is in fact what you want when that
frame declares elements (below), but it does not publish a second model — a board has exactly one.

Exposing replaces any previous registration: call it once, after your DOM is wired.

### 3. `refresh()` — when a list gets its first items

`expose()` derives the shape of an indexed item by probing `index(0)` **once**. Items of a list that
was empty then still work, but each path through one takes two requests, and a page on `ai-vision` 1.x
shows them without members. Call `remote.refresh()` when a collection first becomes non-empty (or empty again):

```js
const collectionShape = () => [data.lists.length > 0, data.items.length > 0].join();
let lastShape = null;

function refreshAiVision() {
    if (persephone.view !== "main" || !remote) return;
    const next = collectionShape();
    if (next === lastShape) return;
    lastShape = next;
    remote.refresh();          // republishes the shape and tells the host to re-read
}
```

Call it from wherever you re-render. Comparing an empty/non-empty signature keeps it cheap: a
`refresh()` on every keystroke is wasted work, and each time the shape actually changes the host logs
a `shape-changed` event telling the agent to re-read `pages[id].editor.app` (a refresh that
republishes an identical shape logs nothing).

### 4. Point at controls: `createElements`

`elements` and `highlight` give the agent a curated, named inventory of your UI — the controls a
user would be told to click. Declare them once and concatenate the generated members:

```js
const declarations = [
    { name: "quick-add-input", view: "main",
      purpose: "The box that adds an item: type a title and press Enter.",
      where: "Under the header in the main list." },
    { name: "add-list", view: "lists",
      purpose: "The \"New list…\" box and its + button.",
      where: "Top of the \"Lists & Tags\" sidebar panel." },
];
const elementParts = aiVision.createElements(declarations);

// in the descriptor:
members: [ ...yourMembers, ...elementParts.members ],
elements: declarations,
provide: elementParts.provide,
```

- A declaration resolves to `[data-name="<name>"]` in the DOM by default; pass `selector` to
  override, and `where` to tell the agent where to look on screen.
- **`view` names the frame that owns the control** — `"main"` or a declared secondary view id.
  Highlighting an element in a secondary view opens that board panel and draws the callout there.
- **Every frame calls `createElements` with the same full declaration list.** Each frame registers
  its own provider and serves element and highlight requests for the controls it actually renders.
  One complete set per frame; duplicate names throw.
- `highlight(name, message)` draws a fixed accent ring and message. The palette is deliberately
  recognisable so the user can always tell an agent placed the callout.

### 5. `notify(text)` — one line to the agent

```js
remote.notify("The import finished.");
```

A short board-authored message that reaches the agent through the event log, labelled as written
by the board. Trusted boards only, at most 512 characters, five per rolling minute. This is not
`persephone.notify(text, type)`, which shows a toast to the user.

### Board permission for `persephone.call()`

A board frame needs `appScripting: true` to call `persephone.call()` into its hosting Persephone
page. If it rejects with exactly `permission-denied: "appScripting" is not enabled in
board-manifest.json`, inspect the call path, add only `appScripting: true` if the board uses it, and
note that the next open or reload shows the **Board permissions changed** dialog (**Accept** or
**Unregister board**). If you are building the board at the user's request, click **Accept**
yourself; for any other board, **Trust Board** and **Accept** are the user's decision. Never click
**Unregister board** unless the user asked for it.

### Rules that will bite you

- **Never let an agent-facing method wait on an in-board dialog.** A `confirm()` or a custom
  modal blocks until a human clicks, and there is no human on that call path. Split every
  confirmed action into an interactive half and an immediate `…Core` half, and let the model call
  only the `…Core` one. Say so in the member's `caution`. (The Force Graph board in the catalog is
  the worked example of this convention.)
- **Trust is the user's.** An untrusted board's whole subtree is restricted until the user answers
  the Trust-this-Board dialog; `.app` is absent until then. Nothing your board does grants trust.
- **Validate in the setter and throw a readable error.** A rejected assignment should say what
  the legal values are — "Unknown list 'Groceries'; lists are …" — because that message is the
  agent's only feedback.
- **Keep discovery synchronous.** `members`, `index`, `provide` and `restricted` are called
  synchronously; `children` and `summarize` may be async. Property reads and method calls are
  awaited, so they can return promises.
- **Mind the timeout.** A remote call is bounded by, in order: the caller's `timeoutMs`, the
  member's declared `timeoutMs`, the session knob `boards.callTimeoutMs`, then a 30-second
  fallback. A long-running action should start work and return, not block. For MCP callers, the
  server waits up to 125 seconds when no per-call `timeoutMs` is supplied; callers can pass a longer
  per-call value when needed.
- **Results are shaped and bounded.** A leaf result is shaped inside your own frame before it
  crosses to the host (20,000 characters by default), carrying `truncated`/`shown`/`total`
  metadata. Return summaries, not dumps.

## Web pages in the browser editor

If you can change the site's own code, publish its model as described here. If you cannot change
the site and want a reusable model for its page, read [Site extensions](./site-extensions.md) for
the agent-authored extension workflow.

A page the user opens in Persephone's browser can publish the same way. Here the page **does**
depend on the package:

```js
import { expose } from "ai-vision/remote";

const remote = expose(root);   // publishes window.__aiVision
```

Everything about the descriptor is identical. Because you import the package here, you also get
`registerAiVision(ctor, describe)` and `registerAiVisionFor(instance, describe)` — the way to
describe a class- or prototype-based model without putting an `aiVision` property on it. A board
cannot use these: the shim publishes only `expose` and `createElements`, so a board's descriptor
goes on the object.

The rest of the differences are on the host side:

- **Late model discovery.** If a model is published after page load, call `remote.refresh()` once
  after `expose()`. Persephone handles the signal and probes again, including a trailing probe if
  the late-probe rate limit would otherwise defer it.
- **The model may change without navigation.** `remote.version` starts at 1 and increments on
  every `refresh()`, which also emits a signal to the host; the host re-probes and, when the shape
  actually changed (or the model is gone), logs a `shape-changed` event naming
  `pages[id].editor.app`. A same-document navigation under a live model logs no `navigated` event. There is a second path for when that signal never
  arrives: the host revalidates the version before every request, and a mismatch refuses the stale
  proxy and re-probes in the background without logging an event. Either way the agent's move is
  the same — read `pages[id].editor.app` again.
- **Page-authored content is untrusted.** Node kinds are prefixed `page:` so a hint shows whose
  content it is, everything is confined to `.app`, and it cannot shadow the browser facade, the
  page, or the root. A private (Incognito/Tor) browser page is refused before Persephone probes it.
- Element highlighting runs in the owning page frame.

### WebMCP tools on browser pages

For tools registered through `document.modelContext`, see [WebMCP tools on browser pages](./ai-vision-webmcp.md).

## Event kinds

The event feed reports these event kinds:

| Kind | Meaning |
|---|---|
| `shape-changed` | A board or browser page published a changed object-model shape. |
| `board-reloaded` | A board frame registered again after a host-triggered reload. |
| `navigated` | A browser page navigated after its tab had been used by an agent. |
| `popup-opened` | A real browser pop-up opened from a browser page. |
| `popup-closed` | A real browser pop-up closed, whether by the page, user, or agent. |
| `page-activated` | A previously relevant page became hidden after another page became active. |
| `dialog-answered` | A native renderer dialog reached its resolution callback. |
| `remote-notify` | A board or page published a notification. |
| `alert-raised` | An error or warning toast appeared. |
| `guide-button` | The user pressed a button in a guided overlay. |

Replies and `events.wait()` give `shape-changed` and `board-reloaded` only to a session that has read that page's
`editor.app`; `events.recent()` lists all.

## Checklist

1. The object has an `aiVision` descriptor with `kind`, `summary`, `members`, and `summarize`.
2. Summaries explain ids, preconditions, and what writes vs. filters. Destructive members carry
   `caution`.
3. Collections are `node: true` + `indexable`, with an item descriptor of their own.
4. `expose()` runs once after the DOM is wired; `refresh()` fires when a collection changes
   empty/non-empty state.
5. Element declarations carry `purpose` and `where`; every frame calls `createElements` with the
   full list; `view` names the owning frame.
6. No agent-facing method blocks on a dialog.
7. Verified from the other side: `call pages["<id>"].editor.app.$help`, read a value, index into a
   collection (`items[0]`), call one method, and run `highlight` on one element.

Step 7 is the real test. A model that describes itself perfectly and cannot be indexed is the
common failure, and it shows up immediately.

## Worked examples

Persephone's board catalog is a public repository —
**<https://github.com/andriy-viyatyk/persephone-boards>** — so you can read working models without
installing anything, wherever you are running:

| Board | Source file | What it shows |
|---|---|---|
| Todo | `boards/todo/app.js` | Lists, tags, indexed items, a secondary view, and the `refresh()` pattern. |
| Force Graph | `boards/force-graph/graph-aivision.js` | A large surface, and the `…Core` no-blocking-dialog convention. |

Fetch one raw:

```text
https://raw.githubusercontent.com/andriy-viyatyk/persephone-boards/main/boards/todo/app.js
```

More catalog boards are gaining models over time; to find them, look for
`aiVision.expose` under `boards/` in that repository. A board installed from the catalog is also a
folder of plain files on disk, so you can read an installed one locally.

The `ai-vision` package README is the contract reference: the full descriptor and member tables,
`helpSearch`, the remote wire protocol, result shaping, and versioning.
