# Secondary Editor System

How sidebar panels work in Persephone. Covers registration, lifecycle hooks, navigation survival, rendering, persistence, and how to add new secondary views.

**Source code:** [`PageModel.ts`](../../src/renderer/api/pages/PageModel.ts), [`SecondaryViewsModel.ts`](../../src/renderer/api/pages/SecondaryViewsModel.ts), [`panel-key.ts`](../../src/renderer/api/pages/panel-key.ts), [`EditorModel.ts`](../../src/renderer/editors/base/EditorModel.ts), [`SecondaryViewsView.ts`](../../src/renderer/editors/base/secondary-views/SecondaryViewsView.ts), and the native secondary-view registry.

A sidebar panel is contributed by an editor attached to the page; the sidebar is composed from `page.panelEditors`.

## Which sidebar

| | Page sidebar | Menu Bar |
|---|---|---|
| Belongs to | one page | the window |
| Shows | panels of the page's editors (`secondaryView`) | built-in and user folders |
| Registered in | `secondaryViewRegistry` rows in `editors/register-editors.ts` | `BuiltinFolderId` and `MENU_BAR_BUILTIN_FOLDERS` in `api/window/menu-bar.ts`; a row in `BUILTIN_FOLDER_UI` in `ui/sidebar/menu-bar-folder-ui.ts` |
| Views | `editors/base/secondary-views/` and each editor's folder | `ui/sidebar/` |
| To add one | [adding a panel](secondary-views/adding-a-panel.md) | the three places above |

| Question | Page |
|---|---|
| How does a panel appear, survive navigation, persist and get disposed? | [Mechanism](secondary-views/mechanism.md) |
| How are panels rendered? `PageModel` methods and `page.panels` | [Rendering and API](secondary-views/rendering-and-api.md) |
| Which panels exist? Clipboard, Git Tree, Git Diff | [Existing panels](secondary-views/panels.md) |
| Folder page, sidebar tree providers, tag panel | [Category view](secondary-views/category-view.md) |
| How do I add a panel? | [Adding a panel](secondary-views/adding-a-panel.md) |
