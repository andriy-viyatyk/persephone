# Theming

- CSS Custom Properties — `color.ts` returns `var()` references, and theme definitions set actual values on `:root`
- Theme-independent design tokens are emitted as `--space-*`, `--gap-*`, `--radius-*`, `--size-*`, and `--font-*`
  variables on `:root`; numeric exports remain available for JavaScript calculations
- Built-in theme definitions live in `src/renderer/theme/themes/` (8 themes: 6 dark and 2 light); named custom
  themes are derived from stored base colors and overrides in `src/renderer/theme/custom-theme.ts`
- The UI kit reads the `--p-*` variables, the same ones that boards get; `src/renderer/theme/p-vars.ts` takes them from the theme.
  So a theme switch needs nothing in the components of the kit
- `themeState` in `src/renderer/theme/theme-state.ts` is the shared `{ id, isDark }` snapshot; Monaco, canvas,
  webview, and other native consumers use `get()` and `subscribe()`
- `resolveColor()` in `src/renderer/theme/themes/index.ts` is the single JavaScript path for resolving a theme color
  to a concrete value; CSS continues to use `var(--color-...)`
- Startup: synchronous theme and custom-theme reads plus an inline `<script>` in `index.html` provide flash-free
  startup. A saved built-in or custom theme is applied immediately; missing or invalid selections fall back to
  Persephone, the default for new settings files. Custom theme files store base colors and overrides, so newly
  introduced color variables are derived when loaded.
- `app.themes` exposes theme discovery, derivation, contrast reporting, forking, preview, persistence, and
  application to scripts and MCP. Boards can use the corresponding `persephone.themes.*` bridge only when their
  manifest grants `themes: true`.

Color rules for code are in [coding-style.md](../standards/coding-style.md).
