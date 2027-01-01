import { fillIcons, startTooltips } from "./lib/ui-kit/core.js";
import {
  P,
  registerAction,
  report,
  t,
  state,
} from "./board-context.js";
import {
  bindLocal,
  refreshProviders,
  renderBinding,
  updateHostTitle,
} from "./binding.js";
import { connectFindBar, openFind, repaintFound } from "./find-bar.js";
import { translatePage } from "./i18n.js";
import { restorePageState, savePageState } from "./page-state.js";
import { openDefaultTab, prepareShells } from "./shells.js";
import { applyTheme } from "./theme.js";
import { publishAgentModel, teardownAgentModel } from "./agent-model.js";
import { initializeSettings } from "./settings.js";
import { resumeSavedTabs } from "./session-resume.js";
import { declareToolbar } from "./toolbar.js";
import {
  createRestoredTerminal,
  handleRightClickPaste,
  teardownAll,
} from "./terminal-tab.js";
import {
  connectTabPanel,
  renderApp,
  renderTabs,
  restartSelected,
  selectRelative,
} from "./tab-list.js";

let intentCancelled = false;

function connectActions() {
  registerAction("savePageState", savePageState);
  registerAction("render", renderApp);
  registerAction("renderTabs", renderTabs);
  registerAction("renderBinding", renderBinding);
  registerAction("selectRelative", selectRelative);
  registerAction("createRestoredTerminal", createRestoredTerminal);
  // Restart and Find are controls of Persephone's toolbar (toolbar.js).
  registerAction("restartSelected", () => void restartSelected());
  registerAction("openSearch", openFind);
  registerAction("openDefaultTab", () => void openDefaultTab());
}

function onBoardKey(event) {
  if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "f") {
    event.preventDefault();
    openFind();
  }
}

async function startApp() {
  translatePage();
  fillIcons();
  startTooltips();
  connectActions();
  await initializeSettings();
  await restorePageState();
  declareToolbar();
  connectTabPanel();
  connectFindBar();
  document.addEventListener("keydown", onBoardKey);
  document.addEventListener("contextmenu", handleRightClickPaste);
  window.addEventListener("pagehide", teardownAll);
  window.addEventListener("pagehide", () => { intentCancelled = true; }, { once: true });
  window.addEventListener("beforeunload", teardownAll);
  window.addEventListener("pagehide", teardownAgentModel, { once: true });
  P.onThemeChange((theme) => {
    applyTheme(theme);
    repaintFound();
  });
  renderApp();
  for (const tab of state.tabs) createRestoredTerminal(tab);
  if (state.binding) await updateHostTitle();
  await refreshProviders();
  // The bridge delivers a page's opening request with its port, before the first capability call above
  // resolves: a page opened for `terminal.session` binds in handleOpenIntent, every other new page binds local.
  if (!state.binding && !P.intent?.get()) await bindLocal();
  try {
    publishAgentModel();
  } catch (error) {
    report(t("error.agentModel", { detail: error.message }), "error");
  }
  const handled = new Set();
  const unsubscribe = P.intent?.onRequest((request) => {
    if (!request || handled.has(request.requestId)) return;
    handled.add(request.requestId);
    void handleOpenIntent(request);
  });
  window.addEventListener("pagehide", () => unsubscribe?.(), { once: true });
  // Re-attach the sessions the provider kept while this frame was away; new tabs wait for it (state.resumeGate).
  try {
    await resumeSavedTabs();
  } catch (error) {
    report(t("error.resumeList", { detail: error.message }), "error");
  } finally {
    state.resumeRelease?.();
  }
  await prepareShells();
}

async function handleOpenIntent(request) {
  const settleError = (code, error) => request.resolve({
    error: { code, message: String(error?.message || error) },
  }, { discardPage: true });
  try {
    if (intentCancelled || request.signal?.aborted) return;
    if (request.id !== "terminal.session" || request.version !== 1) {
      return settleError("invalid-target", new Error(t("agent.error.invalidIntent")));
    }
    const payload = request.payload ?? {};
    const allowed = new Set(["provider", "connection", "shell", "cwd"]);
    if (!payload || typeof payload !== "object" || Array.isArray(payload)
        || Object.keys(payload).some((key) => !allowed.has(key))
        || ["provider", "connection", "shell", "cwd"].some((key) =>
          payload[key] !== undefined && typeof payload[key] !== "string")) {
      return settleError("invalid-target", new Error(t("agent.error.invalidIntent")));
    }
    if (payload.provider === "" || payload.connection === "") {
      return settleError("invalid-target", new Error(t("agent.error.invalidIntent")));
    }
    // A request without a target opens a local shell, like opening the board by hand.
    const provider = payload.provider === undefined && payload.connection === undefined ? "local" : payload.provider;
    const model = await import("./agent-model.js");
    await model.bindIntentTarget(provider, payload.connection);
    if (intentCancelled || request.signal?.aborted) return;
    const tab = await model.openIntentTab(payload.shell, payload.cwd);
    if (intentCancelled || request.signal?.aborted) return;
    if (!tab) return settleError("open-failed", new Error(t("agent.error.openFailed")));
    return request.resolve({ tabId: tab.id });
  } catch (error) {
    return settleError(error?.code === "open-failed" ? "open-failed" : "invalid-target", error);
  }
}

void startApp().catch((error) => {
  report(t("error.start", { detail: error.message }), "error");
});
