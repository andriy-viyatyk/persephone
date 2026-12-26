import { P, el, report, state, t } from "./board-context.js";
import { restoredTab } from "./terminal-tab.js";

const STATE_KEY = "terminal-page-v1";
// Tab panel widths, matching Persephone's browser page: it narrows to one icon column, rows lose their titles
// below the compact width (a hover shows the floating tab instead), and their close buttons below the close width.
const PANEL_MIN_WIDTH = 32;
const PANEL_MAX_WIDTH = 520;
const PANEL_COMPACT_WIDTH = 70;
const PANEL_CLOSE_BUTTON_WIDTH = 100;
// A new page opens with the tab panel collapsed to its icon column until the user has resized one.
const PANEL_DEFAULT_WIDTH = 40;
// The last width the user dragged to, in board storage (shared by every Terminal page): a new page opens with it.
const PANEL_WIDTH_STORAGE_KEY = "panelWidth";

function validState(value) {
  if (!value || value.version !== 1 || !Array.isArray(value.tabs) || value.tabs.length > 100) {
    return false;
  }
  if (value.width !== undefined
      && (!Number.isFinite(value.width) || value.width < PANEL_MIN_WIDTH || value.width > PANEL_MAX_WIDTH)) {
    return false;
  }
  return value.tabs.every((tab) => tab
    && typeof tab.id === "string"
    && typeof tab.shellId === "string"
    && typeof tab.title === "string"
    && (tab.sessionId === undefined || typeof tab.sessionId === "string")
    && (tab.cwd === undefined || typeof tab.cwd === "string"));
}

function snapshot() {
  return {
    version: 1,
    binding: state.binding ? { ...state.binding } : null,
    tabs: state.tabs.map((tab) => ({
      id: tab.id,
      shellId: tab.shellId || "",
      title: tab.title || tab.fallbackLabel || "",
      fallbackLabel: tab.fallbackLabel || "",
      sessionId: tab.sessionId || "",
      cwd: tab.cwd || "",
    })),
    selected: state.selected,
    width: state.width,
  };
}

export function savePageState() {
  const serialized = JSON.stringify(snapshot());
  state.writeState = state.writeState
    .catch(() => {})
    .then(() => P.pageState.set(STATE_KEY, serialized))
    .catch((error) => report(t("error.saveState", { detail: error.message }), "error"));
  return state.writeState;
}

export function setPanelWidth(width) {
  state.width = Math.max(PANEL_MIN_WIDTH, Math.min(PANEL_MAX_WIDTH, Math.round(width)));
  document.documentElement.style.setProperty("--panel-width", `${state.width}px`);
  el.panel.classList.toggle("compact", state.width < PANEL_COMPACT_WIDTH);
  el.panel.classList.toggle("no-close", state.width < PANEL_CLOSE_BUTTON_WIDTH);
}

function validWidth(width) {
  return Number.isFinite(width) && width >= PANEL_MIN_WIDTH && width <= PANEL_MAX_WIDTH;
}

/** The width a page without its own saved width opens with: the remembered one, else collapsed. */
async function rememberedPanelWidth() {
  try {
    const stored = await P.storage.get(PANEL_WIDTH_STORAGE_KEY);
    return validWidth(stored) ? stored : PANEL_DEFAULT_WIDTH;
  } catch {
    return PANEL_DEFAULT_WIDTH;
  }
}

/** Saves the current width as the one new pages open with (after a drag or a keyboard resize). */
export function rememberPanelWidth() {
  void P.storage.set(PANEL_WIDTH_STORAGE_KEY, state.width).catch(() => {});
}

export async function restorePageState() {
  setPanelWidth(await rememberedPanelWidth());
  let raw;
  try {
    raw = await P.pageState.get(STATE_KEY);
  } catch {
    return;
  }
  if (!raw) return;

  try {
    const saved = JSON.parse(raw);
    if (!validState(saved)) throw new Error("invalid-shape");
    state.binding = saved.binding && typeof saved.binding.provider === "string"
      ? saved.binding
      : null;
    if (saved.width) setPanelWidth(saved.width);
    state.tabs = saved.tabs.map(restoredTab);
    state.restoredFromSaved = true;
    if (state.tabs.some((tab) => tab.sessionId)) {
      // New tabs wait until the saved sessions are re-attached (released by app.js after resumeSavedTabs).
      state.resumeGate = new Promise((resolve) => { state.resumeRelease = resolve; });
    }
    state.selected = state.tabs.some((tab) => tab.id === saved.selected)
      ? saved.selected
      : state.tabs[0]?.id || null;
  } catch {
    report(t("error.invalidState"), "error");
  }
}
