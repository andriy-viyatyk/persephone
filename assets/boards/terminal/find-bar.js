// Finds a text in the visible terminal. It looks like the kit's FindBar, which searches only what is in the page as text.
import { el, t, visibleTab } from "./board-context.js";
import { focusTerminal } from "./terminal-tab.js";
import { findColors } from "./theme.js";

/** The search addon counts no further. */
const MAX_COUNT = 1000;

/** The tab whose places are marked. */
let shown = null;

export function connectFindBar() {
  setTitle(el.searchPrev, t("search.previous", { shortcut: "Shift+F3" }));
  setTitle(el.searchNext, t("search.next", { shortcut: "F3" }));
  setTitle(el.searchClose, t("search.close", { shortcut: "Esc" }));
  for (const button of el.search.querySelectorAll("button")) {
    button.addEventListener("mousedown", (event) => event.preventDefault()); // one goes on typing
  }
  el.searchPrev.addEventListener("click", () => find("findPrevious"));
  el.searchNext.addEventListener("click", () => find("findNext"));
  el.searchClose.addEventListener("click", closeFind);
  el.searchInput.addEventListener("input", findTyped);
  el.search.addEventListener("keydown", onKey);
}

function setTitle(button, title) {
  button.title = title;
  button.setAttribute("aria-label", title);
}

export function openFind() {
  const tab = visibleTab();
  if (!tab?.search) return;
  const selected = tab.term.getSelection();
  el.search.hidden = false;
  if (selected && selected.length <= 200 && !selected.includes("\n")) el.searchInput.value = selected;
  el.searchInput.focus();
  el.searchInput.select();
  followTab(tab);
  findTyped();
}

function closeFind() {
  if (el.search.hidden) return;
  el.search.hidden = true;
  followTab(null);
  focusTerminal();
}

/** True for the text that the search itself has selected, which the user did not mean to copy. */
export function isFoundText(text) {
  return !el.search.hidden && text.toLowerCase() === el.searchInput.value.toLowerCase();
}

/** The marks go with the visible tab; the text in the field stays. */
export function followTab(tab) {
  const next = el.search.hidden || !tab?.search ? null : tab;
  if (next === shown) return;
  if (shown?.term) shown.search.clearDecorations();
  shown = next;
  if (next) findTyped();
  else if (!tab) el.search.hidden = true;
}

/** The newest place, where a terminal is read. While a longer text is typed, it stays there. */
function findTyped() {
  find("findPrevious", true);
}

/** After a change of the theme. The search addon takes new colors only when it marks the places anew. */
export function repaintFound() {
  if (!shown) return;
  shown.search.clearDecorations();
  findTyped();
}

function find(method, incremental = false) {
  const query = el.searchInput.value;
  if (!shown) return;
  if (!query) {
    shown.search.clearDecorations();
    shown.term.clearSelection();
    showCount({ resultIndex: -1, resultCount: 0 });
    return;
  }
  shown.search[method](query, { caseSensitive: false, regex: false, incremental, decorations: findColors() });
}

/** The search addon says it after every search, and when the output changes. */
export function showFindResults(tab, results) {
  if (tab === shown) showCount(results);
}

function showCount({ resultIndex, resultCount }) {
  const all = resultCount >= MAX_COUNT ? `${MAX_COUNT}+` : String(resultCount);
  if (!el.searchInput.value) el.searchCount.textContent = "";
  else if (!resultCount) el.searchCount.textContent = t("search.nothingFound");
  else el.searchCount.textContent = resultIndex < 0 ? all : t("search.foundOf", { number: resultIndex + 1, all });
  el.searchPrev.disabled = el.searchNext.disabled = !resultCount;
}

function onKey(event) {
  if (event.isComposing) return;
  const isStep = event.key === "F3" || (event.key === "Enter" && event.target === el.searchInput);
  if (event.key === "Escape") closeFind();
  else if (isStep) find(event.shiftKey ? "findPrevious" : "findNext");
  else return;
  event.preventDefault();
  event.stopPropagation();
}
