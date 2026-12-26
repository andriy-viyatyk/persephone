---
title: "Boards — bridge version history: 1.41.0 and older"
audience: agent
summary: "Bridge 1.41.0 and older: trashFile, file watching, folder grants, source context, locale, intents, toolbar, notify, themes, service, icons, settings and clipboard members."
---

# Boards — bridge version history: 1.41.0 and older

Older entries of the [bridge version history](bridge-versions.md), moved here unchanged.

Bridge `1.41.0` adds
`persephone.trashFile(path)`, which moves a file to the OS Recycle Bin. Bridge `1.40.0` adds optional
`singleInstanceMasks` manifest masks to choose which claimed file names route to a singleton board page,
`persephone.source.navigate(href)` to navigate the hosting page to an item in its initial source context,
and `persephone.page.visible` / `persephone.page.onVisibilityChange(callback)` for page-level visibility
(active or grouped beside the active page; independent of window minimization).
Bridge `1.39.0` adds permission-scoped
`persephone.watch()` file and folder change batches. Bridge `1.38.0` adds paged folder listing,
confirmed persistent folder and exact-file grants, `getFileAccess()` for non-prompting access checks,
and session read access to delivered source files. Confirmation dialogs use the manifest name when
available. It also adds `placement: "start"` for toolbar buttons and menus, a clear button on
toolbar inputs, and the page tab mute button (`persephone.page.setMuted()` / `onMuteToggle()`).
Bridge `1.37.0` adds source-panel snapshots as
`persephone.source.initialSourceContext` and `context` on `source.onOpen()` events. The initial
snapshot is restored with the page; runtime snapshots are transient. Bridge `1.36.0` adds registration-time
`persephone.locale.code` and board-pack `persephone.i18n.t()` / `has()`; boards using them must set
`minBridgeVersion: "1.36.0"`. Bridge `1.20.0` delivers requests to each handler
page one at a time in FIFO order, allows up to 32 active and queued requests per handler, and uses
`timeout` as the canonical timeout message from main. Bridge `1.19.0` adds
`persephone.intent.resolve(value, { discardPage: true })` (also available on the request-bound
`request.resolve`) for discarding a page created for a failed request, preserves the handler's exact
value under `result` for board callers, and adds the optional manifest capability field
`alwaysOpensNewPage` to request a fresh handler page for each invocation.
Bridge `1.28.0` adds the `segmented` toolbar control; boards using it set
`minBridgeVersion: "1.28.0"`.
Bridge `1.32.0` lets `readFile()` read the exact currently hosted document path when
`fileSystem: false`; boards using this behavior should set `minBridgeVersion: "1.32.0"`.
Bridge `1.33.0` adds `persephone.notify(message, type, { persistent: true })`, which keeps the toast
on screen until the user closes it. Older apps ignore the option and auto-close the toast, so it is
safe to pass without raising `minBridgeVersion`.
Bridge `1.35.0` adds the `themes` permission and `persephone.themes.*` bridge; a board that uses it
must set `minBridgeVersion: "1.35.0"` and request `themes: true`. The same version renders a toolbar
`button` or `menu` that has a `label` as a text button and accepts `placement: "board-menu"` on a
`menu` to add its items to Persephone's … menu (see the toolbar section).
Bridge `1.21.0` adds optional `representation` to capability discovery and board declarations.
Boards declaring `content.view` must provide one non-empty `representation` per supported format
and set `minBridgeVersion: "1.21.0"`.
Bridge `1.22.0` adds host-managed module-service lifecycle callbacks and structured service error
codes; services using `persephone.service.onRequest()` or `onShutdown()` should set
`minBridgeVersion: "1.22.0"`.
Bridge `1.23.0` uses one extension-to-MIME table for `board://` files and `__pipe` responses;
markdown, CSV, XML, and YAML board text uses UTF-8.
Bridge `1.18.0` adds `persephone.icons.forFiles(names)` for getting Persephone's file icons as
image URLs. Bridge `1.13.0` adds
`persephone.settings.get(id)` and `persephone.settings.onChange(callback)` for read-only access
to settings declared by the board; bridge `1.12.0` added
`persephone.clipboard.writeImage(data)` and `persephone.clipboard.writeText(text)` for native OS
clipboard writes; the preceding `1.11.0` release added transient page-toolbar text. These additions
are backward-compatible with existing boards.
