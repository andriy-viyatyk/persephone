// The panel with the tabs of the page, like the one of Persephone's browser page, and what is done with them.
import { Splitter } from "./lib/ui-kit/core.js";
import { TabList } from "./lib/ui-kit/advanced.js";
import { el, report, run, state, t, visibleTab } from "./board-context.js";
import { closeTab, fitTerminal, focusTerminal, restartTab } from "./terminal-tab.js";
import {
  PANEL_DEFAULT_WIDTH,
  PANEL_MAX_WIDTH,
  PANEL_MIN_WIDTH,
  rememberPanelWidth,
  setPanelWidth,
} from "./page-state.js";
import { followTab } from "./find-bar.js";
import { hasShellChoice, openDefaultTab, shellMenuItems, watchShells } from "./shells.js";
import { showRestart } from "./toolbar.js";
import { hideLinkHover } from "./link-hover.js";

/** So much is always left for the terminal, in pixels. */
const TERMINAL_MIN_WIDTH = 160;

let list = null;

/** Needs the saved width, so it comes after the page state. */
export function connectTabPanel() {
  list = new TabList({
    label: t("panel.terminals"),
    addLabel: t("action.newTerminal"),
    onChange: (id) => activateTab(id),
    onCloseItem: ({ value }) => void closeTab(value),
    onMove: (items) => reorder(items.map((item) => item.value)),
    menu: (item) => (item ? tabMenuItems(item.value) : []),
  });
  list.root.dataset.name = "terminal-tabs";
  el.panel.append(list.mount());
  connectFocus();

  const splitter = new Splitter({
    label: t("panel.resize"),
    size: state.width,
    defaultSize: PANEL_DEFAULT_WIDTH,
    min: PANEL_MIN_WIDTH,
    max: PANEL_MAX_WIDTH,
    minOther: TERMINAL_MIN_WIDTH,
    onChange: (size) => {
      setPanelWidth(size);
      rememberPanelWidth();
      void run("savePageState");
    },
  });
  splitter.root.dataset.name = "terminal-tabs-splitter";
  splitter.root.addEventListener("lostpointercapture", focusTerminal);
  el.panel.style.flex = `0 0 ${state.width}px`; // until the splitter is seen
  el.panel.hidden = false;
  el.panel.after(splitter.mount());

  watchShells(() => {
    shellItems = () => shellMenuItems(); // another function, so that an open menu is drawn again
    showAddRow();
  });
  el.emptyNew.addEventListener("click", () => void openFromButton());
}

/** After the mouse the keyboard is in the terminal again. Who goes through the tabs with the keyboard stays there. */
function connectFocus() {
  const { root } = list;
  root.addEventListener("click", ({ target }) => {
    // The button for a new tab keeps it until the new terminal takes it: what is typed is not for the old one.
    if (!target.closest('[data-name^="add-tab"]')) focusTerminal();
  });
  root.addEventListener("dragend", focusTerminal);
}

async function openFromButton() {
  if (!await openDefaultTab()) focusTerminal();
}

const addTab = () => void openFromButton();
let shellItems = shellMenuItems;

/**
 * The line below the tabs. Its arrow is there when the provider has more than one shell. Each render calls this, so the
 * functions stay the same: with new ones the list would put the line in again, and it would lose the focus and what it shows.
 */
export function showAddRow() {
  list?.update({
    onAdd: state.binding ? addTab : undefined,
    addItems: state.binding && hasShellChoice() ? shellItems : undefined,
  });
}

// What is seen

function toItem(tab) {
  const isWorking = (tab.pendingWaits || 0) > 0 || tab.runPending;
  const title = tab.title || tab.fallbackLabel || t("tab.terminal");
  return {
    value: tab.id,
    name: tab.id,
    label: isWorking ? `${title} · ${t("agent.working")}` : title,
    icon: "terminal",
    loading: tab.status === "starting",
    ...stateDot(tab, isWorking),
  };
}

/** A terminal that runs has none, so the others are seen. */
function stateDot(tab, isWorking) {
  if (tab.status === "ended") return { dot: tab.failed ? "danger" : "warning", dotLabel: t("state.ended") };
  return isWorking ? { dot: "info", dotLabel: t("agent.working") } : {};
}

export function renderTabs() {
  list?.update({ items: state.tabs.map(toItem), value: state.selected });
  el.empty.hidden = !state.binding || state.tabs.length > 0;
  showRestart(visibleTab()?.status === "ended");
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
  followTab(selected);
}

function tabVisible(tab) {
  requestAnimationFrame(() => fitTerminal(tab));
}

// What is done with the tabs

export function activateTab(id) {
  state.selected = id;
  const tab = visibleTab();
  if (tab && !tab.term) run("createRestoredTerminal", tab);
  renderApp();
  focusTerminal();
  void run("savePageState");
}

export function selectRelative(delta) {
  if (!state.tabs.length) return;
  const index = state.tabs.findIndex((tab) => tab.id === state.selected);
  const next = (index + delta + state.tabs.length) % state.tabs.length;
  activateTab(state.tabs[next].id);
}

export async function restartSelected() {
  await restartTab(visibleTab());
  focusTerminal();
}

/** The same three items as a tab of the browser page. */
function tabMenuItems(id) {
  const index = state.tabs.findIndex((tab) => tab.id === id);
  const choose = (close) => () => void close(id).then(focusTerminal, (error) => report(error.message, "error"));
  return [
    { name: "close-tab", label: t("action.close"), onClick: choose(closeTab) },
    {
      name: "close-other-tabs",
      label: t("action.closeOthers"),
      disabled: state.tabs.length <= 1,
      onClick: choose(closeOtherTabs),
    },
    {
      name: "close-tabs-below",
      label: t("action.closeBelow"),
      disabled: index >= state.tabs.length - 1,
      onClick: choose(closeTabsBelow),
    },
  ];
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

function reorder(ids) {
  state.tabs.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  void run("savePageState");
}
