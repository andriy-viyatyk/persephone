import { P, report, state, t } from "./board-context.js";

const FONT_OPTIONS = [10, 11, 12, 13, 14, 15, 16, 18, 20, 22, 24];

function clampFont(value) {
  const size = Number(value);
  return Number.isFinite(size) ? Math.max(10, Math.min(24, Math.round(size))) : 14;
}

function applyFontSize(size) {
  state.fontSize = clampFont(size);
  for (const tab of state.tabs) {
    if (!tab.term) continue;
    tab.term.options.fontSize = state.fontSize;
    tab.fitNow?.();
  }
}

function applyFontFamily() {
  const family = String(state.settings.fontFamily || "Cascadia Mono, Consolas, monospace");
  for (const tab of state.tabs) {
    if (!tab.term) continue;
    tab.term.options.fontFamily = family;
    tab.fitNow?.();
  }
}

// A lowercase "f": the font-size menu's toolbar icon (Persephone has no registered font icon).
const FONT_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" '
  + 'stroke-linejoin="round"><path d="M16 4.6C15.4 4.2 14.7 4 14 4C12.3 4 11 5.3 11 7V20"/><path d="M7.5 10H15"/></svg>';

/** The selected font-size choice: "default" until the user picks a size. */
function fontSizeValue() {
  return state.storedFontSize == null ? "default" : String(state.fontSize);
}

function fontSizeItems() {
  const current = fontSizeValue();
  // Menu items have no checked state, so the current choice carries a check mark.
  return [
    { id: "default", label: t("font.default") },
    ...FONT_OPTIONS.map((size) => ({ id: String(size), label: String(size) })),
  ].map((item) => ({ ...item, label: item.id === current ? `✓ ${item.label}` : item.label }));
}

/** The page-toolbar font-size menu: an icon button whose items are the sizes. */
export function fontSizeControl() {
  return { id: "font-size", type: "menu", title: t("font.title"), icon: { svg: FONT_ICON }, items: fontSizeItems() };
}

function updateToolbarValue() {
  if (!state.toolbarReady) return;
  try {
    P.toolbar.update([{ id: "font-size", items: fontSizeItems() }]);
  } catch (error) {
    report(t("error.toolbarUpdate", { detail: error.message }), "error");
  }
}

export async function refreshStoredFontSize() {
  try {
    state.storedFontSize = await P.storage.get("fontSize");
    state.fontSize = state.storedFontSize == null
      ? clampFont(state.settings.fontSize || 14)
      : clampFont(state.storedFontSize);
  } catch {
    state.storedFontSize = null;
    state.fontSize = clampFont(state.settings.fontSize || 14);
  }
  applyFontSize(state.fontSize);
  updateToolbarValue();
}

export async function setToolbarFontSize(value) {
  if (value === "default") {
    await P.storage.delete("fontSize");
    state.storedFontSize = null;
    await refreshStoredFontSize();
    return;
  }
  const size = clampFont(value);
  await P.storage.set("fontSize", size);
  state.storedFontSize = size;
  applyFontSize(size);
  updateToolbarValue();
}

export async function initializeSettings() {
  for (const id of ["fontFamily", "fontSize", "copyOnSelect", "defaultShellId"]) {
    try {
      state.settings[id] = await P.settings.get(id);
    } catch {
      state.settings[id] = undefined;
    }
  }
  await refreshStoredFontSize();
  P.settings.onChange(({ id, value }) => {
    state.settings[id] = value;
    if (id === "fontSize") void refreshStoredFontSize();
    if (id === "fontFamily") applyFontFamily();
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void refreshStoredFontSize();
  });
}
