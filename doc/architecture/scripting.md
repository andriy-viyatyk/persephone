# Scripting System

## Overview

persephone includes a JavaScript/TypeScript execution environment that allows users to:
- Transform content programmatically
- Automate repetitive tasks
- Connect to databases and APIs
- Process data with full Node.js access

TypeScript support is provided via [sucrase](https://github.com/alangpierce/sucrase) (~275 KB), which strips type annotations before execution. `ScriptLibrary` loads sucrase dynamically when script preparation first runs; it also supplies the transform used by library module handlers.

All scripting code lives in `/src/renderer/scripting/`.
Type definitions for the script API live in `/src/renderer/api/types/*.d.ts`.

Browser editor facades expose the trusted current document's `siteActions`, `runSiteAction(id)` and
`chooseSiteActionResult(token, index)` to both scripts and MCP. Invocations open their validated
results and may make network requests, including to local addresses; agents receive the same bounded
statuses and video choices as the toolbar workflow.

## Architecture

```
ScriptRunner.runWithCapture(script, page?, language?)
ScriptRunner.runWithResult(script, page, language?)
    -> shared context-managed execution
       -> create ScriptContext
       -> scriptLibrary.transpileIfNeeded(script, language)
       -> scriptLibrary.prepare()
       -> scriptEngine.execute(prepared, context)
       -> dispose ScriptContext in finally
    -> capture result or write result to grouped page
```

## Execution Modes

### 1. Run Script (F5) / `page.runScript()`

For files with `javascript` or `typescript` language:
- Runs selected text, or entire content if nothing selected
- Output appears in grouped page (unless suppressed — see Output Suppression below)
- TypeScript files are transpiled (types stripped) before execution
- Also available programmatically via `page.runScript()` (equivalent to F5)

### 2. Script Panel

Available on any text file:
- Open via toolbar or context menu
- Monaco editor uses TypeScript language (supports both JS and TS transparently)
- Scripts are always transpiled as TypeScript (no-op for pure JS)
- Scripts have access to `page` and `app` variables

## Script Globals

Scripts execute with access to these globals:

### `page` — Current Page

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

    // Mutable properties
    content: string;
    language: string;
    // Current editor facade; narrow by editor.id before using operations
    readonly editor: IEditorFacade;
    // Toolbar switch projection and editor-switch operation
    readonly editorSwitches: IPageEditorSwitches;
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
}
```

### `preventOutput()` — Suppress Default Output

Calling `preventOutput()` in a script prevents `runWithResult` from writing the script's return value to the grouped page. Useful when scripts handle their own output or need no output at all.

```javascript
preventOutput();
await processFiles();
app.ui.notify("Done!", "success");
```

Output is also automatically suppressed when a script writes to `page.grouped.content` directly (tracked via `GroupedPageWrapper`), or when the script accesses a member of `ui` (see below).

### `ui` — Log View UI Facade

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
- Accessing `ui` auto-creates a Log View page grouped with the source page (or standalone if no page context)
- For MCP scripts (`runWithCapture`), `ui` uses the standalone MCP Log page (`mcp-ui-log`) — the same page as `pages.logView`. See [pages-architecture.md § Standalone Pages](pages-architecture.md#8-standalone-pages)
- Accessing `ui` sets `groupedContentWritten = true`, suppressing default script output
- Re-running a script reuses the existing grouped Log View (appends with separator)
- Dialog results are always objects — `button` is `undefined` if canceled (page closed while pending)
- Log View page title uses datetime format: `"2026-03-10 12:24.log.jsonl"`

**Implementation:** `UiFacade` wraps the `LogViewEditor` instance for the standalone MCP Log page (or a script-grouped Log View page). The editor module is loaded on demand via the `editorRegistry`; the `LogViewEditor` instance is reused across `ui` calls within a script's lifetime.

### `app` — Application Object

```typescript
interface IApp {
    readonly version: string;
    readonly settings: ISettings;
    readonly editors: IEditorRegistry;
    readonly recent: IRecentFiles;
    readonly fs: IFileSystem;
    readonly window: IWindow;
    readonly shell: IShell;
    readonly ui: IUserInterface;
    readonly downloads: IDownloads;
    readonly menuFolders: IMenuFolders;
    readonly proc: IProc;
    readonly boards: IBoards;
    readonly siteExtensions: ISiteExtensions;
    readonly boardVars: IBoardVars;
    readonly capabilities: ICapabilities;
    readonly themes: IThemes;
    readonly pages: IPageCollection;
    readonly events: IAppEvents;

    call(path: string, options?: IAppCallOptions): Promise<unknown>;

    fetch(url: string, options?: IFetchOptions): Promise<Response>;
    openRawLink(href: string, options?: { editor?: string }): Promise<void>;

    runAsync<TData, TProxy, TResult>(
        fn: (data: TData, proxy: TProxy) => Promise<TResult>,
        data: TData,
        proxy?: TProxy
    ): Promise<TResult>;
}
```

`app.themes` is the script and MCP interface for application themes. `list()` and `get(id)` return
theme definitions; `current` is the active definition. `derive(base, isDark?)` computes a complete
palette, `contrast(themeOrFile)` reports text contrast, and `fork(id)` creates an editable draft
from a built-in or saved theme. `file(id)` returns the saved custom-theme intent (`null` for
built-ins). `save`, `rename`, `delete`, and `apply` persist or select custom themes. `preview(draft)`
applies a temporary definition, and `endPreview()` restores the selected saved theme. Definitions
and saved files are copied at the API boundary so callers cannot mutate registry state by reference.

The board bridge exposes corresponding asynchronous `persephone.themes.*` methods to boards that
request the `themes` manifest permission. The permission gates theme operations only; platform
capability dispatch for `theme.edit` is a separate route. See [Capabilities](capabilities.md#well-known-capability-themeedit)
and the [board authoring guide](../../assets/guides/agents/boards/bridge.md#the-persephonethemes-bridge).

`IFetchOptions` controls the Node.js HTTP request: `method`, `headers`, `body`, `timeout`,
`maxRedirects`, `signal`, and `rejectUnauthorized` retain their usual meanings. `headers` are sent
exactly as provided; no browser headers, cookies, cache, or CORS behavior are added. Requests can
also be routed with either `tor: true` or `proxy` (not both): `tor` uses the app's Tor daemon,
`socks5://` / `socks5h://` and `host:port` select SOCKS5, and `http://` selects an HTTP CONNECT
proxy. SOCKS5 target names resolve at the proxy, and all routing fails closed without a direct
fallback. See `/src/renderer/api/types/app.d.ts` for the option contract and
`/src/renderer/api/node-fetch.ts` for request and Tor-lease handling. Each followed redirect is
built by `/src/shared/http-redirect.ts`: only `http`/`https` targets, a change of origin drops
`Authorization`, `Cookie` and `Proxy-Authorization`, and `Host` is never carried over.

### `app.ui` — Renderer UI service

`app.ui` is the script-facing Object Model projection of renderer-owned dialogs, notifications,
progress, and highlights. Its `alerts` child reads the same renderer-window alert state as the
AiVision `ui.alerts` node: `list()` returns every held toast with its severity, message, creation
time, and current visibility; `count()` filters by severity; and `close()` / `closeAll()` dismiss
alerts and settle the corresponding `app.ui.notify()` promises. Alert dismissal is intentionally
explicit because it removes a notification the user may not have read. The implementation is
`/src/renderer/api/ui.ts`; the AiVision projection is in
`/src/renderer/scripting/ai-vision/namespaces/ui-alerts.ts`.

### `app.capabilities` — Unified capability client

`app.capabilities` is the script-facing capability client. The main registry includes platform
providers backed by editor declarations rather than editor-specific imports: `text.open`
opens a text editor; `content.view` selects a built-in representation (`svg`, `html`, `markdown`,
`mermaid`, `grid`, or `log`); `image.edit` opens the registered image-edit board for an image
payload; and `diagram.edit` converts diagram source for the registered diagram-edit board. Trusted
and enabled bundled board declarations are indexed beside those platform handlers.
`providers(id)` and `get(id, options?)` use the unified main index; `list()` and `handlers(id,
filter?)` are synchronous legacy projections. The optional legacy `handlers` filter can match MIME
type or representation. Unified resolution can pin a provider and filter by MIME or
representation; `content.view` is selected by the requested representation.

Every invocation resolves and runs through main's `CapabilityClient` and `CapabilityRouter`;
open methods then dispatch through the typed renderer RPC, while service calls and channels route
through their main-process backends. Board opens use caller-window routing, transient intents,
deadlines, typed failures, cycle checks and teardown settlement. A board handler reuses an open
page for its root or opens one in the caller's window; routes to that page are FIFO and wait for
frame readiness. A declaration with `alwaysOpensNewPage` always opens a fresh page. See
[Capabilities](./capabilities.md) for routing and lifecycle details.

`app.capabilities.invoke(id, payload, options?)` keeps its legacy script signature and result
projection, but it uses the same main pipeline. When `options.version` and a version suffix in
`id` are both omitted, it honors the eligible `capabilities.preferredProviders` setting and may
select any available major version. A declared `methods.open.timeoutMs` also governs these app
opens. The result projection still adds `pageId` to object results or returns `{ pageId }` for
primitive, array or absent results when a page was opened.

The service is loaded through the same app-service descriptor table as the other `app.*` members.
Its type contract is [`api/types/capabilities.d.ts`](../../src/renderer/api/types/capabilities.d.ts),
and editor declarations remain the source of truth for which built-in handoffs exist.

### `app.boards` — Local inventory and lifecycle

`app.boards.list()` returns the local machine inventory as one record per board root known from the
trusted-root registry, catalog install registry, or currently open board pages. Each record reports
trust, optional installed id/version/update information, manifest metadata when readable, and the
open page ids. Listing is read-only and local: it makes no network request and does not grant trust;
`app.boards.registerBoard(root)` remains the consent path through the user trust dialog. Use a
returned `root` with `app.boards.openBoard(root)` to open an ordinary tab. `createShortcut(root,
opts?)` creates a Windows `.lnk`, either through the Save dialog or at an explicit absolute
`opts.linkPath`; explicit existing targets require `opts.overwrite: true`, and dialog cancellation
returns `null`. `openBoardWindow(root)` creates or focuses the standalone board-mode window.
Both operations require an absolute board root containing `board-manifest.json` that is trusted or
bundled; they reject untrusted boards without showing a trust dialog. The host `boards.*` MCP
namespace exposes the same operations.

Use `app.capabilities.get(id, options?)` for the unified named-method client; main resolves and
reauthorizes its provider. `app.capabilities.invoke(id, payload, options?)` remains a legacy wrapper
with its existing result projection. The legacy `openBoard` intent option and `ILinkData.intent`
input have been removed.

The `boards` AiVision node exposes the same currently known roots as synchronous indexed `[i]`
children for hints and `index()` reads. Those hints perform no disk, manifest, network, or async
loading work; use `boards.list()` for complete cold-start discovery. `searchPublished()`,
`getPublishedVersions()`, and the other published-board operations address the remote catalog and
are separate from local inventory.

### `app.siteExtensions` — Local site-extension authoring

`app.siteExtensions.list()` reports each installed extension's validation, host-conflict, and trust
state. `create(id, options)` scaffolds a manifest and starter script in the configured extensions
folder; it does not grant trust by itself. When the agent built the extension on the user's request,
it can approve execution in the matching browser page's trust bar with
`pages[i].editor.trustSiteExtension()` and tell the user. For downloaded, received, or unknown-origin
extensions, the user decides unless they ask the agent to review the script and trust it for them.
`reload(pageId)` disposes and re-injects the trusted extension in the current browser document,
preserving that page's navigation and form state. `remove(id)` asks the user to confirm before
deleting the extension and revoking its trust. The `siteExtensions` AiVision node exposes inventory
and authoring/removal operations. Its browser-page `trustSiteExtension()` and
`dismissSiteExtensionTrustPrompt()` methods may answer an active bar under the same trust policy.
`app.siteExtensions.catalog` searches and refreshes enabled Git catalog sources on demand, and exposes
confirmation-gated install and update plus review, publish, and release operations. Catalog install
and update dialogs show the extension's requested permissions before trust is granted; publishing
reviews the selected files before changing the source repository.

Trust for saved extensions is owned by the main process and bound to the configured extension
folder, the extension's exact host list, fetch-host list, and ordered `requestRules`. Editing the
script does not invalidate consent; changing any of those granted lists does. `requestRules` accept
only the `block` action and use the syntax documented in the
[site-extension request-rules guide](../../assets/guides/agents/site-extension-request-rules.md).
Rules apply to subsequent requests from matching HTTPS browser tabs, including frame requests;
they do not cover Incognito, Tor, popup windows, or requests without tab attribution. Saved
extensions do not run in Incognito or Tor. An agent may attach a
temporary extension to an agent-accessible private browser page; it remains page-scoped and has no
privileged fetch broker. Its `scriptPath` may name one file, an explicitly ordered list of files, or
a folder whose direct `.js` files are loaded in name order. See
[Browser Editor Architecture](./browser-editor.md#site-extensions) for source resolution and the
injection, prompt, and remote-model lifecycle.

### `app.proc` — Process Execution

Spawn external programs and stream their output. The main process owns the child process registry (including whole-tree kill); `app.proc` is the renderer client.

```typescript
// One-shot: run a script and parse its JSON stdout
const data = await app.proc.execute("python scripts/load.py").getJson();

// Streaming
const h = app.proc.execute("npm run build");
const dec = new TextDecoder();
h.on("stdout", (chunk) => console.log(dec.decode(chunk)));
h.on("exit", ({ code }) => console.log("done", code));

// Pass a regex pattern to extract marked JSON from noisy stdout
const result = await app.proc.execute(cmd).getJson(/@@RESULT@@(.*)/);
```

The same channel backs a board's `persephone.execute()` — both the board bridge shim (over its `MessagePort`) and `app.proc` call into the same `command-runner.ts` in the main process. A board additionally has `persephone.executeNode(script, args?, options?)`: the bridge runs it in an Electron utility process using the host built from `src/node-script-host/index.ts`; stdin is fed over the process's parent port using the shared contract in `src/ipc/node-script-host-protocol.ts`. Packaged builds disable Electron's `RunAsNode` fuse, so the app executable cannot be used as a Node runtime; the utility process supplies Node, including built-in `node:sqlite`, without a separate Node install. `NODE_OPTIONS` and Node inspector arguments are disabled in packaged builds as well. It returns the same handle.

Type definitions: `/src/renderer/api/types/proc.d.ts` (`IProc`, `IExecuteHandle`, `IExecuteOptions`).

### Board module-service requests

`app.boards.requestService(boardRoot, message)` is the ordinary script and agent request path for a
declared, trusted board service. It is routed through main, starts the service lazily, and returns
the structured response; `app.boards.startService()` and `stopService()` are explicit lifecycle
controls. The board frame's equivalent is `persephone.service.request(message)`, which also uses
the main-owned parent channel.

The renderer `MessagePort` lease is not this request path. It is reserved for Phase C's high-volume
provider traffic, and a service is not required to implement that port. `persephone.storage` is the
board-side JSON store shared with the service through main; it remains available while the process
is alive, including before the service's `ready` handshake.

For the host-managed service protocol, register at most one request handler and any number of
shutdown callbacks while the service entry is being evaluated, before asynchronous startup work:

```js
persephone.service.onRequest(async (message) => handleRequest(message));
persephone.service.onShutdown(async ({ reason }) => closeResources(reason));
```

The request handler receives the caller's structured-clone message and returns its response. A
missing handler produces `service-handler-not-registered`; rejected handlers preserve a non-empty
`error.code` or use `service-error`, along with a readable message. On the board frame,
`persephone.service.request()` rejects with an `Error` carrying both `.message` and `.code`.
Shutdown callbacks run sequentially in registration order; the host attempts all callbacks and
exits nonzero if any fail. The main process allows two seconds for shutdown. Do not combine these
APIs with raw `process.parentPort` message listeners: a raw listener selects the legacy protocol
and gives the entry ownership of lifecycle and request replies. If entry import fails, the host
logs the error and does not send `ready`.

For page-to-service streaming, the board frame opens a channel and the service registers one
`persephone.service.onChannel((channel, openMessage, info) => ...)` callback. Each endpoint has
`send`, `onMessage`, `onClose`, idempotent `close`, `writable`, and `whenWritable()`. Messages
remain FIFO; each direction allows 256 unacknowledged messages, and service-to-page messages are
limited to 1 MiB after V8 serialization. Board frames cannot measure that serialized size, so
page-to-service traffic uses only the count bound. Channel limits are 16 per board frame and 128
per service. Same-board `info` contains `page: { boardId }`; cross-board calls add optional
`interface` and `caller` properties without changing the callback. Close reasons use
`renderer-reloaded`, `service-exited`, `untrusted`, and `quit`; full windows throw
`channel-backpressure`, oversized service messages throw `payload-too-large`, and non-cloneable values throw `rejected`.

Cross-board services use normalized manifest fields `serviceInterfaces: [{ id, version, title? }]`
and `uses: [{ id, version }]`. `agent.session`, `speech.transcribe`, `speech.synthesize`, `speech.wake`, and `text.translate` are reserved platform ids; other ids use exactly
`author/name`. Versions are positive safe integers and require exact matches. The consumer's
trusted `uses` set is the specific messaging grant; it does not require its own `service` or
`execute` permission. Each provider must separately be trusted and have its `service` permission.
Every non-empty uses grant is disclosed as Full access because it covers future providers as well
as providers listed now; it does not convey provider permissions. `persephone.services.list(id)`
returns current trusted providers with opaque keys, and `connect(id, { provider, version },
openMessage?)` opens the same channel type. Main rechecks both declarations and grants during
connect. The existing `onChannel` callback receives `info.interface = { id, version }` and
`info.caller = { id, name }`; local caller ids are hashed. Provider refusal uses close code
`connection-refused`. Interface registration is many-to-many and does not use the one-owner content
provider registry.

The `speech.transcribe` v1 interface carries record-then-transcribe audio over one service channel:
the consumer streams mono 16 kHz PCM s16le chunks, ends or cancels the request, and receives one
result or error before the provider closes the channel. The provider owns its engine and caller
approval policy; audio privacy and recording limits are described through provider metadata. The
[Speech Transcription guide](../../assets/guides/agents/speech-transcribe.md) is the normative
message and lifecycle contract. **Speech to Text** is a catalog board in `persephone-boards` that
provides this interface. **Agent Chat** in that board catalog gains a voice button when a provider is
installed, and inserts the transcription into its composer. Both boards require Persephone 5.0.15.
The optional v1 `translate: true` opening field asks for English text from spoken speech; providers
that implement it settle the spoken language before English decoding, while older providers may
ignore it. The provider's advertised `translate` feature is the signal that it handles this mode.

The host also permits `speech.synthesize@1` for streamed sentence audio and `speech.wake@1` for enrollment and detection. Their normative contracts are the [Speech Synthesis guide](../../assets/guides/agents/speech-synthesize.md) and [Speech Wake guide](../../assets/guides/agents/speech-wake.md).

The `text.translate` v1 interface describes supported language pairs, detects a source language,
translates bounded batches of text units, and downloads missing language models over the same
service-channel lifecycle. The [Text Translation guide](../../assets/guides/agents/text-translate.md)
defines the request and response contract. Persephone's text editor and Browser editor are
consumers; the provider engine is supplied by a separately installed and trusted Translate board.

### Board browser sessions

Boards with a `permissions.browserSessions` grant can open a browser session for a declared entry
with `persephone.browserSession.open(id, options?)`. The normalized declaration pins allowed host
names and a site-script path inside the board root; main rechecks the live trust grant and declaration
for each open and method call. The board may select a named profile, Private, or Tor, and may start
the window hidden. Its site script is re-read from the board folder and injected only on the
declared hosts, using the existing site-extension runtime's `expose()` model. The board invokes
exposed methods with `session.app.method(...args)` or `session.call(method, args?)`.

The site method call crosses the board port to main and executes in the page's JavaScript world.
Its structured-clone result is returned directly to the board, without the size/depth projection
used by board `.app` calls for agent context. The session handle also exposes `state`, `show()`,
`hide()`, `openInBrowserTab()`, `close()`, and `onNavigate()` / `onAttention()` / `onClose()`
subscriptions. Hidden sessions are constrained to declared hosts, including redirects; a blocked
navigation records attention for the board. Shown sessions use the real browser address bar and can
navigate to sign-in providers and open pop-ups. Main owns the window and session lifetime; the
session closes with the board page/bridge connection, on board reload, or when the user closes the
shown window. There is no idle timeout.

The board permission's trust disclosure identifies the hosts, the site's own script, and access to
the signed-in page; changes to the declaration require renewed trust. The bridge is version 1.69.0.
Boards are agent-authored, so there is no typings file for this API; the board authoring guide
(`assets/guides/agents/boards/browser-sessions.md`) describes the manifest and usage patterns.

### `io` — Content Delivery API

Provides access to content pipe providers, transformers, pipe assembly, and link events. Boards
declare service-backed provider types in `contentProviders`; entries with `tree: true` can also
serve Explorer trees through the module-service API. See the [board content provider guide](../../assets/guides/agents/boards/services.md)
for the service registration contract.

```typescript
interface IIoNamespace {
    readonly FileProvider: new (filePath: string) => IProvider;
    readonly HttpProvider: new (url: string, options?: { method?: string; headers?: Record<string, string>; body?: string }) => IProvider;
    readonly ArchiveTransformer: new (entryPath: string) => ITransformer;
    readonly DecryptTransformer: new (password: string) => ITransformer;
    readonly ArchiveTreeProvider: new (sourceUrl: string) => ITreeProvider;
    createLinkData(href: string, options?: Partial<ILinkData>): ILinkData;
    linkToLinkData(link: ILink): ILinkData;
    createPipe(provider: IProvider, ...transformers: ITransformer[]): IContentPipe;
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
resolver to rebuild the pipe. See [Content Delivery Pipeline](content-pipeline.md) for the registry
and dispatch flow.

### `app.events` — Event Channels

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

### Full Node.js Access

With `nodeIntegration: true`, scripts can use:

```javascript
const fs = require('fs');
const path = require('path');
const https = require('https');

// Load npm packages
const sql = require(path.join('D:\\packages\\node_modules', 'mssql'));
const axios = require(path.join('D:\\packages\\node_modules', 'axios'));
```

### Script Library Imports

When a script library folder is linked (via `script-library.path` setting), scripts can import library modules:

```javascript
const { greet } = require("library/utils/helpers");
const config = require("library/config");
```

- `require("library/...")` resolves to `{script-library.path}/...`
- Supports `.ts` and `.js` files — TypeScript files are transpiled via sucrase; `.js` files with ES module syntax (`export`/`import`) are also transpiled (imports transform only)
- Extension auto-resolution: tries exact path, `.ts`, `.js`, `/index.ts`, `/index.js`
- Relative requires within library modules work naturally (e.g., `require('./db-config')` inside a library file)
- **Context injection — two mechanisms:**
  - **Top-level scripts:** `fn.call(context)` where context is the `ScriptContext` instance. `SCRIPT_PREFIX` reads from `this` and injects `app`, `page`, `io`, `styledText`, `preventOutput`, `require`, and `console` in that order.
  - **Library modules:** Extension handler reads `globalThis.__activeScriptContext__` (set by `ScriptContext.customRequire()` before native require) and injects `MODULE_CONTEXT_PREFIX` with the same ordered locals; only `require` and `console` fall back to native globals.
- **Context-bound require chain:** Each `ScriptContext` creates a `customRequire` function bound to itself. It's injected as the `require` local var in every script and module. When a module calls `require("library/X")`, it calls the context's `customRequire`, which sets `__activeScriptContext__`, calls native require, and the extension handler injects the same context's properties. Sub-modules get the same `customRequire` injected, so the chain propagates through the entire dependency tree.
- **Entry-module cache:** `customRequire()` deletes the specific module from `require.cache` before loading, so that module is compiled with the current context's bindings. Transitive dependencies can remain cached until dirty preparation clears the full library root. This lets autoload reloads pick up changed dependencies before the next user run.
- **Cache clearing on file changes:** `ScriptLibrary` owns a dirty flag, initially true. `prepare()` clears the full library cache and resets the flag when a library path exists and the flag is dirty. The file watcher marks it dirty after a library scan. With no library path, the flag stays dirty.
- `ui` is in neither prefix list. It is a property of the context (`ScriptContext.ui`, a prototype getter over `ScriptUi` in `script-ui.ts`) and is never written to `globalThis`. The wrappers bind it one function further out than the script or module body, so either may declare its own `ui`:
  - top-level script: `var ui=this.ui;return (async function() { <SCRIPT_PREFIX>` + body;
  - library module (`wrapModuleCode`): `var ui=globalThis.__activeScriptContext__?.ui;return Reflect.apply(function __persephoneModule(exports,require,module,__filename,__dirname){<MODULE_CONTEXT_PREFIX>` + code + `},this,arguments);`. `userStackFrames` shows a `__persephoneModule` frame as `Object.<anonymous>` and drops the two frames under it: the inner call and Electron's own module wrapper.
- When the library is not linked, `customRequire("library/...")` throws a descriptive error.

Implementation: `ScriptLibrary.ts` owns lazy sucrase loading, TypeScript transpilation, library extension preparation, and cache invalidation. It supplies the synchronous transform getter to `library-require.ts`, which provides `registerLibraryExtensions()` (`.ts` and `.js` handlers via `require.extensions`), `resolveLibraryModule()` (path resolution), and `clearLibraryRequireCache()`. The existing path watcher remains in `library-require.ts` and clears old and new library roots. The `customRequire` function is created per-context in `ScriptContext.createCustomRequire()`.

### Library IntelliSense

Monaco provides IntelliSense (autocomplete, type checking) for library modules. When a script library folder is linked, all library `.ts`/`.js` files are registered with Monaco via `addExtraLib()`, and compiler options include `paths: { "library/*": ["file:///library/*"] }` so that `import`/`require` of `library/...` paths resolve to the registered virtual files.

- Lazy-loaded: `loadLibraryIntelliSense()` is called from `initMonaco()` (in `configure-monaco.ts`)
- Live updates: subscribes to `libraryService.state` changes, disposes old extra-lib registrations and re-registers on library changes
- Path completion: a `CompletionItemProvider` triggers inside `require("library/...")` strings, suggesting folders and files from the library. Folders show with folder icon and re-trigger suggestions; files show without extension (matching runtime auto-resolution). Registered once per language (JS/TS), reads `allFiles` dynamically.
- Implementation: `/src/renderer/api/setup/library-intellisense.ts`

### Script Panel Library Integration

The script panel toolbar includes a **script selector dropdown** (Select) and a **save button** for loading/saving scripts from the `script-panel/` folder in the library.

**Script selector dropdown:**
- Lists scripts from `script-panel/{pageLanguage}/` and `script-panel/all/` (prefixed with `all/` to distinguish)
- First entry is always "(unsaved script)" representing the ad-hoc script
- Selecting a script reads the file and loads its content into the editor
- Subscribes to `libraryService.state` for live refresh when library files change; the model then reads the selected script again, unless the panel has edits of its own

**Save button (SaveIcon):**
- Disabled when content is unmodified (for selected library scripts); always enabled for ad-hoc scripts (acts as "save as")
- Ad-hoc script: shows `InputDialog` with filename input + radio buttons for folder choice (`{language}` or `all`)
- Selected library script: overwrites the file; when the file changed since the panel read it, the panel asks first and `saveScript()` of the text editor facade throws without writing
- Ctrl+S shortcut triggers save when script panel editor is focused
- Creates `script-panel/{folder}/` directory if it doesn't exist; shows overwrite confirmation if file exists

**State:** `ScriptPanelState` includes `selectedScript: string | null` (file path) and `dirty: boolean` (modification indicator). Both are persisted to cache and restored on app restart.

- Implementation: `/src/renderer/editors/base/script-panel/ScriptPanel.ts` (`ScriptPanelModel`, which owns selection, save and open in tab) and `ScriptPanelView.ts` (native view); the dropdown entries come from `/src/renderer/scripting/script-library-actions.ts`

### Library Setup Wizard

When no library is linked, actions that need the library (sidebar "Select Folder", settings "Browse...", script panel save) open the **Library Setup Dialog** instead of a raw folder picker.

**Dialog:** `showLibrarySetupDialog()` — async `TDialogModel` pattern, returns `Promise<string | undefined>` (linked path or cancelled).
- Folder input field + "Browse..." button (Electron folder dialog)
- "Copy example scripts" checkbox (default: checked) — copies bundled examples from `assets/script-library/` to the target folder, skipping files that already exist
- Creates target folder if it doesn't exist
- Saves path to `script-library.path` setting on success

**Bundled example scripts** (`assets/script-library/`):
- `script-panel/all/` — example, base64-encode, base64-decode
- `script-panel/plaintext/` — sort-lines, parse-jwt-token
- `script-panel/json/` — format-json
- `utils/helpers.ts` — shared module demonstrating `require("library/...")`

**Copy logic:** `copyExampleScripts(targetPath)` in `library-service.ts` — resolves asset path via `api.getAppRootPath()`, recursively copies files, never overwrites existing.

- Implementation: `/src/renderer/api/dialogs/LibrarySetupDialog.ts`

## Editor Facades

Facades provide safe, typed access to editor-specific features. When a page has a main editor, its
facade wraps that `mainEditor` (`EditorModel` subclass) and is exposed synchronously as
`page.editor`. The value is a discriminated union: narrow on `editor.id` before calling
editor-specific operations. Editors without an operation facade still return a
`GenericEditorFacade` with their `id` and display `name`.

| Facade access | Facade | Wraps | Key Operations |
|--------|--------|-------|----------------|
| `page.editor` | `TextEditorFacade` | `MonacoEditor` | `getSelectedText()`, `insertText()`, `replaceSelection()`, `revealLine()`, cursor position, `wordWrap`, `toggleWordWrap()` |
| `page.editor` | `GridEditorFacade` | `GridEditor` | `rows`, `columns`, `editCell()`, `addRows()`, `deleteRows()`, `addColumns()`, `deleteColumns()` |
| `page.editor` | `LinkEditorFacade` | `LinkEditor` | `links`, `categories`, `tags`, `addLink()`, `deleteLink()`, `updateLink()` |
| `page.editor` | `MarkdownEditorFacade` | `MarkdownEditor` | `viewMounted`, `html` (read-only) |
| `page.editor` | `AboutEditorFacade` | `AboutEditor` | `open()`, `back()`, `current`, `elements`, `highlight()` for the About guide browser |
| `page.editor` | `SvgEditorFacade` | `SvgEditor` | `svg` (read-only), `savePngToFile()` |
| `page.editor` | `HtmlEditorFacade` | `HtmlEditor` | `html` (read-only) |
| `page.editor` | `MermaidEditorFacade` | `MermaidEditor` | `svgUrl`, `loading`, `error` (read-only), `savePngToFile()` |
| `page.editor` | `BrowserEditorFacade` | `BrowserEditor` | `url`, `title`, shared automation, navigation, inner-tab management, document-start scripts, storage state/helpers, request routes, captured downloads, page clipboard, and fake clock |
| `page.editor` | `McpInspectorFacade` | `McpInspectorEditorModel` | `connect()`, `disconnect()`, connection params, server info, `availablePanels`, panel selection, `history`, `clearHistory()`, `showHistory()` |
| `page.editor` | `BoardEditorFacade` | `BoardEditorModel` | Board state, `getManifest()` normalized manifest snapshot, shared frame automation operations, secondary-frame selection, and reload |
| `page.editor` | `BoardInfoEditorFacade` | `BoardInfoEditorModel` | Install/properties state, including normalized manifest-backed properties |
| `page.editor` | `ToolsetEditorFacade` | `ToolsetEditorModel` | Registered toolset state/actions |
| `page.editor` | `ToolsHubEditorFacade` | `ToolsHubEditor` | Hub tab state |
| `page.editor` | `MnemeConfigEditorFacade` | `MnemeConfigEditorModel` | Mneme configuration/status/actions |
| `page.editor` | `MnemeRootEditorFacade` | `MnemeRootEditorModel` | Mneme search state/actions |
| `page.editor` | `ImageEditorFacade` | `ImageEditor` | `source`, `annotationState`, annotation tool/color/width/pin/undo/clear actions, bounded composed-PNG `read()`, `savePngToFile()` |
| `page.editor` | `VideoEditorFacade` | `VideoEditor` | source/player state, live media state, native playback controls, and VLC handoff |
| `page.editor` | `FileDiffEditorFacade` | `FileDiffEditor` | selected revisions, staged-state and read-only projection |
| `page.editor` | `ArchiveEditorFacade` | `ArchiveEditor` | archive entry snapshots, open entry, extract |
| `page.editor` | `EnvVarsEditorFacade` | `EnvVarsEditor` | namespace/profile state and model-backed variable-store actions |
| `page.editor` | `FolderViewEditorFacade` | `CategoryEditorModel` | provider/listing snapshots, category navigation, refresh |
| `page.editor` | `GitTreeEditorFacade` | `GitTreeEditorModel` | bounded history, changes/ref snapshots, refresh, open change |
| `page.editor` | `LogViewEditorFacade` | `LogViewEditor` | entry snapshots, non-blocking push, dialog read-back, clear |
| `page.editor` | `GenericEditorFacade` | Any registered editor without an operation facade | `id`, `name` only |

Browser test powers are exposed only for pages the agent opened or the current web-app test run
adopted with `ctx.usePage()` (a user-opened page asks the user once per run), subject to the existing private-page restriction. Each browser member declares one tier (`open`, `page` or `test`) on its
descriptor row, enforced through `BrowserAgentGate` (`open` is open to the user's own scripts; an agent caller is held to page access); init scripts, the clock, routes, storage state, the clipboard recorder
and downloads need test power. `addInitScript()` runs on future documents. `storageState()` captures cookies and current-origin Web Storage; applying
state can change the profile cookie jar. Treat storage state, storage writes, init source, and apply
arguments as secrets: the test host redacts them from logs, reports, and failure bundles. The storage
helpers operate on the selected page's local or session storage.

`route()` and `unroute()` accept declarative URL patterns and response actions; they are page-scoped,
and the newest matching route wins. `waitForDownload()` returns the filename, captured path, and size;
the runner copies the capture under that test run's output folder and attaches it to the report.
`page.editor.clipboard` observes only text copied by the page and can stage text for the page's next
paste; it does not read the OS clipboard. `page.editor.clock` installs fake page time and supports
explicit fast-forwarding. These methods are implemented by small collaborators composed by
`BrowserEditorFacade`, with CDP ownership in `src/main/cdp/` rather than another branch in the facade.

The Board and Board Info facades expose observations and screen-local actions only. Board Info's
`setInstallDir(dir)` selects an explicit filesystem path for installation, while trust and
registration remain user-mediated through `app.boards`; it does not accept secrets or trust
decisions. Toolset and Mneme facades expose copied state rather than live models; Agent Tool
credentials remain outside the scripting surface.

On a Board Info page for a Git-installed board, `page.editor.gitSource` returns copied checkout metadata, the current
release/branch/commit ref, tracked and untracked status, and any loaded release, branch or commit
lists. `loadGitSourceTab(tab)` loads the selected list (branch heads are fetched when requested).
`switchGitSource(ref)` requests a confirmed switch to a listed release, branch or commit;
`backToLatestRelease()` requests the latest stable release, and `discardGitChanges()` requests
restoration of tracked files. These actions remain confirmation-gated in Board Info. The returned
boolean reports whether the action completed; it does not bypass the window's busy check or the
board permission review on its next open.

The same facade exposes `listPublishFiles(sourceKey)` and `publish(options)` for local boards, plus
`listPushFiles()`, `push(options)` and `release(options)` for Git boards. Review is separate from
mutation: pass the selected paths returned by the review methods, and handle the returned
`done`, `conflict`, `refused` or `pull-request` result. Publish is limited to registered catalog
sources and the fixed `boards/<id>` path; the board manifest must contain a version. Publish,
Push and Release can request a pull request instead of writing directly to the source branch. A
pull-request Release creates no tag; after merge, call Release again with the same version to tag
the merged commit. These methods share Board Info's busy guard and preserve engine error codes and
partial-success diagnostics; they do not bypass catalog registration or write the install registry
directly.

`page.editor.getManifest()` reads and parses the board's current manifest on each call, then returns
a defensive projection of the normalized values Persephone applies. Optional fields remain absent
when they were not authored validly; derived association defaults are not added to the snapshot.
Board Info's `properties` uses the same normalized manifest values for its manifest-backed fields
while retaining its own compatibility, registration, trust, and install state. This projection
belongs to the Persephone script facade and does not change the board-frame `persephone` bridge.

Browser and board automation facades, together with `app.window.screen`, share the target-neutral
operations through `AutomationSurface` in `/src/renderer/automation/`. The shared member names live once in `AUTOMATION_METHOD_NAMES` (`automation/automation-methods.ts`); `applyAutomationMethods` adds the one-line delegation to `BrowserEditorFacade` and `BoardEditorFacade`, `WindowScreen` extends `AutomationMethods`, and the signatures are declared once in `IAutomationMethods` (`api/types/automation.d.ts`). The surface
centralizes readiness, activity leases, and browser tip recording. The underlying work is split
among `selector-execution.ts`, `page-scripts.ts`, `locator.ts`, `locator-reads.ts`,
`wait-for-function.ts`, `action-pipeline.ts`, `mouse.ts`, `drag.ts`, `keyboard.ts`, `forms.ts`, `queries.ts`, `page-events.ts`,
`navigation.ts`, `page-state.ts`, and `synthetic.ts`; `pointer-actions.ts` owns low-level trusted
pointer operations and held-button state, while CDP input coordinate mapping lives in
`input-session.ts`. Targets implement narrow
capability interfaces in `automation/types.ts` so an operation depends only on the host methods it
uses. Browser pages add navigation and inner-tab management; boards add frame selection and board
lifecycle state; `window.screen` is the complete current application-window host and has no browser
navigation or page-tab operations. Accessibility refs are scoped by the host that minted them in
`/src/renderer/automation/ref.ts`.

Board automation waits for its selected frame before running frame operations. The board target
uses the renderer `BoardFrameRegistry` to wait for a loading main or secondary frame, while main's
CDP service retries a command when reload replaces the registered frame. Board `reload()` skips
that precondition because reload itself creates the next frame; it waits for the new main frame and
reports `frameReady` so callers can poll readiness after a timeout.

`EditorFacadeBase` in `api-wrapper/` owns shared facade identity, attachment checks, and AiVision
descriptor assembly. `editor-facade-registry.ts` maps editor IDs to factories without statically
importing editor modules; `register-editor-facades.ts` registers those factories before the first
page facade lookup. Editors without an operation facade still receive `GenericEditorFacade`.
A facade with curated controls extends `ElementEditorFacade`, and a page node with them extends
`PageElementNode`, so `elements` and `highlight` are real members that a script has too. A script
reads the object and not `restricted`, so these members ask `page-caller-access.ts` first: an agent
or a board is refused on a private page, the user's own script is not.
`editorRegistry.resolveDefinition(id)` resolves the built-in `board-view` definition for a dynamic
`board-editor:<root>` family id while leaving exact `getById()` lookups unchanged.

Rules that require editor state belong to editor models. `McpInspectorEditorModel.availablePanels`
and `setActivePanel()` own its panel list and selection; `BoardInfoEditorModel.installStateOf()`
owns the per-board install status; and `VideoEditor.play()`, `pause()`, and `seek()` own playback
against its mounted media element. Facades call these methods rather than reproducing model rules.
Board Info properties take their manifest-backed fields from the one script-field table in
`board-manifest-projection.ts`; each table entry carries its manifest key, its projection and, for
Board Info, a segment and rank so Board Info keeps its own key order.

Log View script output uses one normalizer for `ui.*` and `pages.logView.push()`. Its `source`
option keeps the strict writer validation for `push` while preserving the more permissive legacy
script behavior. `LogEntryHandle<TEntry>` supplies the shared rich-handle runtime used by text,
markdown, Mermaid, grid, and progress output; each configured handle retains its existing public
properties and optional open/completion actions.

Locator strings use one grammar owned by `resolveCandidates` in
`/src/renderer/automation/page-scripts.ts`; `selector-execution.ts` is the single host entry for
running page-side candidate resolution, including its Chromium accessibility preflight for
`role=`. Supported engines are CSS, `text=`, `role=`, `label=`, `placeholder=`, `testid=`, `title=`,
`alt=`, and `ref=`. `>>` chains steps, while CSS steps can use `:has-text("…")` and `:visible`.
Values match case-insensitive substrings by default; quoted `"…"s` is exact and `/pattern/flags`
uses a regular expression. String `nth=N` selects in the raw ordered candidate list (negative values
count from the end); action option `{ nth }` selects among visible action matches, read option `{ nth }` selects among all
matches. Selection is `selectTargets` in `page-scripts.ts` (purposes `action`, `read`, `first`); the host entries
are `runOnLocator`, `runOnReadMatches` and `locateElementObject` in `locator.ts`. Grammar validation tokens live
in `/src/shared/locator-grammar.ts`. Object locators are normalized into the same grammar and do not have a separate resolver.

`locator-reads.ts` owns `count`, `isVisible`, `isEnabled`, `isChecked`, `innerText`,
`allInnerTexts`, `boundingBox`, and bulk `query`; single-element reads enforce strictness, while
`query` captures selected fields in one page evaluation. `wait-for-function.ts` owns
`waitForFunction`, with JSON argument/result checks in `json-value.ts` and navigation context-loss
classification in `context-loss.ts`. Page-model helpers are implemented by `src/site-extension-helpers.ts`;
`runtime.ref()` markers become ordinary automation refs through `page-model-refs.ts`. Shared
visibility and controlled-input primitives are in `src/shared/automation-page-primitives.ts`.
The app-window host also exposes `clickAt({ x, y })` and
`dragTo({ from, to })` in renderer viewport CSS pixels from the top-left; coordinate clicks bypass
locator actionability, while coordinate drags use the shared trusted drag dispatch.

`PendingCallRegistry` (`ai-vision/pending-calls.ts`) owns the run ids, the race between result, dialog and
time, expiry and reading for every forwarded call. `script.execute` and `script.result(runId, { timeoutMs? })`
answer "pending" themselves; every other call is raced in `aiCall` and answers
`pending` with a `runId` when it opens a dialog or runs past its limit. That limit is `pendingAfterFor`
(`shared/automation-timeouts.ts`): 25 seconds under the default 30-second bridge window, or two seconds before a
declared window ends; main sends it as `pendingAtMs`, an absolute time. A running entry is never removed. A finished one is
freed five minutes after completion, at most 32 finished entries are kept, reading does not remove it, and a
stored error is thrown again. A call's `ScriptContext` is disposed when the call ends, not when the answer
leaves. A script result cut at `maxLength` is kept too and returns its `runId`, so `script.result` with a larger
`maxLength` reads the rest without running the script again. Results exist only in the window that ran the call.

`window.screen.recording` is a separate app-window capability alongside those automation
operations. Script `start({ region, openPlayer?, hideStatusChrome? })` begins capture immediately for the full window,
active page, or active editor area; page and editor crops stay bound to the page selected at start.
When `hideStatusChrome` is true, recording controls and the MCP indicator are hidden for capture
and their prior visibility is restored when the session ends or errors.
The returned state reports
`idle`, `ready`, `recording`, or `paused`; `pause()`, `resume()`, `stop()`, and `cancel()` control the
same per-window recorder used by the header. `stop()` returns the temporary recording path, duration,
MIME type, and decoded frame dimensions. `openPlayer` defaults to false for scripts; completed files
remain in the app data recordings folder until saved or discarded. Closing the last player page for
an unsaved recording discards it; startup cleanup removes leftovers after seven days. The adapter is
`/src/renderer/api/window/window-screen.ts` and the shared capture state machine is
`/src/renderer/api/window/window-recording.ts`.

`app.window.getGlobalMuteSnapshot()` reads the current global mute holders and each managed
webContents' local and effective mute states across application windows. The snapshot includes a
revision, active flag and holder labels. `app.window.releaseAllGlobalMute()` releases every board
mute lease across all windows and returns the resulting snapshot; it is the same global override
used by the header mute indicator.

`app.window.keepScreenAwake` is a read-only boolean showing whether the user enabled temporary,
app-wide display-sleep prevention for the current run. The quick-settings switch owns changes; the
main process owns the blocker and broadcasts its authoritative state to every renderer window.

`app.window.getDisplays()` returns a live display snapshot with zero-based indexes, Electron display
IDs, DIP bounds/work areas, scale factors, and primary/current flags. Use an index only with a fresh
snapshot: indexes and IDs can change when display topology changes. `moveToDisplay(target, options)`
centers the window in the target work area and returns its actual display index, bounds, maximized
state, and native fullscreen state. Targets are an index, `primary`, `largest`, `smallest`, or
`other` (the first display other than the current one); largest/smallest compare DIP bounds area.
Omitted maximize/fullscreen options preserve the prior intent, and an explicit option overrides it.
`setFullScreen(on)` awaits the native state transition, while `getFullScreen()` reads actual native
state, including state induced by a browser guest. Guest HTML fullscreen has separate browser editor
methods and is exited as part of a window move; when fullscreen was guest-owned and the caller omits
the fullscreen option, the move re-requests the previously fullscreen video after relocation.

Facade source: `/src/renderer/scripting/api-wrapper/`

`page.editorSwitches` is the script-facing projection of the page toolbar's editor-switch widget. It
exposes `current`, the merged toolbar `options` (`{ id, label }`), and `switchTo(id)`. The options
list is what the toolbar offers, including compatible editors and board/install entries; `switchTo`
accepts any registered editor id and verifies that the awaited switch actually changed the main
editor. Its implementation is `/src/renderer/scripting/ai-vision/page-editor-switches.ts`, using the
shared projection in `/src/renderer/editors/base/editor-switch-options.ts`.

`pages.compare` is the page-collection node for active side-by-side compare pairs. Its `pairs`
projection identifies both pages and their file paths; `enter(pageId)` and `exit(pageId)` accept
either side and throw diagnostics when grouping, comparability, or active compare state is missing.
Its two page-scoped controls are implemented by `/src/renderer/scripting/ai-vision/page-compare.ts`.

`pages.logView` is the page-collection node for the fixed `mcp-ui-log` Log View. It returns the
same `LogViewEditorFacade` used by a `log-view` page's `page.editor`, resolving the standalone page
if it exists. **Reading never creates it** — the facade's host-backed state reads as `undefined`
until the page exists, and only a write (`push`, `clear`, `toggleTimestamps`) get-or-creates and
focuses it. That asymmetry is deliberate: `helpSearch` walks every `node: true` property and every
declared child, and `logView` is both, so a get-or-create getter made every `helpSearch(...)` open
and focus the Log View page as a side effect of a search. `push(entries)` renders entries immediately
and returns entry/dialog IDs; it does not wait for inline dialog answers. `dialogResult(id)` reports
whether an inline dialog is unresolved or resolved, while the user answers it in the Log View page.
An unanswered inline dialog is included in MCP attention once per renderer while it remains
unresolved; subsequent calls do not repeat that message. The attention tracker forgets it when it
is answered or removed, so a later new dialog can be reported.

The Mermaid, SVG, and Image editors expose `savePngToFile(filePath)` — they rasterise their
rendered output to PNG and write it to disk. This is the same capability used by each editor's
toolbar "Save" action, surfaced to scripts and to MCP agents (which call it via `script.execute`,
then read the written file). The rendering is host-independent and runs at the model level, so it
works even when the page is not the active tab; the Mermaid editor renders on demand if its preview
has not been generated yet. The underlying capability is the `IImageExport` interface (see
[editors.md](editors.md)).

The Image editor additionally exposes `read(options?)`, which returns a plain `{ type: "image",
data, mimeType: "image/png", width, height, originalWidth, originalHeight }` record for the MCP
`call` image-result path. It re-encodes the loaded runtime image and committed annotations through the headless raster helper,
defaults to a 2048-pixel maximum longer side, preserves aspect ratio, and does not write a file or
depend on the active page's viewport. Callers may provide a positive integer `maxDimension`; a
missing runtime URL is reported as an unavailable/loading error. Because AiVision result shaping
returns a top-level image result whole, regardless of `call.maxLength`; other string and structured
results remain bounded. `app.call()` and a board's `persephone.call()` default to an unbounded
transport-size limit for programmatic results; an explicit `maxLength` still applies to non-image
results. The MCP `call` tool keeps its 20,000-character
default because its result is agent-facing text.

`annotationState` is a read-only snapshot of drawing mode, pin state, selected tool/color/width, and
committed mark count. `setAnnotationTool`, `setAnnotationColor`, `setAnnotationWidth`,
`setAnnotationPinned`, `undoAnnotation`, and `clearAnnotations` call the same editor model used by
the panel. They work for inactive pages without focusing them. PNG reads and saves include marks;
`saveOriginal()` preserves source bytes, while `openInDrawingEditor()` flattens marks into the image
handed to the Drawing editor. Annotation methods and shapes are declared in
`/src/renderer/api/types/image-editor.d.ts` and mirrored to `assets/editor-types/` for Monaco.
Interface definitions: `/src/renderer/api/types/*.d.ts`

## Auto-Cleanup Lifecycle

Editor facades are stateless wrappers — there is nothing to release when a script ends. Event subscriptions made through `app.events` and watches made through `app.fs.watch` are tracked and released automatically. A shared `releaseList` ensures cleanup:

```
1. Script starts → new ScriptContext() creates releaseList = []
2. Script reads page.editor
   → returns a stateless GridEditorFacade wrapping page.mainEditor (GridEditor)
   → no entry added to releaseList
3. Script calls app.events.fileExplorer.itemContextMenu.subscribe(handler)
   → events proxy intercepts subscribe(), calls real subscribe()
   → releaseList.push(release)
   → return release
4. Script completes (or throws)
5. context.dispose() iterates releaseList
   → release()  (removes event handler)
```

The `releaseList` is shared across all wrappers: `AppWrapper → PageCollectionWrapper → PageWrapper → Facades`. Event subscriptions and filesystem watches are released when their script context is disposed. Normal runs dispose on completion; autoload contexts persist until reload or teardown.

### Events Proxy

`AppWrapper.events` returns a recursive proxy that wraps `app.events`. When a script calls `subscribe()` on any EventChannel, the proxy intercepts the call, subscribes on the real channel, and pushes the returned `() => void` disposer to the `releaseList`. This means scripts never need to manually release subscriptions — cleanup happens automatically when `ScriptContext.dispose()` is called. The proxy also exposes `send()` and `sendAsync()` methods, allowing scripts to trigger events through the pipeline (e.g., `app.events.openRawLink.sendAsync(event)`).

`AppWrapper.fs` lazily proxies the current filesystem singleton, binding ordinary methods to it and
tracking the idempotent disposer returned by `watch`. A watch survives the removal of its path (a
`deleted` change, then `rescan` when it is back); errors and revocations are terminal. Archive and asar
paths report an asynchronous error. It also forwards the filesystem's AiVision descriptor so call-tree paths such
as `fs.read` resolve as methods rather than plain values. The callback-based API is intended for
scripts rather than direct MCP calls. A script watch follows its path like every renderer watch: main recovers it (see
[content-pipeline.md](content-pipeline.md#following-moved-file-sources)).

## Wrapper Architecture

Three wrapper classes provide safe script access to the application:

### PageWrapper

Wraps one open page, implements `IPage`, and holds only the page id. The page and its main
editor are looked up on every member read, so an editor switch or a navigation that replaces the
main editor is visible to the next read (a script's `page.content` follows the new editor). This
page-first identity is also required because a tab can remain open after its main editor is
detached. `scriptEditorId` is set only when the script runs from a secondary text editor of the
page; content-level members then read that editor and everything else follows the main editor:

```typescript
class PageWrapper {
    constructor(
        pageId: string,
        releaseList: Array<() => void>,
        outputFlags?: ScriptOutputFlags,
        callContext?: IAiCallContext,
        scriptEditorId?: string,
    );

    // Page identity remains available even when there is no editor
    get id(): string { return pageId; }
    get content(): string { return contentEditor?.contentHost?.state.get().content ?? ""; }
    set content(v: string) { contentEditor?.contentHost?.changeContent(v); }

    // Grouped page auto-creation (returns GroupedPageWrapper)
    get grouped(): PageWrapper {
        let grouped = pages.query.getGroupedPage(this.pageId);
        if (!grouped) grouped = pages.layout.requireGroupedText(this.pageId);
        return new GroupedPageWrapper(grouped.id, this.releaseList, this.outputFlags, this.callContext);
    }

    // Current facade (synchronous, read-only)
    get editor(): IEditorFacade { ... }

    // Toolbar switch node
    get editorSwitches(): IPageEditorSwitches { ... }

    // Run this page's content as a script (same as F5)
    async runScript(): Promise<string> { ... }
}

// Subclass that tracks writes to grouped page content
class GroupedPageWrapper extends PageWrapper {
    set content(value: string) {
        super.content = value;
        this.flags.groupedContentWritten = true;  // suppresses default output
    }
}
```

For an editorless page, `PageCollectionWrapper.all`, `activePage`, `findPage`, and grouped-page
queries still return a wrapper. Its page properties remain readable and actionable: the title is
`"Empty"`, `content` and `language` read as empty, `editor.id` is empty and there is no `.editor`
child, while tab actions, panels, and page identity continue to work. `editorSwitches.current` and
`options` are also empty. The page can be made useful again with
`pages.navigatePageTo(pageId, filePath)`, or closed with `pages.closePage(pageId)`; it is not omitted
from the collection, so numeric indices now include it and indices after it differ from the old
editor-only projection. The editorless `data` value is
a fresh non-persistent object because no editor owns a script data bag.

`pinned` remains the legacy left-pin boolean; `pinSide` reports `"left"`, `"right"`, or
`undefined`. `pages.activePage` remains the active work page when a right-pinned page is displayed
over it. `pages.popoverPage` identifies that displayed page, and `pages.openPopover(id)` /
`pages.closePopover()` control the overlay without changing `activePage`. `pages.showPage(id)` opens
the popover when `id` is right-pinned. Right-pinned pages cannot be grouped or closed, and attempts
to perform restricted operations through scripts or MCP fail through the same model checks as UI
actions.

`PageWrapper.panels` is a live `PagePanelsNode` for the page's secondary-view sidebar. Its
`items` projection follows the current `panelEditors` order and reads each owner's current
`secondaryView` list, so navigation and editor state changes are visible without recreating a
page wrapper. Each item reports the bare registered panel id, its current label, the owning
editor instance `editorId`, the owning editor kind `editorKind`, and whether that rendered
instance is expanded. Board-prefix labels are resolved from the owning board's current
declarations (`title`, then view id, then `"View"`).

The node also exposes optional live children for the addressable panel aliases `explorer`, `search`,
`boards`, `clipboard`, `git`, `rest`, `archive`, and
`fileHistory`.
Children are returned only when the corresponding panel is currently contributed to that page;
their `state`, curated `elements`, and model-backed actions are supplied by the owning panel
model. Dynamic board-secondary panel IDs remain discoverable by their exact registered IDs. Panel
child enumeration is side-effect free: it does not create the sidebar or an absent Explorer.

`panels.expand(panelId)` accepts bare ids only. If duplicate owners contribute the same bare id,
the first rendered owner is selected, while each item's `editorId` identifies the distinct owner;
composite sidebar keys are not part of this script surface. `isOpen` and `width` are read-only
observations of the sidebar model. Before its lazy model exists they report `false` and `null`,
respectively. `toggleSidebar()` flips only the existing whole-sidebar open state and throws when
the page has no panels; it does not invoke the navigator's Explorer-creation path. There is no
page-level close action: individual panel header controls remain responsible for the owning
editor's hide-versus-dispose lifecycle. The node also exposes the curated sidebar `elements`
and `highlight(name, message?)` surface.

The Menu Bar is a nested model at `app.window.menuBar`. It owns live folder discovery and
selection: `folders` contains the four built-in folders and configured user folders, and
`open(folderId?)` accepts a folder ID and rejects unknown IDs. The older `openMenuBar(panelId?)`
remains a lenient compatibility operation; it does not replace the strict model surface.

The Settings descriptor adds a computed grouped `sections` catalog with explicit group metadata
and generated setting-row elements, plus key-named `elements` and `highlight(key)`. Highlighting
opens or activates the Settings page, waits for its named box-bearing section wrapper, and then
delegates to the shared overlay; the section roots themselves retain `display: contents`. The
inner Settings panel stack owns scrolling: Content-tree clicks scroll to the first section in a
group or to the selected section, and the scroll-spy selects the topmost visible section without
scrolling the Content pane. The Clipboard section owns
`clipboard.enabled` and `clipboard.max-items`; the Microphone Audio section exposes the
`microphone.clean`, `microphone.attenuation-db`, and `microphone.notches` setting rows to
`elements` and `highlight(key)`. Consumer-requested loopback also runs DTLN noise cleaning when
`microphone.clean` is off; there is no separate loopback setting. The clipboard root is exposed to
AiVision only while history is enabled. Three real settings have no Settings-page row (`tab-recent-languages`,
`search-max-file-size`, and `editor-categories`) and remain available through `get`/`set`. The
`editor-categories` value is an ordered `{ id, name, items }[]`; Top is fixed first and Other is
derived from eligible unassigned refs. The old `pinned-editors` array migrates losslessly into Top
and is removed; MCP Object Model `settings.get`/`settings.set` observes the same setting.
The AiVision descriptor's `set` seam refuses only the self-severing
`mcp.enabled` and `mcp.port` changes; direct `app.settings.set` is unchanged. Computed catalog
lookups use own-property checks so prototype names are not treated as setting keys.

The ClipboardHistory AiVision node is read-only for stored payload access and exists only while
`clipboard.enabled` is true. `clipboard.read(id, flavor?)` returns text and HTML as strings, file
items as `string[]` of absolute paths, and images as PNG image records. File lists are read from
one path per line in the current `.files.txt` payload; the reader also accepts the earlier
`.json` watcher payload. The node reads stored files through `app.fs`, never the live OS clipboard;
`remove` and `clear` remain explicit destructive operations.

### AppWrapper

Wraps the `app` singleton and mirrors `IApp`. Delegates most properties directly. Wraps `pages` in `PageCollectionWrapper`. `fetch` delegates directly to `app.fetch` (Node.js HTTP client with full header control — see `src/renderer/api/node-fetch.ts`).

None of the wrappers carry an `implements` clause, and they cannot: they intentionally return richer concrete types than the script-facing interfaces (`PageCollectionWrapper` for `pages`, `PageWrapper` for each page, and an `unknown`-typed lazy proxy for `events`). A structural assertion therefore fails on mismatches that are deliberate.

The consequence is that nothing stopped a namespace from being added to `App` and `IApp` while being silently omitted from the wrapper, leaving it `undefined` for every script. `AppWrapper` closes that gap with a **member-name** check at the bottom of the file:

```ts
type AssertNever<T extends never> = T;
type _AppWrapperCoversIApp = AssertNever<Exclude<keyof IApp, keyof AppWrapper>>;
```

It is fully type-erased (no runtime cost) and names the offender on failure: `Type '"boardVars"' does not satisfy the constraint 'never'`. It verifies names, not shapes — a getter returning the wrong type still compiles. If the facade types are ever reconciled with their interfaces, replace it with a real `implements IApp`.

### AiVision path calls

The Persephone integration uses `ai-vision` 2.x, which contains the process-neutral descriptor
interfaces, path parser, resolver, hint builder, help search, and result shaper used by path callers.
Since 2.0 a path reaches only declared members and, below a value without a descriptor, plain data;
a call or an assignment that could not run is an error. Renderer wrappers and editor
facades implement `IAiVisible` with descriptors beside their public members; dynamic pages and
facades enumerate their own children so discovery does not probe side-effecting getters. Namespace
objects that cannot carry a descriptor use the shared instance registry.

The package also provides `dom` and `remote` entry points for UI element wiring and shape-based
hosts. Persephone imports the package's root and `dom` entry points; the internal engine and local
element helper are no longer part of the application.

The package's `$describe` path segment is the structured sibling of `$help`: it follows the same
resolver walk and returns a node descriptor as data (`path`, `kind`, `summary`, `members`, live
`children`, and any optional overview/help/identity/restriction fields). It must be the terminal
segment, is side-effect free, and can describe a restricted node without opening its descendants.
The local renderer root, remote board/page models, and main-side routing all pass this result through
the normal call result; `$help` remains the prose-oriented path for agents.

Three package features keep the hint text short. A member's `help` field holds its long-form text:
`<path>.<member>.$help` and `$describe` return it, member lists never print it. A member `group`
marks lines shared by several kinds; the browser, board and app-window automation members form one
group in `browser-automation-members.ts`, printed once per MCP session and named by one line on
every later kind that carries it (the per-session `seenKinds` set holds the group keys, so no extra
state crosses the renderer/main boundary). Listed live children are capped in hints and `$help`
with a "+N more" line, and a node's `childrenMore` text points to its list method; `$describe`
stays complete. How to write the text itself is in
[standards/ai-vision-descriptors.md](../standards/ai-vision-descriptors.md).

For a page with a primary content pipe, `pages[pageId].pipe` is an AiVision node. MCP path calls
and `$describe` expose its read-only `stages` and `summary` properties; stage entries identify the
provider or transformer and its current status snapshot. The MCP projection is observational only
and does not expose pipe operations or `onStatusChange`.

The renderer owns one AiVision event log per window in
`/src/renderer/scripting/ai-vision/event-log.ts`. The root `events` node is described by
`/src/renderer/scripting/ai-vision/namespaces/events.ts`; it reads retained events and waits using
the MCP call's cursor. Each forwarded `call` result is formatted against a cursor owned by the
main-process MCP server instance: it carries the newest three unseen entries and a count for older
unseen entries, then advances that session/window cursor. `recent()` reads newest-first history,
`since(seq)` reads the retained sequence range, and `wait(timeoutMs?)` waits for a newer entry with
a 50-second default and a 110-second maximum. Blocking renderer paths use a 125-second bridge
timeout, preserving the invariant renderer bound < bridge timeout < client timeout; a restarted
renderer clamps an old cursor back to the new log's sequence space.

The Board `persephone.call("events.wait")` bridge returns the resolver's plain value, so it cannot
use the MCP result envelope to advance a cursor. The host keeps a separate cursor for each board
frame: its first wait starts at the event log's current tail (use `events.recent()` or
`events.since(seq)` to read history), and a wait that returns an event advances that frame to the
event's sequence. Other frames keep independent cursors.

The renderer producers currently record `shape-changed`, `board-reloaded`, `navigated`,
`page-activated`, `dialog-answered`, `remote-notify`, `alert-raised`, `guide-button`, and
`popup-opened` / `popup-closed` (from `BrowserPopupModel`, only for browser pages the agent may
access; the text carries the pop-up ID but never its URL).
The alert watcher subscribes to the renderer alert model during app bootstrap and forwards only
new `error` and `warning` toasts; routine `info` and `success` notifications stay out of the event
feed. Page activation is
installed with the native renderer mount lifecycle by
`/src/renderer/scripting/ai-vision/page-activation.ts`; it observes the page model's `onShow`
channel, prunes closed page ids, and reports a switch only when the old or new page was addressed
by the agent. Synchronous activation requested by the agent is suppressed, while the subscription
and its attention state are reset when the renderer mount is disposed. The event points at the
previous page and tells callers to reactivate it before geometry-dependent reads.

The `ui.guide` node is implemented by
`/src/renderer/scripting/ai-vision/namespaces/ui-guide.ts` and provided by the UI namespace in
`/src/renderer/scripting/ai-vision/namespaces/ui.ts`; it draws a curated control highlight and
waits for the user's button choice. Its target can be a curated shell name, a CSS selector, or a
bare `data-name`, so controls owned by a page or settings node can be guided after reading that
node's live `elements` declarations.

### Remote AiVision trees

Remote object models are mounted only at `pages[i].editor.app`. A board's main frame publishes a
serializable shape through `persephone.aiVision.expose(root)`; `BoardAiVisionChannel` owns the shape,
transport registration, and request routing to the owning frame. `BoardEditorFacade` builds the
host-side proxy only after the board is trusted and registered. Board element declarations are
answered inside their owning frame, and a declaration with a secondary-view `view` causes that
frame to be mounted before the request is sent. Secondary frames do not publish separate roots.

The board registration has an explicit lifecycle. The initial `expose()` and any new remote after a
reload or second `expose()` arrive as `BoardAiVisionRegistrationMsg.reason: "register"`; the same
remote's `remote.refresh()` arrives as `reason: "refresh"`. The host stores two generations: `token`
changes for every registration and is the proxy-cache/shape-generation key, while `incarnation`
changes only for a new remote and validates requests that are already in flight. Consequently a
refresh rebuilds `pages[i].editor.app` from the new shape, records a `shape-changed` event, and does
not reject a request using the same live remote; a reload or replacement rejects it and the caller
must read `.app` again. A trusted board's `remote.notify(text)` records a rate-limited
`remote-notify` event with board attribution; it is separate from the board's user-facing toast.

A browser page may publish the same package remote through `window.__aiVision`. After a completed
cross-document load, `BrowserPageRemote` probes only pages allowed by the existing private-page
gate and caches a shape by browser tab and document generation. `BrowserEditorFacade` exposes it as
`.app` when present; navigation, reload, tab switching, closing, and disposal invalidate the cached
binding. Page-authored nodes are labelled with a `page:` kind prefix and an origin note, and remain
confined to `.app` rather than the page or application overview.

For participating browser pages, the CDP service installs the AiVision binding only for the
access-gated browser probe. `/src/main/cdp/cdp-service.ts` filters `Runtime.bindingCalled` to the
AiVision binding before the signal enters the existing browser event route. The binding makes a
page's `refresh()` visible; lazy version revalidation remains the correctness check before each
remote request.

The Board and browser facade transports use the same timeout precedence: per-call `timeoutMs`, the
remote method's declared `timeoutMs`, the session-only `boards.callTimeoutMs`, then the 30-second
built-in fallback. The shared helper in `/src/shared/ai-vision-timeout.ts` resolves the level, while
the host emits the timeout error with the full agent path. The `boards.callTimeoutMs` setting is in
renderer memory and also bounds browser-page `.app` calls; it is not persisted.

The MCP `call` tool has a separate main-to-renderer IPC deadline. For paths into
`pages[i].editor.app`, main gives the renderer the per-call `timeoutMs` plus five seconds, or 125
seconds when the caller omits it. This leaves time for the renderer's policy to honor a method's
declared timeout, the session setting, or its 30-second fallback and return its own result. Other
forwarded calls continue to use the renderer bridge's 30-second default (with existing longer
deadlines for blocking calls and automation waits).

The deadline for automation waits comes from `classifyCall` in `src/shared/ai-vision-call-policy.ts`, the one owner
of forwarded-call member facts. Wait members (`waitFor`, `waitForSelector`, `waitForNavigation`, `waitForURL`,
`waitForResponse`, `waitForDownload`, `navigateAndWait`, `back`, `forward`, `reload`, `wait` and the Playwright
aliases) declare `wait: callWaitPolicy("<member>")` on their descriptor rows; the policy reads the requested wait from
the call arguments for every page spelling (`page`, `pages[i]`, `pages.activePage`, a call written in the path) and
`window.screen`, and the bridge allows that wait plus five seconds, never less than the 30-second default and at most
600 seconds. The same classifier decides whether the renderer waits for startup restore before resolving a path
(`call-command.ts`). `toAgentMember` strips the policy fields so `$describe` output is unchanged.

`CALL_PATH_POLICY` in the same file holds facts about full paths from the renderer root: `ownsPendingState`
(`script.execute`, `script.result` answer "pending" themselves and skip the generic race) and fixed bridge windows
for members that block until the user or an event answers (`events.wait`, `ui.guide.step`, `ui.guide.end`).

Every `call` result also carries a structured `_meta` next to its text blocks, so a client never has to parse the
prose. `buildCallMeta` (`src/main/mcp/tools/call-result-meta.ts`) writes `persephone/blocks` (the role of each content
block), `persephone/resultType`, and, when they apply, `persephone/pending`, `persephone/attention` (text plus items
stamped with their window index by `fillWindowIndex`; native attention is merged by `mergeAttention`),
`persephone/truncated` and `persephone/error` (the error code). The key names, wire types and the validated reader
`readCallMeta` live in `src/shared/mcp-result-type.ts`; the test runner reads them through it and keeps the prose parse
only as a fallback for apps that send no `_meta`. The request log and the runner redact sensitive members
(storage, clipboard, init-script source) through the one classifier in `ai-vision-call-policy.ts`.

Positional arguments for shared call-surface operations are checked by the package's
process-neutral `argument-validation` module. It reports the rejected value and runtime type, validates required
and optional parameters, numeric bounds, and live choices, and supplies a copy-paste usage example.
Array choice rules validate both the array itself and each element before a mutation is delegated.
Domain-specific validators remain at boundaries where they carry richer local invariants; they are
not replaced merely to make all validation implementations share a module.

Descriptors may provide computed members through `provide(name)` when the advertised value is not
a property on the target object. They may also declare curated screen controls separately from
the live value: `elements` is indexed by help search, while the shared element helper supplies
live `visible` state and the `highlight(name, message?)` action. An element declaration may also
carry an optional free-text `where` phrase. The phrase is included in the resolved `elements`
value and in matching `helpSearch` hits, so an agent can discover both the purpose and the screen
region from either path. `provide` is descriptor-owned:
the resolver asks it for the named member before reading `target[name]`, so a descriptor can expose
these computed controls without threading renderer runtime state through every `resolveCall`
caller. A script does not go through `provide`: a member that scripts have is a real getter or
method, and `provide` keeps only agent-only values (checked by `describe-tables-check.mjs`). Visibility is measured from the renderer DOM; declarations do not attempt to infer an
exhaustive element inventory. `highlight` delegates to the existing overlay and resolves once the
overlay is drawn; the user dismisses it afterward.

The `guides` root is backed by the shared guide index in `/src/shared/guides/`. A page read through
`guides.<path>` returns Markdown with valid front matter removed; `guides.<path>.layout` returns
the body of its `## Layout` section or an explicit no-schema message. `guides.search()` searches
titles, summaries, headings, table rows, and body text independently of descriptor help search.
It splits identifiers such as `helpSearch` into searchable words, matches word prefixes, ignores
common query filler when substantive words are present, and ranks hits that cover more query words
first. Equal-coverage hits prefer titles/summaries/headings/table rows/body by match type, then
built-in guides over installed-board guides. Guide front matter accepts `title`,
`audience`, `summary`, optional `screen`, and either one `editorId` or a list of editor IDs. The
editor mapping is used by the active-page guide entry points, while `screen` remains page metadata.
The `board` editorId token lets an installed-board guide claim its own board for F1; it is excluded
from duplicate-editorId diagnostics because the token intentionally appears in multiple boards.
Trusted installed boards that declare a safe `guides` folder are mounted under
`guides.installed-boards.<board-id>`; each mount is contained within that board's folder and is
resolved dynamically so trust, installation, and removal are reflected without an app restart.

The renderer root includes live transient-surface nodes: `dialogs` adapts the registered dialog
view entries by `viewId`, exposing safe fields plus `click(button)` and `cancel()`, while
`menus[0]` adapts the currently open application popup and its nested items with `click(label)`
and `close()`. The password dialog adapter deliberately exposes no value. The renderer `call`
entry collects these surfaces before returning and races a newly opened blocking dialog, returning
an `ICallResult` with `pending: true`, `attention` and `runId` (read with `script.result`) while the underlying action remains in
progress; a subsequent call answers the live `dialogs[i]` node. Main merges tracked native-dialog
attention into forwarded renderer results and turns only the typed renderer-RPC timeout error
into a pending result while a native dialog is still active. Native dialogs are never driven by
AiVision: asynchronous file/folder/message-box calls are reported per window, while synchronous
native calls block main's event loop and cannot be reported in real time. `app.call()` and the
Board `persephone.call()` bridge keep their plain-value contracts and do not carry this MCP result
envelope.

For renderer routes, the MCP `call` tool builds a fresh `ScriptContext` and resolves paths through
`AiRoot`; the main process separately resolves process-owned `windows`, `main` and `guides` paths
before forwarding renderer paths. The renderer root lists those three names only so the overview
is complete. `AppWrapper.call(path, options?)` uses the same resolver and renderer descriptors but
is rooted in the current script's page context, with hints disabled and JSON-safe results; it does
not route `main.*`, `windows[i]` or `guides`.
The Board `persephone.call()` surface is similarly page-scoped to the Board's hosting page, checks
trust for every request, and returns only shaped values. Before forwarding, the main-process board
RPC routes the path (`src/main/board-host/rpc/main-owned-call.ts`): `guides` paths are answered in
main against a guides-only root, after the same `appScripting` grant check; `main` and `windows`
reject as MCP-only. The main-owned root names, who may reach them (MCP only, or MCP and a board) and how
main routes them (local, or per window) are declared once in `src/shared/ai-vision-main-roots.ts`; the
call router, the board router, the main and board root descriptors, the renderer root hint and
`AppWrapper.call()`'s refusal all read that table. Use the MCP call path for main-process diagnostics or the settings-gated
`main.script.execute(code)` branch.

The MCP call tool keeps its `seenKinds` hint-deduplication set in the MCP server closure, so it is
shared by calls in one session while the renderer remains stateless. With automatic hints, a
descriptor kind's member list is sent once per session; live children and explicitly requested
hints are still handled by the resolver. A call with an omitted or empty path clears that set
before resolving, making the root call an orientation/reset operation after a client-side context
compaction. The root's overview is prose orientation, while its member list comes from the normal
descriptor hint, so it is not duplicated in `AiRoot`'s root overview.

Returned AiVision nodes provide a live canonical identity when one exists, so hints for a newly
created page address `pages["<id>"]` rather than the method that returned it. Identity-less nodes
still expose their children with relative paths. Result shaping applies `maxLength` to top-level
strings and structured arrays/objects; structured truncation keeps complete entries and reports
`shown` and `total` alongside the bounded result.

The renderer root includes `boards` for local board inventory/lifecycle and published-catalog
operations, plus a root-only `tools` namespace for registered Agent Tool search, execution, toolset
inspection, refresh, user-mediated scaffolding, unregistration, and `tools.catalog`. The toolset
catalog searches and refreshes enabled Git sources on demand and exposes confirmation-gated install,
update, uninstall, review, publish, and release operations. `unregisterToolset(root)` accepts
only a root currently listed by `tools.toolsets`, removes its persisted trust, awaits the registry
rebuild, and leaves the folder on disk. Tool results expose environment-variable names, never
values; absent optional fields are omitted during shaping rather than emitted as `undefined`.

### PageCollectionWrapper

Wraps `PagesModel` and mirrors `IPageCollection`. Its `all` projection follows the open
`PageModel` list in tab order, including pages whose `mainEditor` is `null`; all page query methods
return `PageWrapper` instances instead of raw `EditorModel` values. This keeps the scripting page
surface aligned with the visible tab strip. `pages.openFile(path)` accepts files and plain folders;
a plain folder opens an editorless page whose Explorer is rooted there. `pages.openFolder(path)`
validates the directory, opens plain folders through that Explorer-page route, and opens folders
claimed by Git Tree, Mneme, or a board through their Explorer row link. Persephone has no separate
workspace feature, workspace files, workspace settings, or multi-root workspaces: a page with a
project-folder Explorer root is the equivalent workspace, exposed as `page.workspaceFolder` (and
omitted for pages without a local-folder Explorer or for archive browsing). Local absolute
filesystem paths are normalized before they become link data, so Windows paths display with their
canonical separators; URL schemes and archive inner paths keep their own spelling.

## Script Execution

### Script engine

Located in `/src/renderer/scripting/script-engine.ts`.

The stateless `scriptEngine` takes a `ScriptContext` parameter and does not create or own context. `execute(script, context)` runs an already transpiled script. What the script returns is decided by `compileScriptBody()` (`/src/shared/script-compiler.ts`), which the main-process engine (`main-script.ts`) uses too. It parses the code with acorn as the body of an async function and puts `return (` and `)` around exactly the returned value, so no line moves and nothing runs twice. The rules, in order: code that is one expression as a whole (tried when it does not parse as a body or starts with a block) is returned; code with its own `return` is unchanged; the last statement's expression is returned, including the unbraced branches of an `if`; a `{ … }` object that ends the code is returned; anything else (declarations, loops) is unchanged and gives `undefined`. The leaf `script-globals.ts` owns the ordered `SCRIPT_GLOBALS` list and generates `SCRIPT_PREFIX` and `MODULE_CONTEXT_PREFIX`.

The engine also owns script line numbers. Every form is built by one wrapper, which names the source `persephone-script` (`SCRIPT_SOURCE_NAME`) and keeps the script's own lines in place; `SCRIPT_LINE_OFFSET` is the number of lines in front of them in a stack frame, so a change to the wrapper must change the constant. `toScriptError()` in `script-utils.ts` keeps the name and stack of a thrown `Error`, and `convertToText` subtracts the offset. V8 gives a `new Function` syntax error no position, so both engines append the `(line:column)` that the compiler reports, both 1-based.

### Script library

Located in `/src/renderer/scripting/ScriptLibrary.ts`. The `scriptLibrary` singleton owns lazy sucrase loading, `transpileIfNeeded()`, the initially dirty library cache flag, `invalidateLibraryCache()`, and `prepare()`. Top-level runs transpile TypeScript before preparation, then execute through `scriptEngine`. Preparation loads sucrase, registers library extensions when a path exists, and clears the full cache only when dirty and a path exists.

### ScriptRunner (orchestrator)

Located in `/src/renderer/scripting/ScriptRunner.ts`. Composes `scriptLibrary` and `scriptEngine`; it retains context lifecycle, result handling, and run-mode flags.

The runner increments its private active-run count before dynamically importing `ScriptContext`, then disposes the context and schedules that run's decrement after `SCRIPT_REJECTION_GRACE_MS` (1000 ms). `inRejectionWindow` stays true while any run or grace timer is active, preserving overlapping-run behavior. `GlobalEventService` uses this getter to report unhandled rejections; canceled-rejection suppression remains separate.

### `runWithResult(script, page, language?)`

Creates a `ScriptContext`, transpiles and prepares through `scriptLibrary`, executes through
`scriptEngine`, and disposes the context in a shared `finally` path. The required page model supplies the id for grouped output. It converts the result to text and writes it to the grouped page unless
output is suppressed by `preventOutput()` or direct writes to `page.grouped.content`. If output is
suppressed and execution fails, the error is shown in a `TextDialog`.

### `runWithCapture(script, page?, language?)`

Uses the same context creation, library preparation, engine execution, and disposal path for headless
MCP or programmatic execution. It returns a `McpScriptResult` and does not write to a grouped page.

### `convertToText(value)` (utility)

Located in `/src/renderer/scripting/script-utils.ts`. Converts any JS value to displayable `{ text, language }`:

| Return Type | Output | Language |
|-------------|--------|----------|
| `string` | As-is | `"plaintext"` |
| `object`, `array`, `Map`, `Set` | `JSON.stringify` formatted; at every depth a `Map` is an array of pairs, a `Set` an array, a `BigInt` text, a real cycle `[Circular Reference]` (`shared/script-values.ts`) | `"json"` |
| `Error` | `Name: message` + user stack frames as `script:L:C` (renderer-internal frames are filtered) | `"plaintext"` |
| `undefined` | `"undefined"` | `"plaintext"` |
| `Date`, `RegExp` | Appropriate string representation | varies |

## Script Context (ScriptContext)

Located in `/src/renderer/scripting/ScriptContext.ts`.

`ScriptContext` is the context owner — each instance holds `app`, `page`, `customRequire`, `console`, and other context properties. It serves as the `this` object for script execution via `fn.call(context)`. Multiple instances can coexist (e.g., long-lived autoload context + short-lived F5 context).

```typescript
const ctx = new ScriptContext({ page, origin: "user", libraryPath });
// ... execute script via fn.call(ctx) ...
ctx.dispose();  // releases ViewModels, unsubscribes events
```

The constructor:

1. Creates `releaseList` (shared cleanup array)
2. Creates `AppWrapper` (always), `PageWrapper` (if page provided), and `io` namespace (`createIoNamespace()`) — stored as instance properties
3. `origin` is one of `"user"`, `"agent"`, `"autoload"` or `"board"`; only `"agent"` sets `isMcp` (Log View start message, ui facade). The origin is also carried in `IAiCallContext` (`IScriptCallContext` requires it); `isAgentCaller` (`scripting/script-origin.ts`) is true for `"agent"` and `"board"`, and `AppWrapper`/`PageCollectionWrapper` derive `openedByAgent` from `"agent"` only. `this.console` is one object for the life of the context (`createScriptConsole`); with a `consoleLogs` array it also records `log`, `error`, `warn`, `info` calls (see step 6 for forwarding).
   ```typescript
   interface ConsoleLogEntry {
       level: "log" | "error" | "warn" | "info";
       args: string[];
       timestamp: number;
   }
   ```
   `ScriptRunner` passes `{ tipCollector }` as the call context even when the collector is undefined; callers that omit the option retain an undefined call context.
4. Creates `customRequire` — a context-bound require function. Resolves `library/` paths to the library folder. Sets `globalThis.__activeScriptContext__` before calling native `require()` so extension handlers inject the correct context prefix. Always clears the specific module from `require.cache` before loading (always-fresh). If library not linked, throws a descriptive error.
5. Adds `styledText` as an instance property
6. Creates a `ScriptUi` (`script-ui.ts`), whose callable proxy the `ui` getter returns. The first member read or write creates the `UiFacade` (and the Log View page), and from then on the context's `console` is mirrored into that page. It is a prototype getter, not an instance field, so enumerating or serializing the context does not open the Log View.
7. `dispose()` releases all ViewModels and unsubscribes all event subscriptions made through `app.events`. `ui` keeps working in callbacks that run afterwards.

**Context coexistence:** contexts may end in any order. `app`, `page`, `customRequire` and `ui` are all per-instance, so disposing one context changes nothing in another. A module uses the `ui` of the context that compiled it; an autoload module therefore logs through the autoload context's `ui`.

## Grouped Pages & Output Suppression

When a script accesses `page.grouped`:
1. If no grouped page exists, one is automatically created
2. The new page is grouped (side-by-side) with the source page
3. Script return value is written to the grouped page (default behavior)

```javascript
// This automatically creates and groups a new page
page.grouped.content = 'Output here';
page.grouped.language = 'json';
await page.grouped.editorSwitches.switchTo('grid-json');
```

### Output Suppression

By default, `runWithResult` writes the script's return value to the grouped page. This can be suppressed in three ways:

1. **`preventOutput()`** — explicitly called in the script. Use when the script handles its own output (e.g., creates custom pages, shows notifications) or needs no output at all.

2. **`page.grouped.content` write detection** — if the script writes to `page.grouped.content`, the default output is suppressed automatically. This prevents the return value from overwriting script-managed output.

3. **`ui` access** — accessing the `ui` global creates a Log View page grouped with the source page, which sets `groupedContentWritten = true`. The `ui` facade handles its own output.

All three mechanisms set flags on `ScriptOutputFlags` (tracked in `ScriptContext`). The `GroupedPageWrapper` subclass intercepts `content` setter to set the `groupedContentWritten` flag.

When output is suppressed and the script throws an error, the error is displayed via `TextDialog` (a Monaco-based dialog) instead of the grouped page.

## Script Triggers

| Trigger | Location | Language | What Runs |
|---------|----------|----------|-----------|
| F5 (script panel open) | `TextPageKeymap` -> `run-page-script.ts` | Always `"typescript"` | Script panel content |
| F5 (script panel closed, JS/TS file) | `TextPageKeymap` -> `run-page-script.ts` | From editor language | Page content (or selection) |
| Run button (script panel) | `ScriptPanelView.ts` | Always `"typescript"` | Script panel content |
| MCP `script.execute` | `mcp-call-rpc.ts` | Caller-specified (optional) | Script from an MCP call path |
| Autoload (window open) | `AutoloadRunner.ts` | Determined by file extension | Registration scripts from `library/autoload/` |

## Autoload Scripts

Registration scripts in the Script Library's `autoload/` subfolder are loaded automatically when the window opens. They subscribe to application events via `app.events` and persist for the window session.

### Convention

```typescript
// autoload/01-custom-menu.ts
export function register() {
    app.events.fileExplorer.itemContextMenu.subscribe((event) => {
        event.items.push({ label: "Custom Action", onClick: () => { ... } });
    });
}
```

Scripts must export a named `register` function. Files without it are skipped (utility modules). Loading order is alphabetical by filename (prefix with `01-`, `02-` to control order).

### Architecture

```
AutoloadRunner (scripting/)
    │
    ├── autoloadService (api/autoload-service.ts)  ← thin wrapper for lifecycle
    │
    ├── loadScripts()
    │     ├── scan autoload/ once; return if no .ts/.js files
    │     ├── scriptLibrary.prepare()
    │     ├── new ScriptContext({ origin: "autoload", libraryPath })
    │     └── for each .ts/.js in autoload/ (sorted):
    │           ├── context.customRequire(filePath)  ← always-fresh, injects context
    │           └── mod.register()     ← await if async
    │
    ├── markNeedsReload()  ← called by LibraryService on file changes
    │     └── Sets state.needsReload = true (reactive via TOneState)
    │
    └── dispose()  ← ScriptContext.dispose(), unsubscribes all; supersedes a load in progress
```

**Bootstrap:** Deferred in `app.initEvents()` via `setTimeout(1500)` to not block window rendering.

**Reload:** When `LibraryService` detects file changes, it calls `markNeedsReload()`. A yellow refresh button appears in the header (next to zoom indicator). User clicks to reload all scripts (disposes old context, loads fresh).

**Latest load wins:** `dispose()` raises a generation number. A load that started before it (a second reload, or the library being unlinked) stops at its next check, disposes its own context, and changes no state and shows no notification.

**Error handling:** All-or-nothing. If any `register()` throws, all subscriptions from all scripts are unsubscribed, error notification shown.

**State:** `AutoloadRunner.state` is a `TOneState<{ isLoaded, needsReload }>`. The `AutoloadReloadButton` in `MainPageView.ts` subscribes to this state.

## Type Definitions

Script API types are defined in `/src/renderer/api/types/`:

| File | Defines |
|------|---------|
| `index.d.ts` | Global declarations: `app: IApp`, `page: IPage`, `ui: IUiLog`, `styledText()`, `preventOutput()`, `require()` |
| `app.d.ts` | `IApp` — root application interface |
| `page.d.ts` | `IPage`, `IPageInfo` — page/tab interface |
| `pages.d.ts` | `IPageCollection` — pages management |
| `page-panels.d.ts` | `IPagePanel`, `IPagePanels`, and panel child nodes — live page sidebar panel surface, including the Boards panel roots and permitted-state records |
| `archive-editor.d.ts` | `IArchiveEditor` — archive entries and extraction |
| `env-vars-editor.d.ts` | `IEnvVarsEditor` — environment-variable state and actions |
| `folder-view-editor.d.ts` | `IFolderViewEditor` — provider-backed folder navigation |
| `git-tree-editor.d.ts` | `IGitTreeEditor` — Git history, refs, and changes |
| `log-view-editor.d.ts` | `ILogViewEditor` — Log View entries and non-blocking output |
| `window.d.ts` | `IWindow`, `IWindowScreen`, `IMenuBar` — window, global mute inspection/release, Keep Screen Awake state, app-window automation, and Menu Bar controls |
| `common.d.ts` | `IDisposable`, `IEvent`, `Language`, `EditorView` |
| `boards.d.ts` | `IBoards` — `app.boards` board lifecycle + published-catalog operations |
| `board-editor.d.ts` | `IBoardEditor` — board metadata, trust/render state, shared automation, secondary views, and reload |
| `capabilities.d.ts` | `ICapabilities` — built-in content-opening and editing handoffs |
| `board-info-editor.d.ts` | `IBoardInfoEditor` — Board Info install/properties snapshots, Git source lists/status, and confirmation-gated checkout actions |
| `toolset-editor.d.ts` | `IToolsetEditor` — registered toolset state and open/refresh actions |
| `tools.d.ts` | `ITools`, `IToolsets` — root-only Agent Tools call-tree contract (not an `app.tools` property) |
| `tools-hub-editor.d.ts` | `IToolsHubEditor` — Tools & Editors hub tab state |
| `mneme-config-editor.d.ts` | `IMnemeConfigEditor` — Mneme service, root, model, and reindex state/actions |
| `mneme-root-editor.d.ts` | `IMnemeRootEditor` — Mneme root search state and actions |
| `board-vars.d.ts` | `IBoardVars` — `app.boardVars` admin access to the board secrets store (get/set/list per namespace, unrestricted — unlike a board's own sandboxed `persephone.var.*`) |
| `text-editor.d.ts` | `ITextEditor` — Monaco editor operations |
| `grid-editor.d.ts` | `IGridEditor` — grid editor operations |
| `link-editor.d.ts` | `ILinkEditor` — link manager operations |
| `markdown-editor.d.ts` | `IMarkdownEditor` |
| `svg-editor.d.ts` | `ISvgEditor` |
| `html-editor.d.ts` | `IHtmlEditor` |
| `mermaid-editor.d.ts` | `IMermaidEditor` |
| `video-editor.d.ts` | `IVideoEditor` |
| `file-diff-editor.d.ts` | `IFileDiffEditor` |
| `compare.d.ts` | `ICompareMode`, `IComparePair` |
| `browser-editor.d.ts` | `IBrowserEditor` plus browser/board/app-window automation result types |
| `ui.d.ts` | `IUserInterface`, `IAlerts`, `IAlert`, `ITextDialogOptions`, `ITextDialogResult`, `IHighlightOptions`, `IHighlightResult` — dialogs, notifications, alert inspection, and element highlights |
| `ui-log.d.ts` | `IUiLog`, `IUiDialog`, `IUiShow`, `IProgress`, `IGrid`, `IGridColumn`, `IDialogResult`, `IStyledTextBuilder`, `IStyledLogBuilder` — Log View UI facade |

These files serve dual purpose: TypeScript type checking **and** IDE IntelliSense for script authors.

## File Structure

```
/src/renderer/scripting/
├── script-engine.ts             # Top-level script execution and line offset
├── ScriptLibrary.ts             # Sucrase, transpilation, library registration and cache preparation
├── ScriptRunner.ts              # Orchestrator (context lifecycle, result handling)
├── ScriptContext.ts             # Execution scope (context proxy, cleanup)
├── script-ui.ts                 # A context's `ui`: lazy facade, Log View page, console forwarding
├── script-console.ts            # A context's `console`: native, capture, forwarding
├── AutoloadRunner.ts            # Autoload registration scripts from library/autoload/
├── script-utils.ts              # Utilities (convertToText)
├── transpile.ts                 # Script language predicate
├── library-require.ts           # Library require() resolution + .ts/.js extension handlers
├── worker/                      # Background worker execution (app.runAsync)
│   └── WorkerRunner.ts          # Renderer-side: IPC to main, proxy dispatch
└── api-wrapper/                 # Facade layer
    ├── AppWrapper.ts            # Wraps app singleton
    ├── PageWrapper.ts           # Wraps PageModel → IPage; current editor is optional
    ├── PageCollectionWrapper.ts # Wraps PagesModel → IPageCollection
    ├── EditorFacadeBase.ts      # Shared facade identity, attachment, and AiVision behavior
    ├── ElementEditorFacade.ts   # Facade base with real elements / highlight
    ├── editor-facade-registry.ts # Editor ID to facade factory mapping
    ├── register-editor-facades.ts # Registers facade factories before page lookup
    ├── LogEntryHandle.ts        # Shared configurable runtime for rich Log View handles
    ├── TextEditorFacade.ts      # Monaco operations
    ├── GridEditorFacade.ts      # Grid data operations
    ├── LinkEditorFacade.ts      # Link manager operations
    ├── MarkdownEditorFacade.ts  # Markdown preview (read-only)
    ├── AboutEditorFacade.ts     # About guide-browser navigation and elements
    ├── SvgEditorFacade.ts       # SVG preview (read-only)
    ├── HtmlEditorFacade.ts      # HTML preview (read-only)
    ├── MermaidEditorFacade.ts   # Mermaid diagram (read-only + savePngToFile)
    ├── ImageEditorFacade.ts     # Image viewer (bounded read, export, image-edit board, clipboard)
    ├── VideoEditorFacade.ts     # Video/audio playback and media state
    ├── FileDiffEditorFacade.ts  # File Diff revision state
    ├── BrowserEditorFacade.ts   # Browser page operations
    ├── McpInspectorFacade.ts    # MCP Inspector connection & troubleshooting
    ├── BoardEditorFacade.ts     # Board metadata, trust state, panels, and reload
    ├── BoardInfoEditorFacade.ts # Board Info install/properties state and safe actions
    ├── ToolsetEditorFacade.ts   # Registered toolset state and open/refresh actions
    ├── ToolsHubEditorFacade.ts  # Tools & Editors hub tab state
    ├── MnemeConfigEditorFacade.ts # Mneme configuration and service state/actions
    ├── MnemeRootEditorFacade.ts # Mneme root search state/actions
    ├── UiFacade.ts              # Log View UI (logging + dialogs + output)
    └── StyledTextBuilder.ts     # Fluent styled text builder + styledText() factory

/src/renderer/automation/
├── types.ts                     # Narrow operation target interfaces, automationCapabilities
├── CdpSession.ts                # CDP session wrapper
├── selector-execution.ts        # Single host entry for page-side selector candidate execution
├── page-scripts.ts              # resolveCandidates + selectTargets, visibility/frame, describe/identity/hit-test
├── locator-reads.ts              # Strict locator reads and bulk field capture
├── wait-for-function.ts          # Serialized page predicate polling and deadlines
├── context-loss.ts               # Classification of errors caused by a changing page
├── json-value.ts                 # JSON-safe automation value validation
├── input-session.ts             # CDP input session and shared coordinate mapping
├── locator.ts                   # Actionability and locator action resolution
├── action-pipeline.ts           # actOn: wait, move, check, act
├── mouse.ts                     # Locator click, hover, check and uncheck
├── drag.ts                      # Locator and coordinate drag
├── pointer-actions.ts           # Low-level pointer actions, state, and dispatch
├── keyboard.ts                  # Keyboard operations
├── key-chord.ts                 # Key table and key-text parser
├── forms.ts                     # Form controls and file input operations
├── queries.ts                   # Queries, evaluation, and waits
├── page-events.ts               # Readiness, dialogs, console, and page errors
├── navigation.ts                # Navigation and response waits
├── page-state.ts                # Screenshots, viewport, and network state
├── synthetic.ts                 # Explicit synthetic-input compatibility path
└── ref.ts                       # Host-scoped refs and iframe session stores

`/src/renderer/editors/browser/page-model/page-model-refs.ts` converts page-model ref markers to ordinary
CDP-backed automation refs. `/src/site-extension-helpers.ts` owns the page-model runtime helpers and
marker registry; `/src/shared/automation-page-primitives.ts` shares page-side visibility and native
input-value behavior with automation.

/src/renderer/scripting/ai-vision/
├── root.ts                      # Renderer object-model root and root namespaces
├── browser-automation-members.ts # Shared automation members for browser-like hosts
├── page-attention.ts             # Agent-addressed page tracking and activation suppression
├── page-activation.ts            # Mount-scoped active-page observer and event producer
├── namespaces/                  # App namespace descriptors
│   ├── boards.ts                # Local board inventory and published-catalog namespace
│   ├── tools.ts                 # Registered Agent Tools search, execution, toolsets, and unregistration
│   ├── window-screen.ts          # Descriptor for the complete app-window automation host
│   ├── ui.ts                     # UI namespace descriptor and app.ui member projection
│   ├── ui-alerts.ts              # Read/dismiss projection for the renderer alert bar
│   └── index.ts                 # Namespace registration and descriptor wiring
└── page-compare.ts              # pages.compare pair projection and controls

/src/renderer/api/types/
├── index.d.ts                   # Global: app, page, ui
├── app.d.ts                     # IApp
├── page.d.ts                    # IPage, IPageInfo
├── pages.d.ts                   # IPageCollection
├── tools.d.ts                   # Root-only ITools call-tree contract (not app.tools)
├── ui.d.ts                      # IUserInterface, IAlerts, IAlert, ITextDialogOptions, ITextDialogResult, IHighlightOptions, IHighlightResult
├── ui-log.d.ts                  # IUiLog, IUiDialog, IDialogResult
├── common.d.ts                  # IDisposable, IEvent, EditorView, Language
├── text-editor.d.ts             # ITextEditor
├── grid-editor.d.ts             # IGridEditor
├── link-editor.d.ts             # ILinkEditor
├── markdown-editor.d.ts         # IMarkdownEditor
├── svg-editor.d.ts              # ISvgEditor
├── html-editor.d.ts             # IHtmlEditor
├── mermaid-editor.d.ts          # IMermaidEditor
├── video-editor.d.ts             # IVideoEditor
├── file-diff-editor.d.ts         # IFileDiffEditor
├── compare.d.ts                  # ICompareMode, IComparePair
└── browser-editor.d.ts          # IBrowserEditor
```

## Execution Model

`AutoloadRunner.loadScripts()` creates its persistent context with `{ origin: "autoload", libraryPath }`; board calls use `origin: "board"`, MCP execution and `call` use `origin: "agent"`, and F5 uses `origin: "user"`. `page.runScript()` and `TextEditorFacade.runScript()` keep an agent caller's origin (`scriptRunOrigin`) and otherwise run as `"user"`; agent-origin scripts are held to the browser private-page rule (`BrowserAgentGate`, `AutomationSurface.access`, the guarded agent `window.screen`). Only agent contexts set `isMcp`; an optional console log array continues to control capture independently.

Scripts execute inside an `async function` with `fn.call(context)` where `context` is the `ScriptContext` instance. The leaf `script-globals.ts` owns the ordered `SCRIPT_GLOBALS` list and generates both prefixes at module evaluation. `SCRIPT_PREFIX` injects context properties as local `var` declarations reading from `this` (the context). There is no `with(this)` proxy chain — scripts access `globalThis` directly for standard APIs (like `Buffer`, `URL`, `setTimeout`).

Two injection mechanisms exist:
- **Top-level scripts:** `SCRIPT_PREFIX` reads from `this` — `var app=this.app,page=this.page,io=this.io,styledText=this.styledText,preventOutput=this.preventOutput,require=this.customRequire,console=this.console;`
- **Library modules (require'd):** `MODULE_CONTEXT_PREFIX` reads from `globalThis.__activeScriptContext__` — set by `customRequire()` during the synchronous `require()` call; only `require` and `console` have native-global fallbacks

Both produce the same result: `app`, `page`, `io`, `styledText`, `preventOutput`, `require`, and `console` are available as local variables in scripts and modules, as is `ui`, which each wrapper binds one function further out.

- **`require()`** — context-bound `customRequire` on `ScriptContext`. Supports `library/` path resolution. Always clears specific module from cache before loading (always-fresh). Falls back to Node.js native `require` for non-library paths.
- **`ui`** — a local variable bound to the context's `ui` proxy (not on `globalThis`, so a `.js` file outside the script library does not see it). Reading it opens nothing; reading or writing a member creates the Log View page.
- **Context coexistence** — multiple `ScriptContext` instances can coexist. Long-lived autoload context persists while short-lived F5 contexts come and go, ending in any order. Per-instance properties prevent interference.
- **Always-fresh modules** — library modules are reloaded on every `require()` call (cache cleared per-module). Modules cannot share state across script executions. Use `page.data` or `app.settings` for persistent state.
- **Global pollution** — scripts run in sloppy mode. Unqualified assignments (`x = 5` without `var`/`let`/`const`) leak to `globalThis`. Use `let`/`const` to avoid this.

## Background Worker Execution (`app.runAsync`)

Scripts run on the renderer main thread, which means CPU-intensive operations (file scanning, TypeScript program creation, large data processing) freeze the UI. `await ui()` helps with short pauses but can't prevent freezes during CPU-bound loops.

`app.runAsync(fn, data, proxy?)` offloads a function to a background worker thread via the main process:

```
Renderer                    Main Process               Worker Thread
────────                    ────────────               ─────────────
app.runAsync(fn, data, proxy)
  │
  ├─ IPC: WorkerChannel.start ──▶ spawn worker_thread
  │                                  │
  │                                  ├──▶ fn(data, proxy)
  │                                  │      require('fs') ✓
  │                                  │      require('path') ✓
  │                                  │
  │  ◀── WorkerChannel.proxyCall ────┤     await proxy.onProgress(...)
  │  execute callback on renderer    │
  │  ─── WorkerChannel.proxyResult ──┤──▶  continues
  │                                  │
  │  ◀── WorkerChannel.result ───────┘     return result
  │
  resolve promise
```

### Two-parameter design

- **`data`** — Plain serializable data cloned into the worker. Fast local access, no round-trips. Must be structured-clone-compatible (no functions, DOM elements, class instances).
- **`proxy`** — Any object transparently proxied back to the renderer. Every property read, write, or method call round-trips via IPC. Use for callbacks, progress handles, app API references.

### Architecture

The renderer cannot use Node.js `worker_threads` directly (Electron V8 limitation). Instead:

1. **WorkerRunner** (`/src/renderer/scripting/worker/WorkerRunner.ts`) — Renderer side. Sends IPC to main, handles proxy call/set messages, wraps `proxyObj` in `Proxy.revocable()` for safe cleanup.
2. **worker-host** (`/src/main/processes/worker-host.ts`) — Main process. Receives IPC, spawns `worker_threads.Worker` with inline code (eval mode), forwards proxy messages between worker and renderer.
3. **Inline worker code** — Embedded as a string in `worker-host.ts`. Includes Sucrase helpers (`_optionalChain`, `_nullishCoalesce`, etc.) so transpiled functions work correctly, a recursive `Proxy` factory for the proxy parameter, and a message handler.
4. **IPC channels** — Defined in `/src/ipc/worker-channels.ts`. Protocol: `start`, `result`, `error`, `proxyCall`, `proxySet`, `proxyResult`.

### Proxy mechanism

The worker-side proxy is a recursive `Proxy` over a function target:
- **`get`** — returns a new proxy with extended path (supports nested access like `proxy.progress.setLabel`)
- **`then`** — `await proxy.a.b` sends `proxy-call` with `read: true` and resolves to a copy of the value (a function property is an error); the root proxy has no `then`
- **`set`** — sends fire-and-forget `proxy-set` message (no await needed)
- **`apply`** — sends `proxy-call` message, returns a Promise that resolves when the renderer responds

On the renderer side, `WorkerRunner` resolves the path on the real `proxyObj`, executes the method or reads the property, and sends the result back.

### Lifecycle

- Each `runAsync` call spawns a fresh worker thread and terminates it after completion
- A worker that exits without a result (for example `process.exit()`) rejects the call with an error
- Closing or reloading the window that started a worker terminates it
- The proxy object is wrapped in `Proxy.revocable()` — after completion, any access throws `TypeError`
- Worker errors propagate to the renderer as rejected promises

### AppWrapper integration

`AppWrapper.runAsync` uses dynamic `import()` to load `WorkerRunner` on first use (same pattern as `app.fetch`). The worker module is only loaded when a script actually calls `app.runAsync`.

## Security Considerations

Scripts have full Node.js access. This is by design for power users, but means:
- Scripts can access filesystem
- Scripts can make network requests
- Scripts can execute any Node.js code

This is appropriate for a developer tool where the user writes/controls the scripts.

Each MCP transport owns an `AgentTipsRegistry` in main. Forwarded MCP calls opt into a request-scoped renderer collector, including completed `script.execute` runs; ordinary scripts and board calls do not. Private observation metadata crosses IPC only to the owning session and is removed from request logs and MCP output. Pending runs discard their collector. Guide reads suppress the suggestion, and transport close disposes the registry.
