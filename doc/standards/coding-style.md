# Coding Style Guide

## TypeScript

For translated UI strings, catalog keys, and language-pack conventions, see the
[localization standard](localization.md).

### Platform-specific behavior

Use `isWindows`, `isLinux`, or `isMac` from `src/shared/platform.ts` for OS-specific
branches. Use `getPlatformFeature(id)` from `src/shared/platform-features.ts` when deciding
whether a feature is offered; do not duplicate availability rules at call sites. Read an
unavailable reason with `featureUnavailableReason(id)` (English, for MCP, logs and thrown errors)
or `translatedFeatureUnavailableReason(id)` (UI language); never read `"reason" in feature`. A
settings section, quick-settings entry or creatable item that needs a feature declares it with
`requiresFeature` instead of being matched by string id.

An OS-facing concern gets one backend interface in its owner file and a `*-windows.ts` and a
`*-linux.ts` implementation beside it. The owner selects with
`selectPlatformBackend(featureId, { win32, linux })` from `src/shared/platform-backend.ts`; the
platform branch lives in the backend, not in the owner or its callers. An unsupported platform
gets a backend whose methods throw `codedError("unsupported-platform", reason)`; a caller that
needs a softer answer asks the feature table first. The second backend is extracted from the
first, so the interface is not invented ahead of need.

Refactoring guardrail 12 in [agents-common](../agents-common.md#refactoring-guardrails) points here. The
`platform-check/no-scattered-platform-checks` ESLint rule counts `process.platform`,
`os.platform()` and every `isLinux` / `isWindows` / `isMac` use outside the platform modules
(`src/shared/platform*.ts`) and backends (`*-linux.ts`, `*-windows.ts`, `linux-*.ts`,
`windows-*.ts`). A remaining use needs a `platformChecks` entry in `eslint.config.mjs` with
`{ max, reason }`: `max` is the number of uses and must be lowered as they go away (a budget
larger than the real count fails lint), and `reason` says why the file branches. The allowlist is
for path semantics, Windows-only native APIs and process/IPC mechanisms, not for new feature
branches. To convert a native path to the stored forward-slash form use `toForwardSlashPath` from
`src/shared/platform.ts` rather than a local `isWindows` replace. The platform modules stay pure
and do not import Electron or probe runtime helper binaries.

For centrally owned application shortcuts, define the shared descriptor in
`src/shared/keymap.ts`. Match events and render shortcut labels from that descriptor so the key,
required modifiers, and displayed primary modifier stay aligned across platforms.

A letter shortcut is a descriptor in `letterShortcuts` (`src/shared/shortcut-keys.ts`), matched with
`isShortcutKey`, `isCtrlShortcut` / `isPlainCtrlShortcut` or `matchesShortcut`, never by comparing `event.key`:
a non-Latin layout types another letter. In the helpers the typed Latin letter decides, and the physical key counts only when the layout types no Latin letter. Refuse Alt
(AltGr types letters and can arrive as Ctrl+Alt); `isShortcutKey` checks no modifiers, so the call site does.

### Use TypeScript for All New Code

```typescript
// GOOD
function greet(name: string): string {
  return `Hello, ${name}`;
}

// BAD - no types
function greet(name) {
  return `Hello, ${name}`;
}
```

### Prefer Interfaces Over Types for Objects

```typescript
// GOOD
interface UserProps {
  name: string;
  age: number;
}

// Use type for unions, intersections, primitives
type Status = 'active' | 'inactive';
type Handler = () => void;
```

### Avoid `any`

```typescript
// GOOD
function process(data: unknown): void {
  if (typeof data === 'string') {
    // data is string here
  }
}

// BAD
function process(data: any): void {
  // No type safety
}
```

### Clipboard writes

Renderer-owned clipboard writes go through typed IPC to Electron's main-process `clipboard` API:
use `toClipboard()` in `src/renderer/api/clipboard.ts` for text or the shared image-export helper
for PNG data. The text helper is fire-and-forget and logs failures; the PNG helper awaits the write.
Do not use `navigator.clipboard.writeText()` or `navigator.clipboard.write()` for app-owned
writes: Chromium marks Web API writes with `CanIncludeInClipboardHistory = 0`. Other Windows
clipboard-history tools still exclude those writes, and the Persephone tracker ignores the marker
only when the clipboard owner is the trusted Persephone main-process pid — it is honoured for
every other owner. The explicit
`ExcludeClipboardContentFromMonitorProcessing` marker remains an exclusion for every owner.
Clipboard Web API reads remain appropriate where a feature needs to read external clipboard
content.

## Renderer views

Renderer views are `VanillaView` classes with DOM events, drawn with persephone-ui-kit. What to take for a control, a list or a
dialog, names for agents, texts and icons: [Writing UI in Persephone](../../src/renderer/controls/CLAUDE.md). How a view and its model
are written: [model-view-pattern.md](model-view-pattern.md) and [vanilla-views.md](vanilla-views.md). Where a view goes:
[where-ui-code-lives.md](where-ui-code-lives.md).

### Callbacks on an update path

A callback that crosses a props or update boundary is a bound field, created once. See
[Stable callbacks are fields](vanilla-views.md#stable-callbacks-are-fields).

## Styling with static CSS

Renderer styling is plain static CSS: one stylesheet beside the view that imports it. No CSS modules, no class names or `<style>` elements
from code. When an editor draws generated content or hosts a third-party widget, the styles for it are in the stylesheet of the editor too
(`MarkdownView.css`, `BrowserView.css`).

`style` from code is for measured layout, image dimensions, the width of a single field and third-party hosts. `theme/root.css` owns the
static geometry of the application, `theme/global-styles.ts` the stylesheet that depends on the theme.

### Layers

The order is declared once in `src/renderer/theme/style-layers.css`:

```css
@layer base, controls, app, editor;
```

| Layer | Holds |
|---|---|
| `base` | native inputs and buttons (`theme/global-styles.ts`) |
| `controls` | persephone-ui-kit (`controls/kit.css` and `kit-*.css`) and `src/renderer/controls/` |
| `app` | `src/renderer/ui/`, `src/renderer/components/` |
| `editor` | `src/renderer/editors/` |

Write every rule in the layer of its folder. Another name makes a layer that wins over all of these, and a rule without a layer wins over every layer.
The order holds also for stylesheets that load later. Within a layer keep this order: base layout and paint, variants and sizes, hover and focus, then
selected, active, and disabled overrides.

### Selectors

Begin at the root of the view, a `[data-type]` or a class of its own, and name inner regions with `data-part`:

```css
@layer app {
    [data-type="file-grid"] .pk-grid-data-cell:is([data-column-key="icon"], [data-column-key="status"]) {
        justify-content: center;
        padding: 0;
    }
}
```

- State is an attribute (`aria-selected`, `disabled`, `data-…`), not a class. Without the state the attribute is gone.
- Classes `pk-…` and their states come from the kit. Use those that the page of the component describes, below a root of your own; what you change for all of
  Persephone is in `controls/kit.css`.
- When a rule sets `display` on an element that code hides with `hidden`, add `<selector>[hidden] { display: none; }` in the same layer: the browser's own rule loses.
- Keyframes have global names: `persephone-<view>-<animation>`, as `persephone-page-tab-working-orbit`. Never `spin` or `pulse`.

### Variables

- `--pk-…`: the roles and sizes of the kit, for what stands beside its components: `--pk-surface`, `--pk-text-muted`, `--pk-divider`, `--pk-height`,
  `--pk-gap-panels`. All of them: `ui-kit/packages/core/docs/theme.md`. Those that begin with `--_pk-` belong to the kit alone.
- `--color-…`: the colours of Persephone's themes (`theme/color.ts`).
- `--space-…`, `--gap-…`, `--radius-…`, `--size-…`, `--font-…`: Persephone's sizes (`theme/tokens.ts`), which `createPanelElement` and `createTextElement` use.
- A number from code goes into a variable of the view on its own element, such as `--editor-categories-popover-width`, never on `:root`.

After a stylesheet change compare rest, hover, focus, selected and disabled, in a dark and in a light theme. No check sees a mistake in the cascade.

### Use Theme Colors — No Hardcoded Colors

All UI colors must come from the theme. Never use hex codes, `rgb()`/`rgba()`, or CSS named colors in
stylesheets or inline styles. In CSS use `var(--pk-...)` or `var(--color-...)`; in TypeScript use the `color` object.
Colors written into user content (such as annotation ink and generated diagrams) live as named
constants in their renderer module; panel and chrome colors still come from `color`.

```css
/* GOOD - variables of the theme */
color: var(--pk-text-muted);
background-color: var(--color-bg-light);

/* BAD - breaks theming */
color: rgba(204, 204, 204, 1);
```

```typescript
import color from "../../theme/color";

pin.style.color = color.misc.blue; // for values set from code
```

For a canvas, Monaco or a data URI, which can't read variables, take the value with `resolveColor()`.

If a needed color doesn't exist in `color`, mix it from one that is there (`color-mix()`), or add it to `color.ts`, `theme-color-vars.ts` and all theme definitions in `src/renderer/theme/themes/`.

## No Direct Node.js `fs` or `path` Imports

Renderer modules must NOT use `require("fs")` or `require("path")` directly. All file system operations go through `app.fs` (`/src/renderer/api/fs.ts`), and all path operations go through the `file-path` utility module (`/src/renderer/core/utils/file-path.ts`).

```typescript
// GOOD - path operations through file-path utility
import { fpBasename, fpDirname, fpJoin } from "../../core/utils/file-path";
const name = fpBasename(filePath);
const dir = fpDirname(filePath);

// GOOD - file operations through app.fs
import { fs } from "../../api/fs";
const content = await fs.read(filePath);
await fs.write(filePath, content);

// BAD - direct Node.js imports
const path = require("path");
const nodefs = require("fs");
```

**Why:** These modules are the single source of truth for file and path operations. The `file-path` module provides archive-aware path functions (for `zip!inner/path` and `.asar` path support). The `app.fs` module routes archive paths to the appropriate service. Centralizing all usage ensures consistent behavior and makes it easy to review/change path and file logic.

**Exceptions (allowed direct usage):**
- `file-path.ts` itself — wraps `require("path")`, and `statSync` for the archive `!` rule (`fs.ts` imports it)
- `fs.ts` itself — the one module that wraps `require("fs")`
- `archive-service.ts` — low-level archive I/O provider that `fs.ts` routes to (using `fs.ts` would create circular dependency)
- `src/renderer/api/file-watcher.ts` — synchronous `statSync` snapshot used to keep `FileWatcher.stat` current
- `content/providers/FileProvider.ts` — low-level binary I/O provider that intentionally bypasses `app.fs` archive transparency
- `content/providers/file-write-session.ts` — staged chunked-write file handle (open "wx", positional write, rename) next to the target; app.fs has no handle API and must not route this through archive transparency
- `api/editor-cache.ts` — cache files of a page (read, copy, delete)
- `api/editor-draft-store.ts` — atomic writes of unsaved-work drafts
- `api/data-files.ts` — staged copy over an existing file (`copyFileOver`)
- `src/shared/node/durable-file.ts` — the atomic writer of data files, pure Node code shared by main and renderer
- `content/tree-providers/FileTreeProvider.ts` — filesystem tree provider that intentionally bypasses `app.fs` archive transparency (archive browsing is handled by ArchiveTreeProvider)
- `editors/base/folder-markers.ts` — synchronous local marker probe used by the folder matcher; path operations still go through `file-path`
- `content/tree-providers/ArchiveTreeProvider.ts` — archive tree provider, uses `path.basename`/`path.extname` on plain filenames (not archive-aware path operations)
- `library-require.ts` — custom `require()` transpiler that uses `fs.readFileSync` for module compilation
- `core/startup-environment.ts` — reads `appSettings.json` synchronously once before `app.fs` is initialized
- `theme/custom-theme-catalog.ts` — `loadSync()` reads custom theme files before first paint and before `app.fs` is initialized
- `i18n/startup.ts` — reads built-in and user language-pack directories synchronously before UI startup; settings are read only by `startup-environment.ts`
- `src/main/os/path-watch-service.ts` — the sole owner of `fs.watch()`, with its disk facts in `path-watch-paths.ts`; renderer consumers subscribe through `src/renderer/api/path-watch.ts`
- Other files that use `require("fs")` for low-level operations not covered by `app.fs` (e.g., `fs.createReadStream`)

When in doubt: if `app.fs` or `file-path` can do the job, use them.

Never call `rmSync` with `recursive` in `src/` (an ESLint rule): in Electron it follows junctions and deletes what
they point to. Use `fs.removeDir` or `fs.promises.rm`.

For `fs` without Electron's `.asar` patch the renderer imports `originalFs` from `core/utils/original-fs.ts`. A plain
`require("original-fs")` works in dev and breaks the production build (an ESLint rule).

### Bypassing Vite Bundling with `require()`

In the renderer process, Vite bundles `import` statements and externalizes `node:*` builtins into broken browser stubs. When a Node.js library must work with real `node:*` modules (e.g., `@modelcontextprotocol/sdk` uses `import process from 'node:process'` for stdio transport), use `require()` instead of `import` to load it at runtime via Electron's Node.js integration:

```typescript
// GOOD — require() bypasses Vite, Node.js resolves from node_modules at runtime
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");

// BAD — import() goes through Vite bundling, node:process gets externalized
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
```

This pattern is used in `McpConnectionManager.ts` for the MCP SDK client modules.

## File Organization

### One View Per File

A view and its props live in one file named for the view, such as `controls/DotView.ts` with `DotProps` and `DotView`. Types that
code without the view needs are in a file of their own (`components/file-list/FileList.ts`).

### Import from the Defining File

Import a view from the file that defines it (`controls/ButtonView`). Do not add barrel files. The kit is imported by the names of its
packages, and `advanced`, `dates`, `av-grid` and `markdown-viewer` through `controls/kit-*.ts`.

### Import Order

```typescript
// 1. External libraries

// 2. Internal absolute imports (if configured)

// 3. Relative imports - parents first
import { ButtonView } from '../../controls/ButtonView';
import { pages } from '../../api/pages';

// 4. Relative imports - siblings/children
import { MyHelper } from './MyHelper';
import { localUtil } from './utils';

// 5. Types (often with type keyword)
import type { MyType } from './types';
```

## Naming Conventions

| Type | Convention | Example |
|------|------------|---------|
| Class of a view | PascalCase, ends with `View` | `SpinnerView`, `PageTabView` |
| Function | camelCase | `formatDate`, `handleClick` |
| Constant | UPPER_SNAKE_CASE | `MAX_PAGE_HISTORY_ENTRIES`, `DEFAULT_WIDTH` |
| Interface/Type | PascalCase | `EditorModel`, `EditorDescriptor` |
| File (native view) | PascalCaseView.ts | `SpinnerView.ts` |
| File (utility) | kebab-case.ts | `csv-utils.ts` |
| Folder | kebab-case | `tree-provider`, `link-editor` |

## Error Handling

### Use Try-Catch for Async Operations

```typescript
async function loadFile(path: string) {
  try {
    const content = await fs.readFile(path, 'utf-8');
    return content;
  } catch (error) {
    // `error` is `unknown` — `errMessage` turns it into something printable
    ui.notify(`Failed to load file: ${errMessage(error)}`, "warning");
    return null;
  }
}
```

### Provide User Feedback

```typescript
// GOOD - user sees what happened
ui.notify('Failed to save file. Check if the file is writable.', "warning");

// BAD - silent failure
console.error(error);
```

**Dialogs/notifications from internal UI vs. scripts.** Internal UI code (editors, components, models)
that needs a modal confirmation imports `showConfirmationDialog` from
`src/renderer/api/dialogs/ConfirmationDialog.ts` directly — that is the real modal popup (precedent:
`editors/base/script-panel/ScriptPanel.ts`, `editors/git-tree/GitChangesView.ts`).
For toasts, use the `ui` singleton's `ui.notify(message, "error")` (the global alerts bar). The
`app.ui.confirm` / `app.ui.*` surface is the **script-facing** Object Model API (it routes to the script's
log/output context) — do not use it for the app's own UI.

### Turning a Caught Value Into a Message

A `catch` binding is `unknown`. Use `errMessage(e, fallback?)` from `shared/utils.ts` — never
hand-roll the narrowing:

```typescript
// GOOD
ui.notify(`Failed to save image: ${errMessage(err)}`, "error");
ui.notify(errMessage(err, "Failed to save file."), "warning");

// BAD — the three dialects this replaces
err instanceof Error ? err.message : String(err)   // verbose
(err as Error).message                             // unsafe: `undefined` for a thrown string
(err as Error)?.message || String(err)             // defensive but repetitive
```

For a rejected `ipcRenderer.invoke` shown to the user, use `ipcErrorMessage(e)` from the same file: it also removes
Electron's `Error invoking remote method` framing. An agent's `call` answer and a script's error text are already
stripped at the exit (`stripIpcFraming`); do not strip it again per method.

`errMessage` lives in `shared/` because main, the renderer, and the board shim all need it.
It deliberately checks for a string `.message` property **before** falling back to `String(e)`,
rather than testing `instanceof Error` first: errors that cross the main↔renderer IPC boundary
(and MCP JSON-RPC replies) arrive as plain objects that fail the prototype check but still carry
a real message, and `String()` would render them as `"[object Object]"`.

One place it cannot be used: code inside a template literal that is *itself* worker source
(`main/processes/worker-host.ts`'s `WORKER_CODE`). That string has no access to host imports.

### A Value of the Wrong Type

A writable member or a text argument of the script API that takes a fixed type checks it with `assertValueType`
(`src/shared/value-type.ts`), in the setter or method, so a script and an agent's `call` get the same message. It checks
the type only; a rule about the value (a range, a known name) stays with its owner.

### Decode Streamed Text Once

A chunk of a socket, pipe or request body can end inside a multi-byte character, so never call
`chunk.toString()` per chunk. Use `stream.setEncoding("utf8")`, or collect the buffers and decode
once at the end. Where another consumer needs the same stream as bytes, decode with a
`StringDecoder` from `node:string_decoder`.

### Reporting a Failure as a Toast

When the whole catch body is "tell the user and carry on", use `guard(label, fn, level?)` from
`core/utils/guard.ts` instead of the `try`/`catch` around it. The label is the full prefix, so
the toast text is unchanged:

```typescript
// GOOD
await guard("Failed to open file", () => app.events.openRawLink.sendAsync(link));

// BAD - the shape guard exists to remove
try {
    await app.events.openRawLink.sendAsync(link);
} catch (err) {
    ui.notify(`Failed to open file: ${errMessage(err)}`, "error");
}
```

`guard` swallows the error and resolves to `undefined`, so it fits handlers and menu actions.
Keep an explicit `try`/`catch` whenever the catch does anything else — updates state, logs, sets
an error field on a model, or re-throws — because the wrapper would hide that logic.

### Parsing JSON That May Be Malformed

Decide first whether a parse failure is worth reporting.

When it is **not** — a cached blob, a drag payload, a JSONL scan that skips junk lines — use
`tryParseJson<T>(text, fallback)` from `core/utils/parse-utils.ts` rather than hand-rolling a
`try`/`catch`. It returns `fallback` for absent, blank, and malformed input alike, so it also
replaces the `text.trim() ? JSON.parse(text) : {}` idiom, and it types the result at the call site
instead of leaking `any`.

```typescript
// GOOD
const payload = tryParseJson<TraitDragPayload | null>(raw, null);

// BAD - one more copy of a block that already exists a dozen times
try { return JSON.parse(raw) as TraitDragPayload; } catch { return null; }
```

Keep an explicit `try`/`catch` in two cases. First, when the user needs to know *why* their
content failed to load — `LogViewEditor` and the Grid's JSONL reader report `Line N: <message>`,
which a silent fallback would destroy. Second, when the `try` also guards the surrounding file
I/O rather than the parse alone; swapping the helper in there removes nothing.

### Bound Awaits on a Thread You Don't Own

A `try`/`catch` protects against failure, not against never answering. When an `await` crosses
into code whose scheduling you don't control — most notably `webview.executeJavaScript()`, which
queues on the *page's* renderer main thread — a busy or mid-load target can leave the promise
pending for a minute or more, and every await up the chain stalls with it. The user sees a
dialog or menu that simply does not open, clicks again, and eventually gets one per click.

Decide whether the result is **required** or a **suggestion**. A suggestion gets a deadline:

```typescript
// GOOD - the page's image hints are nice to have; the dialog opens regardless
const probe: Promise<string[]> = webview.executeJavaScript(script);
const images = await withTimeout(probe, 1000, []);

// BAD - a loading page holds the dialog hostage
const images = await webview.executeJavaScript(script);
```

`withTimeout(promise, ms, fallback)` lives in `core/utils/utils.ts`. Pick the budget per call
site — a menu item that merely appears or disappears can afford far less than a dialog gathering
suggestions — and proceed with what the app already knows from its own state.

Pair this with a re-entrancy guard on any handler that awaits before it shows something. Users
retry when nothing appears, and each retry queues another dialog:

```typescript
private starClickBusy = false;

handleStarClick = async () => {
    if (this.starClickBusy) return;
    this.starClickBusy = true;
    try {
        await this.runStarClick();
    } finally {
        this.starClickBusy = false;
    }
};
```

### Long Work Belongs Off the Main-Process Event Loop

The main process owns the window message pump, the window `close` event, and every `ipcMain`
handler. A long synchronous run there — a directory walk over `fs.readdirSync` /
`readFileSync`, a big parse, a hash over a large file — does not merely feel slow: Windows
paints the window "Not Responding", the app cannot be closed, and **any IPC that was supposed
to interrupt the work cannot arrive**, because the handler that would receive it is queued
behind the work itself.

That last point is the one that bites. A cancellation flag polled inside the loop looks like it
works and is dead code:

```typescript
// BAD - activeSearches is only written by the cancel IPC handler, which cannot
// run until this loop finishes. Every check reads a value that can never change.
const isCancelled = () => activeSearches.get(senderId) !== searchId;
while (dirStack.length > 0) {
    if (isCancelled()) return;
    ...
}
```

`async` alone does not fix this. A function marked `async` whose body never actually `await`s
anything still runs to completion in a single tick.

Move the work to a `worker_thread` and make termination the cancel:

```typescript
// GOOD - the walk stays synchronous, but in a thread that owns nothing
const worker = new Worker(source, { eval: true });
worker.on("message", (msg) => { /* relay to the renderer */ });
// cancel, replaced search, or window closed:
worker.terminate();
```

Two existing hosts follow this shape: `main/processes/worker-host.ts` (script `app.runAsync`) and
`main/processes/search-service.ts` (file-content search). Both also show the packaging constraint — a
worker bundle is loaded as **source** via `fs.readFileSync` + `{ eval: true }` rather than
`new Worker(path)`, because a worker bootstraps its own Node environment whose module loader
cannot be relied on to read an entry inside the packaged asar. Under `eval`, every surviving
`require` must be a node builtin, so such a bundle must keep its npm dependencies inlined and
must not import `electron`.

### Main-process service lifecycles

Main-process services with app-level startup or shutdown work are declared in the ordered table in
`src/main/app/main-services.ts`. Keep Electron application event listeners and direct composition-root
operations in `src/main/app/main-setup.ts`; run setup and ready rows at their existing phase boundaries.
The table order owns startup order, and ordinary quit disposal follows the reverse table order.
Use separate setup phases where a direct composition-root operation, such as certificate selection,
must stay between table starts.
Keep explicitly named pre-gate shutdown steps and the module-service quit gate outside ordinary
reverse disposal.

A `MainService` implements `start()`, `dispose()`, or both. A row without either method is not a
service row. Give each row only the disposal it already owns; do not add quit cleanup for listeners,
timers, windows, requests, or other state that has no current app-level disposal. Inject class
collaborators through constructors. For module-function services, use one typed dependency object in
the table row's start adapter and call the existing module functions. Keep module imports free of
application listeners and other startup effects.

## Comments

**No planning IDs in code:** comments say why, not which ticket; task history lives in git and `doc/tasks/completed.md`.

### When to Comment

```typescript
// GOOD - explains WHY, not WHAT
// Monaco requires language ID without the leading dot
const languageId = extension.slice(1);

// BAD - obvious from code
// Set the value to 5
value = 5;
```

### JSDoc for Public APIs

```typescript
/**
 * Creates a new page model for the given file path.
 * @param filePath - Optional file path. If omitted, creates untitled page.
 * @returns The new page model instance.
 */
export function newTextFileModel(filePath?: string): TextFileModel {
  // ...
}
```

## Don't Over-Engineer

### Avoid Premature Abstraction

```typescript
// GOOD - simple and clear
function formatUserName(user: User): string {
  return `${user.firstName} ${user.lastName}`;
}

// BAD - over-engineered
const createFormatter = <T>(config: FormatterConfig<T>) =>
  (item: T) => config.fields.map(f => item[f]).join(config.separator);
```

### YAGNI (You Aren't Gonna Need It)

Only add features/abstractions when actually needed, not "just in case."

```typescript
// GOOD - solves current problem
function saveFile(path: string, content: string) { ... }

// BAD - premature flexibility
function saveFile(path: string, content: string, options?: {
  encoding?: string;
  backup?: boolean;
  compress?: boolean;
  encrypt?: boolean;
  // ... options we might need someday
}) { ... }
```
