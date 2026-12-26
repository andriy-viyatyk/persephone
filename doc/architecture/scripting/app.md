# The `app` Object in Scripts

What is on `app`: its members, `app.ui`, `app.capabilities`, `app.boards`, `app.siteExtensions` and `app.proc`.
Board services and browser sessions are in [board-requests.md](board-requests.md).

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
    readonly languages: ILanguages;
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
capability dispatch for `theme.edit` is a separate route. See [`theme.edit`](../platform-capabilities.md#well-known-capability-themeedit)
and the [board authoring guide](../../../assets/guides/agents/boards/bridge.md#the-persephonethemes-bridge).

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

## `app.ui` — Renderer UI service

`app.ui` is the script-facing Object Model projection of renderer-owned dialogs, notifications,
progress, and highlights. Its `alerts` child reads the same renderer-window alert state as the
AiVision `ui.alerts` node: `list()` returns every held toast with its severity, message, creation
time, and current visibility; `count()` filters by severity; and `close()` / `closeAll()` dismiss
alerts and settle the corresponding `app.ui.notify()` promises. Over the agent's `call`, `ui.notify` does not return
that promise but `{ key, runId }` ([Pending calls](agent-call.md#pending-calls)). Alert dismissal is intentionally
explicit because it removes a notification the user may not have read. The implementation is
`/src/renderer/api/ui.ts`; the AiVision projection is in
`/src/renderer/scripting/ai-vision/namespaces/ui-alerts.ts`.

## `app.capabilities` — Unified capability client

`app.capabilities` is the script-facing capability client. The main registry includes platform
providers backed by editor declarations rather than editor-specific imports: `text.open`
opens a text editor; `content.view` selects a built-in representation (`svg`, `html`, `markdown`,
`mermaid`, `grid`, or `log`). `image.edit`, which opens the registered image-edit board for an image
payload, and `diagram.edit`, which converts diagram source for the registered diagram-edit board, come
from board declarations (the bundled Excalidraw board declares both). Trusted
and enabled bundled board declarations are indexed beside those platform handlers.
`providers(id)` and `get(id, options?)` use the unified main index; `list()` and `handlers(id,
filter?)` are synchronous legacy projections. The optional legacy `handlers` filter can match MIME
type or representation. Unified resolution can pin a provider and filter by MIME or
representation; `content.view` is selected by the requested representation.

Every invocation resolves and runs through main's `CapabilityClient` and `CapabilityRouter`;
open methods then dispatch through the typed renderer RPC, while service calls and channels route
through their main-process backends. Board opens use caller-window routing, transient intents,
deadlines, typed failures, cycle checks and teardown settlement. A board handler reuses an open
page for its root or opens one in the caller's window (a link opened by the app's link pipeline may
be sent to another window); routes to that page are FIFO and wait for
frame readiness. A declaration with `alwaysOpensNewPage` always opens a fresh page. See
[Capabilities](../capabilities.md) for routing and lifecycle details.

`app.capabilities.invoke(id, payload, options?)` keeps its legacy script signature and result
projection, but it uses the same main pipeline. When `options.version` and a version suffix in
`id` are both omitted, it honors the eligible `capabilities.preferredProviders` setting and may
select any available major version. A declared `methods.open.timeoutMs` also governs these app
opens. The result projection still adds `pageId` to object results or returns `{ pageId }` for
primitive, array or absent results when a page was opened.

The service is loaded through the same app-service descriptor table as the other `app.*` members.
Its type contract is [`api/types/capabilities.d.ts`](../../../src/renderer/api/types/capabilities.d.ts),
and editor declarations remain the source of truth for which built-in handoffs exist.

## `app.boards` — Local inventory and lifecycle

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
with its existing result projection.

The `boards` AiVision node exposes the same currently known roots as synchronous indexed `[i]`
children for hints and `index()` reads. Those hints perform no disk, manifest, network, or async
loading work; use `boards.list()` for complete cold-start discovery. `searchPublished()`,
`getPublishedVersions()`, and the other published-board operations address the remote catalog and
are separate from local inventory.

## `app.siteExtensions` — Local site-extension authoring

`app.siteExtensions.list()` reports each installed extension's validation, host-conflict, and trust
state. `create(id, options)` scaffolds a manifest and starter script in the configured extensions
folder; it does not grant trust by itself. When the agent built the extension on the user's request,
it can approve execution in the matching browser page's trust bar with
`pages[i].editor.trustSiteExtension()` and tell the user. For downloaded, received, or unknown-origin
extensions, the user decides unless they ask the agent to review the script and trust it for them.
`reload(pageId)` disposes and re-injects the trusted extension in the current browser document,
preserving that page's navigation and form state. `remove(id)` asks the user to confirm before
deleting the extension and revoking its trust (a catalog extension published from this computer
keeps its folder). The `siteExtensions` AiVision node exposes inventory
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
[site-extension request-rules guide](../../../assets/guides/agents/site-extension-request-rules.md).
Rules apply to subsequent requests from matching HTTPS browser tabs, including frame requests but
not the tab's own main document; they do not cover Incognito, Tor, popup windows, or requests without tab attribution. Saved
extensions do not run in Incognito or Tor. An agent may attach a
temporary extension to an agent-accessible private browser page; it remains page-scoped and has no
privileged fetch broker. Its `scriptPath` may name one file, an explicitly ordered list of files, or
a folder whose direct `.js` files are loaded in name order. See
[Site extensions](../browser/site-extensions.md) for source resolution and the
injection, prompt, and remote-model lifecycle.

## `app.proc` — Process Execution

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
