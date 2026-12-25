# Pages Architecture

How pages (tabs) work in persephone. Covers the window bootstrap lifecycle,
page lifecycle, action taxonomy, and internal submodel structure.

**Source code:** [`/src/renderer/api/pages/`](../../src/renderer/api/pages/)
**Type declarations:** [`/src/renderer/api/types/pages.d.ts`](../../src/renderer/api/types/pages.d.ts)

A tab is a `PageModel`; its main editor is replaceable.

| Question | Page |
|---|---|
| How does a window start, close, hide to the tray or quit? | [Startup and shutdown](pages/startup-and-shutdown.md) |
| What does a page hold? Pin sides, close flow, private and routed pages | [Page and editor model](pages/page-model.md) |
| Which submodel does what? Public operations, standalone pages | [Page collection](pages/collection.md) |
| What happens when another file opens in a page? Back and Forward | [Navigation](pages/navigation.md) |
| How does a page move to another window or get duplicated? | [Multiple windows](pages/multi-window.md) |
| Sidebar panels | [Secondary Editor System](secondary-views.md) |
