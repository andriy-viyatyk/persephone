# Key files: UIKit, theme and languages

UIKit primitives, theme, translations and guide mounts. Design: [theming](../theming.md). [All areas](../key-files.md).

| Purpose | Files |
|---|---|
| UI element addressing contract: `data-name` and state attributes, and the shell selector table that MCP UI guides quote | `/doc/architecture/ui-element-contract.md` |
| Renderer board guide mounts (trusted-board discovery and isolated guide roots for About/F1) | `/src/renderer/guides/board-guide-mounts.ts` |
| Monaco widget message localization (explicit supported-language imports; awaited before Monaco modules load) | `/src/renderer/i18n/monaco-nls.ts` |
| Renderer startup locale and language-pack loading (before first UI paint; installs localized UIKit defaults) | `/src/renderer/i18n/startup.ts` |
| Color tokens | `/src/renderer/theme/color.ts` |
| Custom-theme catalog reading and validation (shared sync first-paint and async paths) | `/src/renderer/theme/custom-theme-catalog.ts` |
| Custom theme file schema, validation, palette derivation, built-in forking, and contrast reports | `/src/renderer/theme/custom-theme-types.ts`, `/src/renderer/theme/custom-theme.ts`, `/src/renderer/theme/custom-theme-palette.ts`, `/src/renderer/theme/color-math.ts`, `/src/renderer/theme/theme-color-vars.ts` |
| Native global-style installer (theme-dependent stylesheet and live theme subscription) | `/src/renderer/theme/global-styles.ts` |
| SVG icon registry and builder contract (`IconName`, required `createElement`, `createIconElement`, visible invalid-name placeholder, and the `IconName \| Node` slot contract) | `/src/renderer/theme/icon-registry.ts`, `/src/renderer/theme/icons.ts`, `/src/renderer/uikit/shared/slots.ts` |
| DOM icon resolvers (file/language/board icon elements; no renderer `react-dom/server` dependency) | `/src/renderer/theme/language-icons.ts`, `/src/renderer/components/icons/board-glyph-element.ts` |
| Static application-root geometry (absolute/flex `#root` layout, loaded before shell measurement) | `/src/renderer/theme/root.css` |
| Static CSS cascade-layer order | `/src/renderer/theme/style-layers.css` |
| Active theme state (`themeState`: id and dark flag, synchronous get and subscribe) | `/src/renderer/theme/theme-state.ts` |
| Theme definitions | `/src/renderer/theme/themes/` |
| Theme registry, color resolution, preview and initial token installation | `/src/renderer/theme/themes/index.ts` |
| App design-token CSS variables (`APP_TOKEN_VARS`, numeric scale mapper, idempotent `:root` installation) | `/src/renderer/theme/token-vars.ts` |
| UIKit design token values (spacing, sizing, radius, font size, gaps, and heights) | `/src/renderer/theme/tokens.ts` |
| UIKit library | `/src/renderer/uikit/` |
| UIKit authoring rules | `/src/renderer/uikit/CLAUDE.md` |
| av-grid mounting boundary | `/src/renderer/uikit/DataGrid/DataGridView.ts` |
| Grid virtualization engine of the av-grid package: render window, pooled cells, sticky regions, repaint; fixed and measured rows | `/src/renderer/uikit/DataGrid/index.ts` |
| ISO date input view and public prop type (`DateInputView`, `DateInputProps`) | `/src/renderer/uikit/DateInput/DateInputView.ts` |
| Dialog Enter rule (`isDialogSubmitKey`: Enter submits only from a single-line text input) | `/src/renderer/uikit/Dialog/dialog-keys.ts` |
| Dialog frame (title, body, footer buttons, first focus on the cancel button or none, Escape, X, Enter, scrolling body) | `/src/renderer/uikit/Dialog/DialogFrameView.ts` |
| Focusable contextual help icon and tooltip | `/src/renderer/uikit/HelpIcon/HelpIconView.ts` |
| Reusable image viewport (view-owned zoom/pan DOM, transformed overlay and floating slots, refit on resize until zoomed or moved, clipboard copy for Image/SVG/Mermaid previews) | `/src/renderer/uikit/ImageViewport/` |
| Native input view (controlled field projection, residual DOM attributes, and targeted live event-prop updates) | `/src/renderer/uikit/Input/InputView.ts` |
| ListBox plain props model and repaint scope calculation (no component driver) | `/src/renderer/uikit/ListBox/ListBoxModel.ts` |
| Virtualized list view (DOM rows, keyed reconciliation, selection/scroll projection, additive `onItemDoubleClick` row events, residual-prop hygiene, and pooled-row host integration) | `/src/renderer/uikit/ListBox/ListBoxView.ts` |
| Focus-aware list selection look (blurred gray, focused blue, `data-focus-selection`): each owner keeps a scoped copy of the rules | `/src/renderer/uikit/ListBox/ListItem.css`, `/src/renderer/uikit/Tree/Tree.css`, `/src/renderer/uikit/Tree/TreeItem.css`, `/src/renderer/uikit/SelectableRow/SelectableRow.css`, `/src/renderer/ui/sidebar/FolderItem.css` |
| ListBox props including caller-owned selection invalidation signal | `/src/renderer/uikit/ListBox/types.ts` |
| Reusable minimap (view-owned inert source mirror that follows the source's size, model-owned geometry, drag navigation, and viewport indicator) | `/src/renderer/uikit/Minimap/` |
| Multi-list-box selection and filtering model (controlled selected values, local search/active-row state, and trait-aware source mapping) | `/src/renderer/uikit/MultiListBox/MultiListBoxModel.ts` |
| PathInput suggestion field (input model plus suggestion-popover lifecycle; click reopens a closed popover while the field remains focused) | `/src/renderer/uikit/PathInput/PathInputModel.ts`, `/src/renderer/uikit/PathInput/PathInputView.ts` |
| Popover floating view (required mountable native content factory; root residual props and floating lifecycle) | `/src/renderer/uikit/Popover/PopoverView.ts`, `/src/renderer/uikit/Popover/PopoverModel.ts` |
| Select and PathInput own-prop contracts, separated from native root attributes | `/src/renderer/uikit/Select/SelectProps.ts`, `/src/renderer/uikit/PathInput/PathInputProps.ts` |
| Dropdown composite views (`Select` and `MultiSelect`); the shared field (chevron, popover, what opens it, close when the focus leaves) | `/src/renderer/uikit/Select/SelectView.ts`, `/src/renderer/uikit/MultiSelect/MultiSelectView.ts`, `/src/renderer/uikit/shared/dropdown-field.ts` |
| Selectable-row primitive (Rule-7-clean bespoke-row host for the focus-aware selection; `selected`/`active` props) | `/src/renderer/uikit/SelectableRow/SelectableRowView.ts` |
| Shared RenderGrid cell geometry and coordinate attributes | `/src/renderer/uikit/shared/cell-style.ts` |
| Stable repaint/dependency identity gate for fixed-length signatures | `/src/renderer/uikit/shared/deps-gate.ts` |
| DOM prop helpers (`applyRestProps`, `setRestProp`, `setOrRemoveAttr`, `toggleAttr`, `cssLength`, `splitProps`, `CompleteKeys`) | `/src/renderer/uikit/shared/dom-props.ts` |
| Nested native drag enter/leave counter (per-target accounting that prevents descendant transitions from flickering a drop target) | `/src/renderer/uikit/shared/drag-enter-counter.ts` |
| UIKit nested drag-target and hover tracker (enter/leave counts plus a cancellable pending hover callback) | `/src/renderer/uikit/shared/drop-target-tracker.ts` |
| Shared DOM id allocation for generated component elements | `/src/renderer/uikit/shared/element-id.ts` |
| Native slot-content bridge (`SlotContent`; host ownership and superseded cleanup) | `/src/renderer/uikit/shared/fill-slot.ts` |
| Overlay focus owner (`captureFocus`: the stack of open dialogs, menus, popovers and the Menu Bar, who gets the keyboard back and Escape; `restoreFocus` / `isRestoringFocus`) | `/src/renderer/uikit/shared/focus-restore.ts` |
| The open menu of a button (`MenuToggle`: a second press closes it) | `/src/renderer/uikit/Menu/MenuToggle.ts` |
| Keyed DOM reconciliation (duplicate-safe keyed records, cursor-based minimal moves, reusable `clear`, and inert `dispose`) | `/src/renderer/uikit/shared/keyed-list.ts` |
| Shared list filtering (`matchLabel` and parallel item/source filtering) | `/src/renderer/uikit/shared/list-filter.ts` |
| Shared list keyboard navigation (clamp/wrap choice, page movement, enabled-row scan, and empty-active-row rules) | `/src/renderer/uikit/shared/list-navigation.ts` |
| Shared loading/empty/real list shell transitions | `/src/renderer/uikit/shared/list-shell-arms.ts` |
| Shared global overlay host | `/src/renderer/uikit/shared/overlayLayer.ts` |
| Shared pooled-row host (RenderGrid wrapper pool, retained row views, event routing, and lifecycle) | `/src/renderer/uikit/shared/pooled-row-host.ts` |
| Shared repaint input diffing (separate row, global, and local prop keys by identity) | `/src/renderer/uikit/shared/repaint-tracker.ts` |
| Conditional subtree ownership (stable `PropertyKey` keys, replacement-before-disposal, and root detachment) | `/src/renderer/uikit/shared/subtree-swap.ts` |
| UIKit's standalone English defaults and app-supplied text overrides (`uikitText()` / `setUikitText()`) | `/src/renderer/uikit/shared/uikit-text.ts` |
| Vanilla view lifecycle and ownership: `VanillaView`, `IOwnedView`, `IMountableView`, guarded `bind`/`listen`, `ownSubscription`, FIFO cleanup | `/src/renderer/uikit/shared/vanilla-view.ts` |
| Controlled accessible switch primitive (role switch, keyboard activation, checked state, and compact size) | `/src/renderer/uikit/Switch/SwitchView.ts`, `/src/renderer/uikit/Switch/Switch.css` |
| Shared miniature theme preview and theme-color mapping | `/src/renderer/uikit/ThemePreview/ThemePreviewView.ts`, `/src/renderer/api/theme/theme-preview-colors.ts` |
| Native toolbar styling and DOM helpers (toolbar layout, separators, and static toolbar CSS contract) | `/src/renderer/uikit/Toolbar/toolbar-style.ts`, `/src/renderer/uikit/Toolbar/ToolbarView.ts` |
| Tree expansion state: controlled `expanded` map or internal state; `onExpandedChange` (full map) and `onExpandChange` (one row) | `/src/renderer/uikit/Tree/tree-expansion-map.ts`, `/src/renderer/uikit/Tree/types.ts` |
| Tree trait/native-file drag-and-drop interaction (drag state, nested enter/leave handling, and delayed hover expansion) | `/src/renderer/uikit/Tree/TreeDndModel.ts` |
| Tree keyboard interaction (arrow/Home/End/Page/Enter gestures and the transient multi-selection range anchor; selection itself remains controlled by the consumer) | `/src/renderer/uikit/Tree/TreeKeyboardHandler.ts` |
| Tree multi-selection gestures (opt-in `multiSelect`); the Tree stores no selection, it reads `isSelected` and emits `onSelectionChange` | `/src/renderer/uikit/Tree/TreeModel.ts` |
| Virtualized tree view: keyed DOM rows, controlled or local expansion, secondary and trailing slots, lazy tooltip content, repaint signal, DnD, keyboard | `/src/renderer/uikit/Tree/TreeView.ts` |
| Guide links: `guideUrl`, `guideCallPath`, `persephone-guide://` validation and relative href resolution | `/src/shared/guides/guide-links.ts`, `/src/renderer/editors/markdown/markdown-nav.ts` |
| Shared guide corpus index (search, front matter, tree, and layout extraction) | `/src/shared/guides/index.ts`, `/src/shared/guides/` |
| Mounted guide source (composes the packaged corpus with isolated, dynamically resolved trusted-board guide roots) | `/src/shared/guides/mounted-source.ts` |
| Shared localization runtime (`t()`, English `englishMessage()`, deliberate-English `untranslated()`, pack validation/layering, pseudo-locale, and active locale) | `/src/shared/i18n/` |
| English source-message catalog areas (common, settings, dialogs, shell, editors, menus, API, browser, board, Explorer, links, Git, Mneme, About, tools, UIKit, and Log View) | `/src/shared/i18n/en/` |
| Renderer guide index (`getGuideIndex`) and the guide source rooted at one folder (app guides, or a board's own) | `/src/renderer/guides/index.ts`, `/src/renderer/guides/guide-source.ts` |
