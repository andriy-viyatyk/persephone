# Script Globals

What a script can call on the page, the Log View and content: `page`, `preventOutput()`, `ui`, `io`, `app.events` and Node.js.
The `app` object is in [app.md](app.md); how a script runs is in [runner.md](runner.md).

Scripts execute with access to these globals:

## `page` — Current Page

```typescript
interface IPage {
    // Identity (read-only)
    readonly id: string;
    readonly title: string;
    readonly modified: boolean;
    // Left pin only; use pinSide to distinguish left and right pins.
    readonly pinned: boolean;
    readonly pinSide: "left" | "right" | undefined;
    readonly filePath: string | undefined;
    // Resolves when the current content restore attempt settles; rejects if it fails or is cancelled.
    readonly ready: Promise<void>;
    // Current primary content pipe, if this editor has one.
    readonly pipe: IContentPipe | undefined;
    // Local project folder at the root of this page's Explorer, or undefined without one/archive
    readonly workspaceFolder: string | undefined;
    // Why the content could not be loaded
    readonly loadError: string | undefined;

    // Mutable properties
    content: string;
    language: string;
    // Current editor facade; narrow by editor.id before using operations
    readonly editor: IEditorFacade;
    // Toolbar switch projection and editor-switch operation
    readonly editorSwitches: IPageEditorSwitches;
    // This page's Back and Forward history
    readonly history: IPageHistory;
    // Page-tab identity and tab actions
    readonly tab: IPageTab;

    // Script-local data storage (persists across runs within same session)
    data: Record<string, any>;

    // Live page sidebar
    readonly panels: IPagePanels;

    // Grouped page (auto-creates if none exists)
    readonly grouped: IPage;

    // Run this page as a script (same as F5)
    runScript(): Promise<string>;

    // Save the page; false when a Save As dialog is cancelled
    save(): Promise<boolean>;
}
```

## `preventOutput()` — Suppress Default Output

Calling `preventOutput()` in a script prevents `runWithResult` from writing the script's return value to the grouped page. Useful when scripts handle their own output or need no output at all.

```javascript
preventOutput();
await processFiles();
app.ui.notify("Done!", "success");
```

Output is also automatically suppressed when a script writes to `page.grouped.content` directly (tracked via `GroupedPageWrapper`), or when the script accesses a member of `ui` (see below).

## `ui` — Log View UI Facade

Provides logging and interactive dialogs via a Log View page. **Lazy-initialized** — the Log View page is created only when the script first accesses `ui`.

```typescript
interface IUiLog {
    // Logging — returns StyledLogBuilder for optional fluent styling
    log(message: StyledText): IStyledLogBuilder;
    info(message: StyledText): IStyledLogBuilder;
    warn(message: StyledText): IStyledLogBuilder;
    error(message: StyledText): IStyledLogBuilder;
    success(message: StyledText): IStyledLogBuilder;
    text(message: StyledText): IStyledLogBuilder;
    clear(): void;

    // Dialogs (async — returns Promise)
    // Two-overload pattern: simple positional form + full object form
    readonly dialog: {
        confirm(message: StyledText, buttons?: string[]): Promise<IDialogResult>;
        confirm(options: { message: StyledText; buttons?: string[] }): Promise<IDialogResult>;
        buttons(buttons: string[], title?: StyledText): Promise<IDialogResult>;
        buttons(options: { buttons: string[]; title?: StyledText }): Promise<IDialogResult>;
        textInput(title?: StyledText, options?: { ... }): Promise<IDialogResult>;
        textInput(options: { title?: StyledText; placeholder?: string; ... }): Promise<IDialogResult>;
        checkboxes(items: (string | CheckboxItem)[], title?, buttons?): Promise<IDialogResult>;
        checkboxes(options: { items: (string | CheckboxItem)[]; title?; layout?; buttons? }): Promise<IDialogResult>;
        radioboxes(items: string[], title?, buttons?): Promise<IDialogResult>;
        radioboxes(options: { items: string[]; title?; checked?; layout?; buttons? }): Promise<IDialogResult>;
        select(items: string[], title?, buttons?): Promise<IDialogResult>;
        select(options: { items: string[]; title?; selected?; placeholder?; buttons? }): Promise<IDialogResult>;
    };

    // Output (display-only rich content)
    readonly show: {
        progress(label?: StyledText): IProgress;
        progress(options: { label?; value?; max? }): IProgress;
        grid(data: any[]): IGrid;
        grid(options: { data: any[]; columns?; title? }): IGrid;
        text(text: string, language?: string): IText;
        text(options: { text; language?; title?; wordWrap?; lineNumbers?; minimap? }): IText;
        markdown(text: string): IMarkdown;
        markdown(options: { text: string; title?: StyledText }): IMarkdown;
        mermaid(text: string): IMermaid;
        mermaid(options: { text: string; title?: StyledText }): IMermaid;
    };
}
```

**Two-overload pattern:** All dialog methods and `ui.show.*` methods support two calling styles: a simple positional form and a full object form. Disambiguation relies on `StyledText` being `string | StyledSegment[]` — a plain non-array object is always the full form. Implementation uses `isOptionsObject()` helper in `UiFacade`.

**Styled text builder:** Logging methods return `IStyledLogBuilder` — a fluent builder that allows chaining `.append()`, `.color()`, `.bold()`, etc. and finalizing with `.print()`:

```typescript
ui.text("Status: ")
    .append("OK").color("lime").bold()
    .append(" — all checks passed")
    .print();
```

The standalone `styledText()` global creates a builder for use in dialog labels and other components:

```typescript
const label = styledText("Warning").color("red").bold().value;
await ui.dialog.confirm(label);
```

**Implementation:** `StyledTextBuilder` and `StyledLogBuilder` classes in `/src/renderer/scripting/api-wrapper/StyledTextBuilder.ts`. `StyledLogBuilder` extends `StyledTextBuilder` with a `print()` method that calls `LogViewModel.updateEntryText()` to update the already-added entry with the built styled text.

**Console forwarding:** a script context has one `console` object from the start (`script-console.ts`). At each call it writes to the native console, captures (agent runs), and forwards `log/info/warn/error` to the Log View:
- `console.log` → `log.log` (light/dimmed text)
- `console.info` → `log.info` (blue)
- `console.warn` → `log.warn` (yellow)
- `console.error` → `log.error` (red)
- It forwards only after `ui` was used and while the Log View page is open; it never opens the page
- A script on a private ("session only") page does not forward, and its Log View header has no page title
- Native console is always called (forwarding is additive, not a replacement); the other console methods go to the native console only
- For MCP scripts, console output is captured in both `consoleLogs` (returned to agent) and Log View (visible to user)
- Suppress forwarding per-level with `ui.preventConsoleLog()` (also covers `info`), `ui.preventConsoleWarn()`, `ui.preventConsoleError()`

**Callable `ui()` yield:** `ui` is also callable — `await ui()` yields to the event loop (via `setTimeout(0)`), preventing long-running scripts from freezing the UI. This is implemented via a `Proxy` that delegates property access to `UiFacade` but treats function calls as event-loop yields.

```javascript
for (const item of largeArray) {
    // ... heavy processing ...
    await ui(); // let UI breathe
}
```

**Key behaviors:**
- Accessing `ui` opens the Log View page when it is not open
- Every script uses the standalone MCP Log page (`mcp-ui-log`) — the same page as `pages.logView`. It is grouped with the script's page only when the log was not open yet and that page is not private. See [Standalone Pages](../pages/collection.md#standalone-pages)
- Accessing `ui` sets `groupedContentWritten = true`, suppressing default script output
- Re-running a script reuses the open Log View (appends a separator line)
- Dialog results are always objects — `button` is `undefined` if canceled (page closed while pending)
- The Log View page title is `MCP Log.log.jsonl`

**Implementation:** `UiFacade` wraps the `LogViewEditor` of the standalone MCP Log page (`api/mcp/log-view-access.ts`); the instance is reused across `ui` calls while that page stays open.

## `io` — Content Delivery API

Provides access to content pipe providers, transformers, pipe assembly, and link events. Boards
declare service-backed provider types in `contentProviders`; entries with `tree: true` can also
serve Explorer trees through the module-service API. See the [board content provider guide](../../../assets/guides/agents/boards/services.md)
for the service registration contract.

```typescript
interface IIoNamespace {
    readonly FileProvider: new (filePath: string) => IProvider;
    readonly HttpProvider: new (url: string, options?: { method?: string; headers?: Record<string, string>; body?: string }) => IProvider;
    readonly ArchiveTransformer: new (archivePath: string, entryPath: string) => ITransformer;
    readonly DecryptTransformer: new (password: string) => ITransformer;
    readonly ArchiveTreeProvider: new (sourceUrl: string) => ITreeProvider;
    createLinkData(href: string, options?: Partial<ILinkData>): ILinkData;
    linkToLinkData(link: ILink): ILinkData;
    createPipe(provider: IProvider, ...transformers: ITransformer[]): IContentPipe;
    registerProvider(type: string, factory: IProviderFactory): void;
    registerScheme(scheme: string, hooks: ISchemeHooks): void;
}
```

**Examples:**
```javascript
// Read a file through a pipe
const pipe = io.createPipe(new io.FileProvider("C:\\data.json"));
const text = await pipe.readText();

// Fetch HTTP content with authentication
const pipe = io.createPipe(new io.HttpProvider(url, { headers: { "Authorization": "Bearer token" } }));

// Browse and open files from an archive (ZIP, RAR, 7z, TAR, etc.)
const archive = new io.ArchiveTreeProvider("C:\\docs.zip");
const items = await archive.list("");
const url = archive.getNavigationUrl(items[0]);
await app.events.openRawLink.sendAsync(io.createLinkData(url));

// Open a URL through the link pipeline
await app.events.openRawLink.sendAsync(io.createLinkData("https://api.com/data.json"));
```

`IContentPipe.stages` exposes read-only snapshots of the provider and ordered transformers, each
with its role, type, display name, and optional transient status. `summary` selects an error first,
otherwise the most recently updated stage status. Stages report progress in bytes and rate in bytes
per second. Subscribe with `pipe.onStatusChange(() => ...)` and call the returned disposer when the
observer is no longer needed. Status is not persisted in the pipe descriptor.

`pipe.logicalPath` returns the source path, including `!entry/path` for a non-empty archive entry.
For archive-root pipes with an empty entry it returns the provider source path without a trailing
`!`. `pipe.logicalPathFor(sourcePath)` applies the same rule to another source path, which is useful
when calculating a logical path after moving a source.

The active page's primary pipe is also available as `page.pipe` when it has one. For example:

```javascript
const pipe = page.pipe;
if (pipe) {
    console.log(pipe.stages, pipe.summary);
    const unsubscribe = pipe.onStatusChange(() => console.log(pipe.summary));
    // Call unsubscribe when this observer is no longer needed.
}
```

`page.ready` resolves when the current restore attempt completes. Await it before reading content
from an editor that defers restore on open; it rejects when restore fails or is cancelled. The
script facade keeps this public name and forwards it to the page model's `restore.ready` promise.

Provider registrations carry an origin. Factories registered by scripts are wrapped so the first
descriptor construction checks the returned object for the required provider members and caches the
success or validation error by provider type; replacing a script registration clears that cached
verdict. A malformed script provider throws on construction and reports one error through the
alerts bar. Platform providers remain unwrapped, and this check validates member shape only—the
pipeline still owns value and return-type validation.

Scripts can also register URL schemes with `io.registerScheme(scheme, { parse, resolve })`. The
hooks receive the pipeline's `ILinkData` and a context with `delegate()`, `handoff()`, and
`createPipe()`. In the open phase, `handoff()` continues the normal pipeline and manages
`handled`. During persisted source-path reconstruction, resolve-hook `handoff()` invokes its
supplied no-op delegate and leaves `handled` unchanged; the parse-hook delegate still invokes the
resolver to rebuild the pipe. See [Content Delivery Pipeline](../content-pipeline.md) for the registry
and dispatch flow.

## `app.events` — Event Channels

Scripts can both subscribe to and send events. `send()` synchronously freezes the event and invokes
subscribers in FIFO order; `sendAsync()` is an awaited pipeline with LIFO subscriber ordering and
short-circuiting when the event is marked handled.

```javascript
// Subscribe (auto-cleaned up when script ends)
app.events.openRawLink.subscribe((event) => { /* handle */ });

// Send events
app.events.openRawLink.sendAsync(io.createLinkData("C:\\file.txt"));
await app.events.openRawLink.sendAsync(io.createLinkData(url));
```

## Full Node.js Access

With `nodeIntegration: true`, scripts can use:

```javascript
const fs = require('fs');
const path = require('path');
const https = require('https');

// Load npm packages
const sql = require(path.join('D:\\packages\\node_modules', 'mssql'));
const axios = require(path.join('D:\\packages\\node_modules', 'axios'));
```
