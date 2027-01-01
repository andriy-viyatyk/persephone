export const P = window.persephone;
export const state = {
  binding: null,
  tabs: [],
  selected: null,
  width: 34,
  providers: [],
  settings: {},
  fontSize: 14,
  storedFontSize: null,
  writeState: Promise.resolve(),
  generation: 0,
  toolbarReady: false,
  restoredFromSaved: false,
  // New tabs wait on this while saved sessions are re-attached, so a tab opened meanwhile is not taken for an orphan.
  resumeGate: Promise.resolve(),
  resumeRelease: null,
};

/** True when the page's bound provider can list and re-attach its sessions (terminal@1 resume). */
export function bindingSupportsResume() {
  const binding = state.binding;
  return Boolean(binding && state.providers.some((item) => item.provider === binding.provider
    && item.handlerKey === binding.handlerKey && item.supportsResume));
}

export const actions = {};

export const el = {
  workspace: document.querySelector("#workspace"),
  panel: document.querySelector("#tab-panel"),
  terminalArea: document.querySelector("#terminal-area"),
  empty: document.querySelector("#empty"),
  emptyNew: document.querySelector("#empty-new"),
  search: document.querySelector("#search"),
  searchInput: document.querySelector("#search-input"),
  searchCount: document.querySelector("#search-count"),
  searchPrev: document.querySelector("#search-prev"),
  searchNext: document.querySelector("#search-next"),
  searchClose: document.querySelector("#search-close"),
};

export function t(key, params) {
  return P.i18n.t(key, params);
}

let statusDeclared = false;

/** Shows the latest notice in Persephone's page footer; an empty message hides it. */
export function report(message, kind = "info") {
  const text = message || "";
  const item = { text, title: text, tone: kind === "error" ? "error" : "muted", hidden: !text };
  try {
    if (statusDeclared) {
      P.statusBar.update("status", item);
    } else {
      P.statusBar.set([{ id: "status", type: "text", ...item }]);
      statusDeclared = true;
    }
  } catch {
    if (text) console[kind === "error" ? "error" : "info"](text);
  }
}

export function run(name, ...args) {
  return actions[name]?.(...args);
}

export function registerAction(name, callback) {
  actions[name] = callback;
}

export function createId() {
  return globalThis.crypto?.randomUUID?.()
    || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function visibleTab() {
  return state.tabs.find((tab) => tab.id === state.selected);
}

export function isCurrent(tab) {
  return state.tabs.includes(tab) && tab.generation > 0;
}
