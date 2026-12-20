export const P = window.persephone;
export const state = {
  binding: null,
  tabs: [],
  selected: null,
  width: 40,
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
  newTab: document.querySelector("#new-tab"),
  newTabMenu: document.querySelector("#new-tab-menu"),
  newTabRow: document.querySelector("#new-tab-row"),
  rows: document.querySelector("#tab-rows"),
  panel: document.querySelector("#tab-panel"),
  splitter: document.querySelector("#splitter"),
  terminalArea: document.querySelector("#terminal-area"),
  empty: document.querySelector("#empty"),
  search: document.querySelector("#search"),
  searchInput: document.querySelector("#search-input"),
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

export function applyTranslations() {
  for (const node of document.querySelectorAll("[data-i18n]")) {
    node.textContent = t(node.dataset.i18n);
  }
  for (const node of document.querySelectorAll("[data-i18n-placeholder]")) {
    node.placeholder = t(node.dataset.i18nPlaceholder);
  }
  for (const node of document.querySelectorAll("[data-i18n-aria-label]")) {
    node.setAttribute("aria-label", t(node.dataset.i18nAriaLabel));
  }
  for (const node of document.querySelectorAll("[data-i18n-title]")) {
    node.title = t(node.dataset.i18nTitle);
  }
  document.documentElement.lang = P.locale?.code || "en";
}
