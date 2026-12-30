import { el, registerAction, report, run, state, t, visibleTab } from "./board-context.js";
import { closeTab, fitTerminal, openDefaultTab, openShellChoice, restartTab } from "./terminal-tab.js";
import { rememberPanelWidth, setPanelWidth } from "./page-state.js";
import { showRestart } from "./toolbar.js";
import { hideLinkHover } from "./link-hover.js";
import { showPopupMenu } from "./popup-menu.js";

// Persephone's close (24-unit box) and chevron-down (16-unit box) icons.
const CLOSE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 7L7 17M7 7L17 17" fill="none" '
  + 'stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
const CHEVRON_SVG = '<svg class="chevron" viewBox="0 0 16 16" aria-hidden="true"><path fill-rule="evenodd" '
  + 'clip-rule="evenodd" d="M3.16272 5.17574C3.37968 4.94142 3.73143 4.94142 3.94839 5.17574L8 9.55147L12.0516 '
  + '5.17574C12.2686 4.94142 12.6203 4.94142 12.8373 5.17574C13.0542 5.41005 13.0542 5.78995 12.8373 6.02426L8.39284 '
  + '10.8243C8.17588 11.0586 7.82412 11.0586 7.60716 10.8243L3.16272 6.02426C2.94576 5.78995 2.94576 5.41005 3.16272 '
  + '5.17574Z" fill="currentColor"/></svg>';
// How long the floating part stays after the pointer leaves it or its row, so the pointer can cross the gap.
const FLOAT_CLOSE_DELAY_MS = 100;

function tabLabel(tab) {
  return `${tab.title || tab.fallbackLabel || t("tab.terminal")}`
    + ((tab.pendingWaits || 0) > 0 || tab.runPending ? ` · ${t("agent.working")}` : "");
}

function createStateDot(tab) {
  const indicator = document.createElement("span");
  indicator.className = `tab-state ${tab.status}`;
  indicator.setAttribute("aria-label", tabStateLabel(tab.status));
  return indicator;
}

function createCloseButton(tab, label) {
  const close = document.createElement("button");
  close.className = "tab-close";
  close.type = "button";
  close.innerHTML = CLOSE_SVG;
  close.title = t("action.close");
  close.setAttribute("aria-label", t("action.closeTab", { title: label }));
  close.addEventListener("click", (event) => {
    event.stopPropagation();
    hideFloat();
    void closeTab(tab.id);
  });
  return close;
}

// The floating part of a compact panel: hovering an icon-only row extends it to the right with the tab's title and
// close button, and hovering the "+" row extends it with the shell chevron. One element serves both.
const floatEl = document.createElement("div");
floatEl.id = "tab-float";
floatEl.hidden = true;
let floatOwner = null;
let floatTabId = null;
let floatTimer = null;
let floatPinned = false;

function isCompact() {
  return el.panel.classList.contains("compact");
}

function cancelFloatClose() {
  clearTimeout(floatTimer);
  floatTimer = null;
}

function scheduleFloatClose() {
  cancelFloatClose();
  if (floatPinned) return;
  floatTimer = setTimeout(hideFloat, FLOAT_CLOSE_DELAY_MS);
}

function hideFloat() {
  cancelFloatClose();
  floatOwner?.classList.remove("float-open");
  floatOwner = null;
  floatTabId = null;
  floatEl.hidden = true;
  floatEl.replaceChildren();
}

function showFloat(anchor, kind, children) {
  cancelFloatClose();
  if (floatOwner !== anchor) floatOwner?.classList.remove("float-open");
  floatOwner = anchor;
  anchor.classList.add("float-open");
  floatEl.className = kind;
  floatEl.replaceChildren(...children);
  const box = anchor.getBoundingClientRect();
  floatEl.style.left = `${box.right}px`;
  floatEl.style.top = `${box.top}px`;
  floatEl.style.height = `${box.height}px`;
  floatEl.hidden = false;
}

/** Keeps the float open while a menu opened from it is, then lets it close unless the pointer is back on it. */
async function withPinnedFloat(showMenu) {
  floatPinned = true;
  try {
    return await showMenu();
  } finally {
    floatPinned = false;
    if (floatOwner && !floatEl.matches(":hover") && !floatOwner.matches(":hover")) scheduleFloatClose();
  }
}

function showTabFloat(row, tab) {
  const title = document.createElement("span");
  title.className = "tab-title";
  title.textContent = tabLabel(tab);
  floatTabId = tab.id;
  showFloat(row, `tab${tab.id === state.selected ? " active" : ""}`,
    [title, createStateDot(tab), createCloseButton(tab, title.textContent)]);
}

function showAddFloat() {
  const menu = document.createElement("button");
  menu.type = "button";
  menu.className = "menu-trigger";
  menu.innerHTML = CHEVRON_SVG;
  menu.title = t("action.otherShells");
  menu.setAttribute("aria-label", t("action.otherShells"));
  // The shell menu is placed under this button once the shells are listed, so the float stays while it is open.
  menu.addEventListener("click", () => void withPinnedFloat(() => openShellChoice(menu)));
  showFloat(el.newTabRow, "add", [menu]);
}

/** Keeps an open tab float on its row after the rows are rebuilt, or drops it when that row is gone. */
function refreshFloat() {
  if (!floatTabId) return;
  const tab = state.tabs.find((item) => item.id === floatTabId);
  const row = tab && isCompact() ? [...el.rows.children].find((item) => item.dataset.id === tab.id) : null;
  if (row) showTabFloat(row, tab);
  else hideFloat();
}

function createRow(tab, index) {
  const row = document.createElement("div");
  row.className = `tab-row${tab.id === state.selected ? " active" : ""}`;
  row.draggable = true;
  row.tabIndex = tab.id === state.selected ? 0 : -1;
  row.setAttribute("role", "option");
  row.setAttribute("aria-selected", String(tab.id === state.selected));
  row.dataset.id = tab.id;

  const icon = document.createElement("span");
  icon.className = "shell-icon";
  icon.setAttribute("aria-hidden", "true");
  icon.textContent = "›_";

  const title = document.createElement("span");
  title.className = "tab-title";
  title.textContent = tabLabel(tab);
  title.title = title.textContent;

  row.append(icon, title, createStateDot(tab), createCloseButton(tab, title.textContent));
  row.addEventListener("click", () => activateTab(tab.id));
  row.addEventListener("keydown", (event) => onRowKey(event, index));
  row.addEventListener("contextmenu", (event) => void openTabMenu(event, tab.id));
  row.addEventListener("mouseenter", () => {
    if (isCompact()) showTabFloat(row, tab);
  });
  row.addEventListener("mouseleave", () => {
    if (floatOwner === row) scheduleFloatClose();
  });
  row.addEventListener("dragstart", (event) => {
    hideFloat();
    event.dataTransfer?.setData("text/plain", tab.id);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
  });
  row.addEventListener("dragover", (event) => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
  });
  row.addEventListener("drop", (event) => {
    event.preventDefault();
    const from = state.tabs.findIndex((item) =>
      item.id === event.dataTransfer?.getData("text/plain"));
    if (from >= 0) reorder(from, index);
  });
  return row;
}

function tabStateLabel(status) {
  if (status === "ended") return t("state.ended");
  if (status === "running") return t("state.running");
  return t("state.starting");
}

export function renderTabs() {
  el.rows.replaceChildren();
  state.tabs.forEach((tab, index) => el.rows.append(createRow(tab, index)));
  el.empty.hidden = !state.binding || state.tabs.length > 0;
  refreshFloat();
  const selected = visibleTab();
  showRestart(selected?.status === "ended");
}

export function renderApp() {
  // A tab switch gives no `leave` for a hovered link.
  hideLinkHover();
  run("renderBinding");
  renderTabs();
  for (const tab of state.tabs) {
    if (tab.host) tab.host.hidden = tab.id !== state.selected;
  }
  const selected = visibleTab();
  if (selected) tabVisible(selected);
}

function tabVisible(tab) {
  requestAnimationFrame(() => fitTerminal(tab));
}

export function activateTab(id) {
  state.selected = id;
  renderApp();
  const tab = visibleTab();
  if (tab) {
    if (!tab.term) {
      run("createRestoredTerminal", tab);
    }
    tabVisible(tab);
    tab.term?.focus();
  }
  void run("savePageState");
}

/** The right-click menu of a tab, with the same three items as a tab of the browser page. */
async function openTabMenu(event, id) {
  event.preventDefault();
  const index = state.tabs.findIndex((tab) => tab.id === id);
  if (index < 0) return;
  const close = await withPinnedFloat(() => showPopupMenu({
    point: { x: event.clientX, y: event.clientY },
    // The rows may have been rebuilt while the menu was open, so the row is looked up again.
    onEscape: () => [...el.rows.children].find((row) => row.dataset.id === id)?.focus(),
    items: [
      { label: t("action.close"), value: () => closeTab(id) },
      { label: t("action.closeOthers"), value: () => closeOtherTabs(id), disabled: state.tabs.length <= 1 },
      { label: t("action.closeBelow"), value: () => closeTabsBelow(id), disabled: index >= state.tabs.length - 1 },
    ],
  }));
  if (!close) return;
  hideFloat();
  await close();
  visibleTab()?.term?.focus();
}

function closeOtherTabs(id) {
  return closeTabsAround(id, state.tabs.filter((tab) => tab.id !== id));
}

function closeTabsBelow(id) {
  return closeTabsAround(id, state.tabs.slice(state.tabs.findIndex((tab) => tab.id === id) + 1));
}

/** Closes `tabs`; when the selected tab is one of them, the tab `keptId` is selected first. */
async function closeTabsAround(keptId, tabs) {
  // The kept tab can be gone by now: an agent may close it while the menu is open.
  if (!state.tabs.some((tab) => tab.id === keptId)) return;
  if (tabs.some((tab) => tab.id === state.selected)) activateTab(keptId);
  for (const tab of tabs) await closeTab(tab.id);
}

function reorder(from, to) {
  if (from === to || from < 0 || to < 0) return;
  const [tab] = state.tabs.splice(from, 1);
  state.tabs.splice(to, 0, tab);
  renderTabs();
  void run("savePageState");
}

function onRowKey(event, index) {
  if (event.ctrlKey && event.key === "ArrowUp" && index > 0) {
    event.preventDefault();
    reorder(index, index - 1);
    el.rows.children[index - 1]?.focus();
  } else if (event.ctrlKey && event.key === "ArrowDown" && index < state.tabs.length - 1) {
    event.preventDefault();
    reorder(index, index + 1);
    el.rows.children[index + 1]?.focus();
  } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const step = event.key === "ArrowDown" ? 1 : -1;
    const next = (index + step + state.tabs.length) % state.tabs.length;
    activateTab(state.tabs[next].id);
    el.rows.children[next]?.focus();
  } else if (event.key === "Delete") {
    event.preventDefault();
    void closeTab(state.tabs[index].id);
  }
}

export function selectRelative(delta) {
  if (!state.tabs.length) return;
  const index = state.tabs.findIndex((tab) => tab.id === state.selected);
  const next = (index + delta + state.tabs.length) % state.tabs.length;
  activateTab(state.tabs[next].id);
}

export function connectTabListEvents() {
  document.body.append(floatEl);
  floatEl.addEventListener("mouseenter", cancelFloatClose);
  floatEl.addEventListener("mouseleave", scheduleFloatClose);
  floatEl.addEventListener("click", () => {
    if (floatTabId) activateTab(floatTabId);
  });
  floatEl.addEventListener("contextmenu", (event) => {
    if (floatTabId) void openTabMenu(event, floatTabId);
  });
  el.panel.addEventListener("scroll", hideFloat, true);
  el.newTabMenu.innerHTML = CHEVRON_SVG;
  el.newTab.addEventListener("click", () => void openDefaultTab());
  el.newTabMenu.addEventListener("click", () => void openShellChoice(el.newTabMenu));
  el.newTabRow.addEventListener("mouseenter", () => {
    if (isCompact() && state.binding) showAddFloat();
  });
  el.newTabRow.addEventListener("mouseleave", () => {
    if (floatOwner === el.newTabRow) scheduleFloatClose();
  });
  document.querySelector(".empty-new").addEventListener("click", () => void openDefaultTab());
  // Restart and Find are Persephone toolbar controls (toolbar.js); their actions arrive through run().
  registerAction("restartSelected", () => void restartTab(visibleTab()));
  registerAction("openSearch", openSearch);
  el.searchPrev.addEventListener("click", () => search("prev"));
  el.searchNext.addEventListener("click", () => search("next"));
  el.searchClose.addEventListener("click", closeSearch);
  el.searchInput.addEventListener("keydown", onSearchKey);
  document.addEventListener("keydown", onBoardKey);
  connectSplitter();
}

function openSearch() {
  el.search.hidden = false;
  el.searchInput.focus();
}

function closeSearch() {
  el.search.hidden = true;
  visibleTab()?.term?.focus();
}

function onSearchKey(event) {
  if (event.key === "Enter") search(event.shiftKey ? "prev" : "next");
  if (event.key === "Escape") closeSearch();
}

function onBoardKey(event) {
  if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "f") {
    event.preventDefault();
    openSearch();
  }
}

function search(direction) {
  const tab = visibleTab();
  if (!tab?.search) return;
  const query = el.searchInput.value;
  if (!query) return;
  const method = direction === "prev" ? "findPrevious" : "findNext";
  tab.search[method](query, { caseSensitive: false, regex: false });
}

function connectSplitter() {
  let drag = null;
  el.splitter.addEventListener("pointerdown", (event) => {
    hideFloat();
    drag = { x: event.clientX, width: state.width };
    el.splitter.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  el.splitter.addEventListener("pointermove", (event) => {
    if (drag) setPanelWidth(drag.width + event.clientX - drag.x);
  });
  el.splitter.addEventListener("pointerup", () => {
    if (!drag) return;
    drag = null;
    rememberPanelWidth();
    void run("savePageState");
  });
  el.splitter.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const direction = event.key === "ArrowRight" ? 12 : -12;
    setPanelWidth(state.width + direction);
    rememberPanelWidth();
    void run("savePageState");
  });
}
