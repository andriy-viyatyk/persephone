# Key files: editor framework

Editor base classes, registry, shared editor views, settings, about and storybook. Design: [editors](../editors.md). [All areas](../key-files.md).

| Purpose | Files |
|---|---|
| About editor and guide browser (fixed page, split version card/contents layout, in-pane guide rendering, navigation, and update-status branches) | `/src/renderer/editors/about/AboutEditor.ts`, `/src/renderer/editors/about/AboutView.ts`, `/src/renderer/editors/about/AboutGuideBrowserView.ts`, `/src/renderer/editors/about/AboutGuidePageView.ts` |
| Optional editor sound-control contract | `/src/renderer/editors/base/audible-editor.ts` |
| Content-host owner slot: host transfer, restore, subscriptions, echo guard, persistence, release and save for text and board editors | `/src/renderer/editors/base/content-host-slot.ts` |
| Editor catalog and source composition (built-in and extension resolution, candidate labels/transitions, switch candidates, and subscriptions) | `/src/renderer/editors/base/editor-catalog.ts` |
| Internal editor IDs and the set of navigation sources that carry board context | `/src/renderer/editors/base/editor-ids.ts` |
| File→editor and folder→editor matcher rules and named tiers; registry query rules define each query's axes, direction, selection and stable tie behavior | `/src/renderer/editors/base/editor-matchers.ts` |
| "Open with" candidates and action for files and editor switches: built-in and board choices, revalidated on selection | `/src/renderer/editors/base/editor-switch-options.ts`, `/src/renderer/ui/link-menus/open-with-editor.ts` |
| Editor switch strategy registry and shared host-transfer, folder-factory and rebuild strategies | `/src/renderer/editors/base/editor-switch-strategies.ts` |
| Editor switch dispatch (catalog candidate selection plus first-match strategy dispatch; reached via dynamic import from `PageModel`) | `/src/renderer/editors/base/editor-switch.ts` |
| Editor traits (content-host, text-selection/navigation, reopen, fragment-navigation, and fresh-empty capabilities) | `/src/renderer/editors/base/editor-traits.ts` |
| Editor base class, including the default page-tab title `displayTitle` | `/src/renderer/editors/base/EditorModel.ts` |
| Editor registry: definitions, lazy modules, ranked matchers, descriptor restore, folder claimants, standalone factories, `isSessionOnly` | `/src/renderer/editors/base/editorRegistry.ts` |
| Shared editor status bar: script toggle, board start and end slots, pipe status, provider badge, encoding label | `/src/renderer/editors/base/EditorStatusBarView.ts` |
| Native editor toolbar view | `/src/renderer/editors/base/EditorToolbarView.ts` |
| Synchronous Git marker probe for folder resolution (enabled setting, `.git`, `HEAD` and `objects` markers) | `/src/renderer/editors/base/folder-markers.ts` |
| Content-host switch with rollback (`transferHostInto`, `restoreOpenedEditor`) and install after a wait (`replaceMainEditor`, `installLoadedEditor`) | `/src/renderer/editors/base/host-transfer.ts` |
| Image-export capability (`exportPng`/`suggestedImageName`; Mermaid/SVG/Image/HTML) | `/src/renderer/editors/base/IImageExport.ts` |
| Page Back/Forward toolbar buttons (reactive destination titles, enabled state, and shared user-action routing) | `/src/renderer/editors/base/PageHistoryButtonsView.ts` |
| Page toolbar native view and editor catalog switch projection (File Explorer, page-history buttons, catalog subscription, toolbar slots, and toolbar/node option parity) | `/src/renderer/editors/base/PageToolbarView.ts` |
| Script panel model (select, save, reload, open in tab) and native view | `/src/renderer/editors/base/script-panel/ScriptPanel.ts`, `/src/renderer/editors/base/script-panel/ScriptPanelView.ts` |
| Native secondary-panel loader (cancellable dynamic import, vanilla panel mount, semantic error host, and explicit retirement cleanup) | `/src/renderer/editors/base/secondary-views/LazySecondaryViewView.ts` |
| Secondary view registry: one panel loader with exact and prefix resolution | `/src/renderer/editors/base/secondary-views/secondary-view-registry.ts` |
| Native sidebar view host (layout/model state and composite panel-key helpers are in `api/pages/`) | `/src/renderer/editors/base/secondary-views/SecondaryViewsView.ts` |
| Native shared sidebar panel header (DOM title/badge/actions adoption, `data-part="header-buttons"` action protection, show-main control, and late `headerHost` reparenting) | `/src/renderer/editors/base/secondary-views/SideBarPanelHeaderView.ts` |
| Pages that the script panel's "Open in new tab" creates (`scriptTabOpeners`) | `/src/renderer/editors/base/script-panel/script-tab-openers.ts` |
| Native text-host chrome (toolbar, focus/key handling, script panel, footer, overlay, and DOM slot projection) | `/src/renderer/editors/base/TextChromeView.ts` |
| Text-editor page shell (retained body and contribution slots composed into host-aware chrome) | `/src/renderer/editors/base/TextEditorPageView.ts`, `/src/renderer/editors/base/text-chrome-contributions.ts` |
| Text-host editor adapter: host lifecycle through `ContentHostSlot`; hooks `adoptHost`, `onHostAttached`, `onHostExtracted`, `untitledName` | `/src/renderer/editors/base/TextHostEditorModel.ts` |
| Text page keys: `Ctrl+S` save and Save As, `F5` script run, `Ctrl+Shift+F` search, `Ctrl+S` in the script panel | `/src/renderer/editors/base/TextPageKeymap.ts` |
| Tree-provider host trait, provider/navigation/reveal state owner, and mounted-tree reveal scheduler | `/src/renderer/editors/base/tree-provider-host.ts` |
| Typed mounted-view registration for model access to view-owned handles | `/src/renderer/editors/base/view-port.ts` |
| Editor construction (text-host attachment, editor-by-id/file/folder creation, Monaco synchronous floor and board editor routing) | `/src/renderer/editors/editor-factory.ts` |
| Editor registration: one `EDITORS` row per editor with a literal `import()`; matchers from `EDITOR_MATCHERS`; row order breaks ties | `/src/renderer/editors/register-editors.ts` |
| Renderer editor switch strategy registration order (base, Board Info, Category, Board) | `/src/renderer/editors/register-switch-strategies.ts` |
| Failed persisted-page restore placeholder and retry/close recovery | `/src/renderer/editors/restore-failed/` |
| Settings page composition and section models | `/src/renderer/editors/settings/` |
| Settings navigation and reusable field views (scroll settling, settings stores, and built-in/board controls) | `/src/renderer/editors/settings/ScrollSpy.ts`, `/src/renderer/editors/settings/fields/` |
| Built-in settings sections and board-declared controls | `/src/renderer/editors/settings/sections/` |
| Settings page sections, one view per section | `/src/renderer/editors/settings/sections/` |
| Catalog Settings section (entry point to the Tools & Editors Repositories tab) | `/src/renderer/editors/settings/sections/CatalogsSection.ts` |
| Clipboard settings section (enable toggle, item cap, and on-disk storage warning) | `/src/renderer/editors/settings/sections/ClipboardSection.ts` |
| Language setting and picker (including completeness and reload-all) | `/src/renderer/editors/settings/sections/LanguageSection.ts` |
| Native settings page composition (shell-owned section descriptors and headers, height-constrained panel stack, fixed two-level Content tree, and lifecycle ownership) | `/src/renderer/editors/settings/SettingsView.ts`, `/src/renderer/editors/settings/settings-catalog.ts`, `/src/renderer/editors/settings/SettingsLayoutModel.ts` |
| Syntax-highlighted code (Monaco colorize) | `/src/renderer/editors/shared/ColorizedCodeView.ts` |
| Page-tab context menu builders (`textFileMenuItems`, `filePathMenuItems`, `openInBrowserMenuItems`) | `/src/renderer/editors/shared/editor-menu-items.ts` |
| Find bar (native input/buttons) | `/src/renderer/editors/shared/FindBarView.ts` |
| Shared image actions and toolbar (PNG copy/save, open/edit actions, and editor-specific failure handling) | `/src/renderer/editors/shared/image-actions.ts`, `/src/renderer/editors/shared/ImageActionsToolbarView.ts` |
| Monaco project diagnostics (page-scoped syntactic and semantic marker lifecycle) | `/src/renderer/editors/shared/monaco-project-diagnostics.ts` |
| Monaco project IntelliSense (file-backed model URIs, shared extra-library loading, change watching and page bindings) | `/src/renderer/editors/shared/monaco-project-intellisense.ts` |
| Monaco host geometry (separate root classes and flex-child width rules for single and diff widgets) | `/src/renderer/editors/shared/MonacoEditorHostView.css`, `/src/renderer/editors/shared/MonacoDiffEditorHostView.css` |
| Monaco widget hosts for single and diff editors: changed-span writes, model ownership, project URIs, deferred disposal | `/src/renderer/editors/shared/MonacoEditorHostView.ts`, `/src/renderer/editors/shared/MonacoDiffEditorHostView.ts` |
| Story prop preparation (single path for managed values, empty enum cleanup, synthetic icon controls, and generated children; shared by the live preview and verification) | `/src/renderer/editors/storybook/story-props.ts` |
| Storybook editor and story contract (native gallery shell, browser, property editor, live preview, and heterogeneous typed story registry) | `/src/renderer/editors/storybook/StorybookEditorView.ts`, `/src/renderer/editors/storybook/storyTypes.ts`, `/src/renderer/editors/storybook/storyRegistry.ts` |
| Editor-specific localized page-tab title formatters | `/src/renderer/editors/tab-title-registry.ts`, `/src/renderer/editors/*/*-tab-title.ts` |
| Shared typed editor IDs and dynamic board-editor ID shape | `/src/shared/editor-ids.ts` |
| "Open in ..." menu items of a URL: OS browser, internal browser, each profile, incognito (`appendLinkOpenMenuItems`) | `/src/renderer/editors/shared/link-open-menu.ts` |
