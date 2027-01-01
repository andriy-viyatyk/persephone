# Key Files Index

Which file owns a behavior. Each area page is a table of purpose and path and fits in one read.

**How to search:** pick the area below, or grep `doc/architecture/key-files/` for a word or a path.

**Which area owns a file:** the subject wins over the folder. A file about Git, board trust, catalogs, site extensions or
capabilities is in that area. Otherwise the folder decides.

**Rules for a row:** purpose at most 180 characters; one file has one row on one page; backticked names are in the row's files.
`scripts/docs-check.mjs` checks this.

Related: [folder-structure.md](folder-structure.md) for the folders, [overview.md](overview.md) for the layers.

| Area | Questions it answers | Folders |
|---|---|---|
| [app-api](key-files/app-api.md) | Which `app.*` service is it? Settings, window, dialogs, themes, processes, audio, core utilities | `renderer/api`, `renderer/core`, `renderer/audio` |
| [main-process](key-files/main-process.md) | Startup, windows, tray, native dialogs, IPC endpoints and OS services in main | `main`, `ipc` |
| [shared-build](key-files/shared-build.md) | Cross-process helpers, platform, i18n-free shared rules, preload, build scripts, config, Rust helpers | `shared`, `scripts`, sidecar crates |
| [pages-shell](key-files/pages-shell.md) | Open, close, move and restore pages and tabs; sidebar, tab menu, shell views, icons | `api/pages`, `renderer/ui`, `components/page-manager` |
| [editors-core](key-files/editors-core.md) | How is an editor registered, restored or switched? Shared editor views and menu items, settings, about | `editors/base`, `editors/shared` |
| [editors](key-files/editors.md) | Text (Monaco), grid, Markdown, HTML, image, video, log view, Mneme and other editors | other `editors/*` |
| [content-files](key-files/content-files.md) | Who opens, reads, saves, watches and drafts a file? Pipes, providers, links, content host | `renderer/content`, `editors/content-host` |
| [trees-links](key-files/trees-links.md) | Explorer tree, its context menu items, folder pages, file lists, drag and drop, link editor, archive | `components/tree-provider`, `content/tree-providers` |
| [git](key-files/git.md) | Git panel, tree, diff, working-copy actions, Git binary and plumbing | every Git file |
| [browser-editor](key-files/browser-editor.md) | Browser tab UI, navigation, profiles, bookmarks, translation, guest preload | `editors/browser`, `preload-webview` |
| [browser-main](key-files/browser-main.md) | Guests, popups, site permissions, downloads, Tor, proxies and video in main | `main/browser`, `main/permissions`, `main/downloads`, `main/network` |
| [automation-mcp](key-files/automation-mcp.md) | Locators, clicks, snapshots, CDP, the MCP server and `call` rules | `renderer/automation`, `main/cdp`, `main/mcp` |
| [scripting](key-files/scripting.md) | Script execution, `page` and `app` wrappers, editor facades, `call` nodes, type definitions | `renderer/scripting`, `api/types` |
| [boards-editor](key-files/boards-editor.md) | The board page: frame, toolbar, content host, secondary panels, bundled boards | `editors/board`, `assets/boards` |
| [boards-api](key-files/boards-api.md) | Board registry, open and register, settings, variables, capability pages, user tools, manifest rules | `api/boards`, `shared/board` |
| [boards-host](key-files/boards-host.md) | What does main do for a board? `board://`, frames, ports, module service, node and terminal hosts | `main/board*`, `main/module-service`, `terminal-host` |
| [boards-bridge](key-files/boards-bridge.md) | What is `window.persephone`? Board shim, bridge messages, bridge version | `board-shim`, `ipc/board-bridge` |
| [boards-trust](key-files/boards-trust.md) | Where is the permission check of a board? Trust records, permissions, identity | board trust files |
| [catalogs](key-files/catalogs.md) | List, install, update, publish and release boards, tools and site extensions | catalog folders, `editors/tools-hub` |
| [site-extensions](key-files/site-extensions.md) | Site extension store, trust, injection, fetch and actions | site extension files |
| [capabilities](key-files/capabilities.md) | Capability bus: who provides an intent, routing, permission to use it | capability files |
| [ui-theme](key-files/ui-theme.md) | How the UI kit is loaded, buttons, fields, dialogs, menus, panels, `VanillaView`, colors, themes, translations | `controls`, `view`, `theme`, `i18n` |
| [test-host](key-files/test-host.md) | The UI test runner, test mode and the integration suite | `test-host`, `main/test-mode`, `integration-test` |
