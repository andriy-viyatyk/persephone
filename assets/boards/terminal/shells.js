// The shells of the page's provider: which one a new terminal gets, and the menu with all of them.
import { report, state, t } from "./board-context.js";
import { capability, openTab } from "./terminal-tab.js";

/** What the provider said last. The menu opens at once with it, and asks again meanwhile. */
let known = null;
let pending = null;
/** The menu or its button has to change. */
let onChange = () => {};

export function watchShells(listener) {
  onChange = listener;
}

export function loadShells() {
  pending ??= askProvider().finally(() => { pending = null; });
  return pending;
}

async function askProvider() {
  const cap = await capability();
  const { shells = [], defaultId = "" } = typeof cap.shells === "function" ? await cap.shells() : {};
  const before = JSON.stringify(known);
  known = { shells: shells || [], defaultId };
  if (JSON.stringify(known) !== before) onChange();
  return known;
}

function reportFailure(error) {
  const key = state.binding?.origin === "platform" ? "error.shellList" : "error.shellListRemote";
  report(t(key, { detail: error.message }), "error");
}

/** For the button of the menu, which comes as soon as there is a choice. */
export async function prepareShells() {
  if (!state.binding || known) return;
  await loadShells().catch(reportFailure);
}

export function hasShellChoice() {
  return Boolean(known && known.shells.length > 1);
}

function defaultShell({ shells, defaultId }) {
  return shells.find((shell) => shell.id === state.settings.defaultShellId)
    || shells.find((shell) => shell.id === defaultId)
    || shells[0]
    || null;
}

/** Every shell, the default first and with a check mark. A click opens the chosen one. */
export function shellMenuItems() {
  void loadShells().catch(reportFailure);
  const { shells } = known;
  const first = defaultShell(known);
  return [first, ...shells.filter((shell) => shell !== first)].map((shell) => ({
    label: shell.label,
    selected: shell === first,
    onClick: () => void openTab(shell.id, shell.label),
  }));
}

export async function openDefaultTab() {
  if (!state.binding) return null;
  try {
    const answer = await loadShells();
    const selected = defaultShell(answer);
    const configured = String(state.settings.defaultShellId || "");
    if (configured && selected?.id !== configured) report(t("error.shellFallback", { shell: configured }), "error");
    if (!selected && state.binding.origin === "platform") {
      report(t("error.noShells"), "error");
      return null;
    }
    return openTab(selected?.id || "", selected?.label || state.binding.providerLabel);
  } catch (error) {
    reportFailure(error);
    return null;
  }
}
