# Key files: UI kit, controls, theme and languages

How persephone-ui-kit is loaded, the views around it, theme, translations and guide mounts. Design: [UI kit](../overview.md#ui-kit), [theming](../theming.md). [All areas](../key-files.md).

Components of the kit itself: `ui-kit/packages/core/docs/index.md`, which lists those of the other packages too.

## Where the kit is loaded

| Purpose | Files |
|---|---|
| The kit's stylesheet in the layer `controls`, loaded once at the start, and Persephone's additions to it | `/src/renderer/controls/kit.css` |
| Loads the kit's tree with several selected rows, find bar, image viewport, minimap, tab list, path and tags fields; stylesheet and texts | `/src/renderer/controls/kit-advanced.ts` |
| Loads the kit's date fields, with stylesheet, texts and locale | `/src/renderer/controls/kit-dates.ts` |
| Loads the kit's data grid (`AVGrid`), with stylesheet and texts | `/src/renderer/controls/kit-grid.ts` |
| Loads the kit's Markdown viewer (`MarkdownViewer`), with stylesheet and texts | `/src/renderer/controls/kit-markdown.ts` |
| Texts of the views in `controls/` (`controlText`), and those that wait for a package of the kit (`laterKitTexts`) | `/src/renderer/controls/control-text.ts` |
| Stops the dev server and the build when the submodule `ui-kit/` is empty | `/scripts/lib/ui-kit-present.mjs` |
| Makes the kit's files for boards and its guides for agents from the submodule (`buildUiKitAssets`) | `/scripts/lib/ui-kit-assets.mjs` |

## Controls

| Purpose | Files |
|---|---|
| What belongs into `view/` and `controls/`, and how their views are written | `/src/renderer/controls/CLAUDE.md` |
| Views for what is only a stylesheet in the kit: buttons | `/src/renderer/controls/ButtonView.ts`, `/src/renderer/controls/IconButtonView.ts`, `/src/renderer/controls/SplitButtonView.ts`, `/src/renderer/controls/toggled-icon-button.ts` |
| Views for what is only a stylesheet in the kit: fields; the input has slots and a formatted rendering, `createInputField` adds a label | `/src/renderer/controls/InputView.ts`, `/src/renderer/controls/input-field.ts`, `/src/renderer/controls/CheckboxView.ts`, `/src/renderer/controls/RadioGroupView.ts`, `/src/renderer/controls/SwitchView.ts` |
| Views for what is only a stylesheet in the kit: signs and states | `/src/renderer/controls/TagView.ts`, `/src/renderer/controls/DotView.ts`, `/src/renderer/controls/SpinnerView.ts`, `/src/renderer/controls/ProgressBarView.ts`, `/src/renderer/controls/NotificationView.ts` |
| Frame of the dialogs on the kit's `Dialog`: body, buttons, first focus, Escape, and Enter only from an input with one line | `/src/renderer/controls/DialogFrameView.ts` |
| The kit's menu with the `MenuItem` and icons of Persephone | `/src/renderer/controls/MenuView.ts` |
| The kit's popover with a view that lives only while it is open | `/src/renderer/controls/PopoverView.ts` |
| Notifications above the page, and the list of the open ones that agents read (`alertsBarModel`) | `/src/renderer/controls/AlertsBar.ts` |
| Cover of the window while something works, its label and Cancel, and `notifyProgress` | `/src/renderer/controls/progressModel.ts` |
| Context menu of a list or tree of the kit (`addListMenu`), and the index of a row after a drop | `/src/renderer/controls/list-rows.ts` |
| Panel elements: layout, distances, borders, surface, scrolling (`createPanelElement`) | `/src/renderer/controls/panel-style.ts` |
| Text elements: size, color, cut off (`createTextElement`) | `/src/renderer/controls/text-style.ts` |
| Focusable help icon with a tooltip | `/src/renderer/controls/HelpIconView.ts` |

## Views

| Purpose | Files |
|---|---|
| View lifecycle and ownership: `VanillaView`, `IOwnedView`, `IMountableView`, `child`, `own`, guarded `bind` / `listen` | `/src/renderer/view/vanilla-view.ts` |
| `data-type` and `data-name` of a component of the kit (`nameElement`); one `data-` attribute set or taken away (`setData`) | `/src/renderer/view/name-element.ts`, `/src/renderer/view/set-data.ts` |
| Keyed DOM reconciliation (keyed records, minimal moves, reusable `clear`, inert `dispose`) | `/src/renderer/view/keyed-list.ts` |
| Content of a slot of a view (`SlotContent`, `fillSlot`); icons by name or as an element (`createIconElement`, `iconElementOf`) | `/src/renderer/view/fill-slot.ts`, `/src/renderer/view/slots.ts` |
| One conditional view in a place: the new one first, then the old one goes | `/src/renderer/view/subtree-swap.ts` |
| Pool of row views over the kit's `RenderGrid`: kept rows, event routing, lifecycle; where a cell stands | `/src/renderer/view/pooled-row-host.ts`, `/src/renderer/view/cell-style.ts` |
| Native attributes and listeners among the props of a view (`NativeProps`), `cssLength` | `/src/renderer/view/dom-props.ts` |
| A press in a web page or board frame as one of the document, so that menus close (`reportFramePress`); focus in a frame drawn behind is ignored | `/src/renderer/view/frame-press.ts` |
| Small helpers: ids of elements, a host without a box of its own, a gate for unchanged inputs | `/src/renderer/view/element-id.ts`, `/src/renderer/view/create-contents-element.ts`, `/src/renderer/view/deps-gate.ts` |

## Theme, icons, languages and guides

| Purpose | Files |
|---|---|
| UI element addressing contract: `data-name` and state attributes, and the shell selector table that MCP UI guides quote | `/doc/architecture/ui-element-contract.md` |
| Renderer board guide mounts (trusted-board discovery and isolated guide roots for About/F1) | `/src/renderer/guides/board-guide-mounts.ts` |
| Monaco widget message localization (explicit supported-language imports; awaited before Monaco modules load) | `/src/renderer/i18n/monaco-nls.ts` |
| Color tokens | `/src/renderer/theme/color.ts` |
| Custom-theme catalog reading and validation (shared sync first-paint and async paths) | `/src/renderer/theme/custom-theme-catalog.ts` |
| Custom theme file schema, validation, palette derivation, built-in forking, and contrast reports | `/src/renderer/theme/custom-theme-types.ts`, `/src/renderer/theme/custom-theme.ts`, `/src/renderer/theme/custom-theme-palette.ts`, `/src/renderer/theme/color-math.ts`, `/src/renderer/theme/theme-color-vars.ts` |
| Native global-style installer (theme-dependent stylesheet and live theme subscription) | `/src/renderer/theme/global-styles.ts` |
| SVG icon registry: names (`IconName`) and the builder of each icon (`createElement`) | `/src/renderer/theme/icon-registry.ts`, `/src/renderer/theme/icons.ts` |
| DOM icon resolvers (file, language and board icon elements) | `/src/renderer/theme/language-icons.ts`, `/src/renderer/components/icons/board-glyph-element.ts` |
| Static application-root geometry (absolute/flex `#root` layout, loaded before shell measurement) | `/src/renderer/theme/root.css` |
| Active theme state (`themeState`: id and dark flag, synchronous get and subscribe) | `/src/renderer/theme/theme-state.ts` |
| Theme definitions | `/src/renderer/theme/themes/` |
| Theme registry, color resolution, preview and initial token installation | `/src/renderer/theme/themes/index.ts` |
| App design-token CSS variables (`APP_TOKEN_VARS`, numeric scale mapper, idempotent `:root` installation) | `/src/renderer/theme/token-vars.ts` |
| Design token values (spacing, sizing, radius, font size, gaps, and heights) | `/src/renderer/theme/tokens.ts` |
| Guide links: `guideUrl`, `guideCallPath`, `persephone-guide://` validation and relative href resolution | `/src/shared/guides/guide-links.ts`, `/src/renderer/editors/markdown/markdown-nav.ts` |
| Shared guide corpus index (search, front matter, tree, and layout extraction) | `/src/shared/guides/index.ts`, `/src/shared/guides/` |
| Mounted guide source (composes the packaged corpus with isolated, dynamically resolved trusted-board guide roots) | `/src/shared/guides/mounted-source.ts` |
| Shared localization runtime (`t()`, English `englishMessage()`, deliberate-English `untranslated()`, pack validation/layering, pseudo-locale, and active locale) | `/src/shared/i18n/` |
| English source messages, one file per area (common, settings, dialogs, shell, editors, menus, API, browser, board, links, Git, the texts of the kit, and others) | `/src/shared/i18n/en/` |
| Renderer guide index (`getGuideIndex`) and the guide source rooted at one folder (app guides, or a board's own) | `/src/renderer/guides/index.ts`, `/src/renderer/guides/guide-source.ts` |
| Colors and fonts that boards and the kit read: the `--p-*` variables and their source (`P_VAR_SOURCES`, `installPVarBridge`) | `/src/renderer/theme/p-vars.ts` |
| Renderer startup locale and language packs, before the first paint; gives the kit and `controls/` their texts | `/src/renderer/i18n/startup.ts` |
| The texts of the kit's packages in the language of the application | `/src/renderer/i18n/kit-texts.ts` |
| Order of the CSS cascade layers: `base`, `controls`, `app`, `editor` | `/src/renderer/theme/style-layers.css` |
| Miniature theme preview and its theme-color mapping | `/src/renderer/controls/ThemePreviewView.ts`, `/src/renderer/api/theme/theme-preview-colors.ts` |
