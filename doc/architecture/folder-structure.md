# Folder Structure

What each folder holds. Single files are in the [Key Files Index](key-files.md).

## Root

| Folder | Holds |
|---|---|
| `src/` | All application source |
| `assets/` | Files shipped with the app (see below) |
| `boards-assets/` | Catalog of recommended board components and their skins |
| `scripts/` | Dev server, production build, checks and vendor tools |
| `integration-test/` | UI suite wrapper, tests, fixtures and its run profile |
| `qa/` | MCP QA suite by application surface |
| `launcher/` | Rust launchers: named-pipe client and test-runner shim |
| `snip-tool/` | Rust screen snip and clipboard helper |
| `mneme/` | Rust knowledge-base service (`mneme.exe`); its `README.md` is its documentation |
| `patches/` | Dependency patches (`patch-package`) |
| `build/` | Installer resources |
| `doc/` | Developer documentation |
| `ui-kit/` | persephone-ui-kit, a git submodule with its own documentation: the components of the UI ([UI kit](overview.md#ui-kit)) |

## Assets

| Folder | Holds |
|---|---|
| `assets/guides/` | User and agent guides shown in the app (`F1`); `agents/`, `editors/`, `screens/`, `formats/`, `scripting/` |
| `assets/boards/` | Boards shipped in the installer |
| `assets/board-template/`, `assets/demo-board/` | Starter files of a new board; the Demo board |
| `assets/ui-kit/`, `assets/guides/agents/ui-kit/` | Generated from `ui-kit/` at every start and build, not in Git: the kit's files for boards, and its documentation |
| `assets/tool-template/`, `assets/test-suite-template/` | Scaffolds of a new toolset and of a test suite |
| `assets/languages/` | Built-in language packs |
| `assets/script-library/` | Example scripts copied to the user library |
| `assets/editor-types/` | Generated copy of `src/renderer/api/types/`; do not edit |
| `assets/vendor/`, `assets/excalidraw/`, `assets/libarchive/`, `assets/terminal-integration/` | Third-party and integration files |
| `assets/icons/` | Application icons |

## Source

| Folder | Holds |
|---|---|
| `src/main/` | Electron main process: lifecycle, windows, OS services, board host side |
| `src/renderer/` | Framework-free `VanillaView` frontend |
| `src/ipc/` | Cross-process contracts and channels |
| `src/shared/` | Code used by more than one process |
| `src/board-shim/` | The `window.persephone` bridge inside a board frame (`src/board-shim.ts` composes it) |
| `src/preload-webview/` | Guest preload of browser tabs |
| `src/module-service-host/` | Utility process that runs a board's module service |
| `src/node-script-host/` | Utility process for Node-style scripts |
| `src/terminal-host/` | Utility process for terminal sessions |
| `src/test-host/` | UI test and web-app test runner |

### `src/main/`

| Folder | Holds |
|---|---|
| `main/app/` | Startup, service wiring, launch arguments, single instance, updates, app protocols |
| `main/board/` | `board://`, board files, pipes, storage, trust, shortcuts, bundled and published boards |
| `main/board-catalog/` | Board catalog results, checkout and publish policy; builds on `main/catalog/` |
| `main/board-host/` | Board frames, ports, scopes; `rpc/` handles board calls |
| `main/browser/` | Browser service, guests, popups, page guards, private sessions |
| `main/browser-session/` | Board-owned browser sessions and their windows |
| `main/capability/` | Capability registry, router, client, invocations |
| `main/capability-resume/` | Capability work resumed across windows |
| `main/catalog/` | Catalog sources (repositories), and the Git catalog, install, publish and release services of every kind |
| `main/cdp/` | Chrome DevTools Protocol service and features |
| `main/clipboard/` | System clipboard, file clipboard, clipboard history |
| `main/core/` | Bottom layer: paths, constants, small helpers |
| `main/downloads/` | Downloads |
| `main/git/` | Git binary and generic Git plumbing; no board rules |
| `main/ipc/` | Sender guard, renderer RPC, main service channels (endpoint handlers are in `ipc/main/`) |
| `main/mcp/` | MCP HTTP server; `tools/` and `ai-vision/` |
| `main/media/` | Audio, recording, video stream server, media grants, mute |
| `main/module-service/` | Module service supervisor and processes |
| `main/network/` | Tor, proxies, routed protocols, request hooks, network log |
| `main/os/` | Operating system integration: external programs, file watch, trash, drag, sign-in, default browser |
| `main/permissions/` | Site permissions and file system access of web pages |
| `main/processes/` | Commands, workers, search, Mneme and snip sidecars |
| `main/site-extensions/` | Site extension runtime, requests and trust |
| `main/storage/` | Durable JSON stores and data-file rules |
| `main/terminal/` | Terminal service and external terminal launchers |
| `main/test-mode/` | Behavior of owned test instances |
| `main/windows/` | Windows and their state, tray, native dialogs, desktop session, voice typing shortcuts |

### `src/ipc/`, `src/shared/`

| Folder | Holds |
|---|---|
| `ipc/main/` | Main-process endpoint handlers, one file per domain |
| `ipc/renderer/` | Renderer-side client of the endpoints |
| `ipc/contracts/` | Endpoint types, one file per domain |
| `ipc/board-bridge/` | Board bridge message contracts |
| `shared/board/` | Board manifest, permissions, identity and catalog rules |
| `shared/catalog/` | Catalog rules common to all kinds: sources, errors, install records |
| `shared/browser-session/` | Browser session contracts |
| `shared/guides/` | Guide corpus contract and mounted sources |
| `shared/http-command/` | cURL and fetch reader and writer; no Node, no DOM (the REST Client board gets a bundle) |
| `shared/i18n/` | Translation runtime; `en/` is the English catalog |
| `shared/node/` | Node-only helpers |
| `shared/tools/` | Toolset manifest types |

### `src/renderer/`

`src/renderer.ts` is the entry: it boots the app and mounts it.

| Folder | Holds |
|---|---|
| `api/` | Object model behind `app.*`; the service table is `api/app-service-registry.ts` |
| `api/boards/` | Board registry, trust, install, update and host services |
| `api/catalog/` | Catalog sources and their actions, toolset and site-extension lifecycle, catalog mirrors |
| `api/pages/` | Pages model and its collaborators |
| `api/dialogs/` | Dialog models |
| `api/types/` | Script-facing `.d.ts` files (copied to `assets/editor-types/`) |
| `api/board-settings/`, `api/board-vars/`, `api/browser-sessions/` | Board settings, board variables, session clients |
| `api/capabilities/` | Capability client, dispatch and board adapters |
| `api/events/`, `api/internal/` | Event classes; IPC event services |
| `api/mcp/` | Renderer side of MCP calls |
| `api/mneme/` | Mneme client, connection and status |
| `api/module-service/` | Renderer side of board module services: calls, status, service channel ports |
| `api/setup/` | Monaco setup; `monaco-languages/` |
| `api/settings/` | Settings store, schema, file and side effects |
| `api/shell/` | Shell service |
| `api/site-extensions/` | Site extension registry, trust and agent API |
| `api/speech/`, `api/translation/` | Speech and voice typing; text translation |
| `api/theme/` | Themes service, custom and default themes, board theme edit |
| `api/tools/` | User toolsets |
| `api/window/` | App window, its identity, screen, recording and Menu Bar |
| `audio/` | Hidden audio window; `dsp/` |
| `automation/` | Browser-like automation and CDP sessions |
| `components/` | App-coupled views: `RootsTree.ts`, `catalog-publish/`, `file-grid/`, `file-list/`, `file-search/`, `git-tree/`, `icons/`, `page-manager/`, `pipe-status/`, `tree-provider/` |
| `content/` | Content pipeline: links, `providers/`, `transformers/`, `tree-providers/`, `open-actions/` |
| `core/` | `state/`, `events/`, `traits/`, `utils/` |
| `editors/` | All editors, one folder each (see below) |
| `guides/`, `i18n/` | Guide mounts; renderer language startup |
| `scripting/` | Script execution; `api-wrapper/` (facades), `ai-vision/` (`call` nodes), `worker/` |
| `theme/` | Colors, tokens, themes |
| `types/` | Global type declarations |
| `ui/` | Window shell: `app/`, `tabs/`, `sidebar/`, `dialogs/`, `link-menus/`, `voice-typing/` |
| `view/` | What every view is built on: `VanillaView`, keyed lists, slots, pooled rows |
| `controls/` | What Persephone adds to the UI kit: small views, dialog, menu, popover, panel and text helpers, and the `kit-*.ts` files that load the kit |

### `src/renderer/editors/`

`base/` (editor base classes, registry, `secondary-views/`, `script-panel/`), `shared/` (views and menus used by several editors),
`content-host/` (text document host), and one folder per editor:
`about`, `archive`, `board` (with `frame/`, `model/`, `chrome/`), `board-info`, `browser`, `category`, `clipboard`, `compare`,
`env-vars`, `explorer`, `file-diff`, `git-tree`, `grid`, `html`, `image`, `link-editor`, `log-view`, `markdown`, `mcp-inspector`,
`mermaid`, `mneme-config`, `mneme-root`, `monaco`, `restore-failed`, `settings`, `svg`, `tools`, `tools-hub`,
`toolset`, `video`.

`browser/` holds the editor, its state and models at the top, and these folders: `site-extensions/`, `page-model/` (page remote and WebMCP),
`test-run/` (test powers: clock, routes, storage state, clipboard), `translation/`, `views/`, `session/` (board-owned browser sessions).

## When to Create New Folders

| Scenario | Location |
|----------|----------|
| New editor type | `/editors/[name]/` |
| New Object Model interface | `/api/[name].ts`, or in its subsystem folder of `/api/` (`window/`, `theme/`, `settings/`, …), + `/api/types/[name].d.ts` |
| New composed API (multiple files) | `/api/[name]/` subfolder |
| New internal service | `/api/internal/` |
| New file of the browser editor | The subsystem folder in `/editors/browser/`; the editor, its state and models stay at the top |
| New main-process service | `/src/main/<subsystem>/`; no file at the root of `src/main/` |
| New UI component | The UI kit, `controls/` or a feature folder: [where UI code lives](../standards/where-ui-code-lives.md) |
| New persephone-coupled component | `/components/<existing-keep-folder>/` (`icons/`, `page-manager/`, `file-search/`, `file-list/`, `file-grid/`, `tree-provider/`, `git-tree/`, `pipe-status/`, `catalog-publish/`) |
| New utility | `/core/utils/` |
| New scripting facade | `/scripting/api-wrapper/[Name]Facade.ts` |

## Import Conventions

```typescript
// Direct imports preferred — avoid barrel imports that cause circular deps
import { pages } from "../../api/pages";
import { app } from "../../api/app";

// The UI kit by the names of its packages; a package with a kit-*.ts through that file
import { List } from "@persephone-ui/core";
import { AVGrid } from "../../controls/kit-grid";
import { ButtonView } from "../../controls/ButtonView";

// Type-only imports for code splitting (erased at compile time)
import type { BrowserEditor } from "../../editors/browser/BrowserEditor";

// Dynamic imports for editors (preserves code splitting)
const { ArchiveEditorView } = await import("../editors/archive/ArchiveEditorView");
```
