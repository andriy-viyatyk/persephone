import { el, P, report, run, state, t } from "./board-context.js";
import { openDefaultTab } from "./terminal-tab.js";
import { setBindingText } from "./toolbar.js";

function providerRecord(candidate) {
  const methods = candidate.methods || {};
  const platform = candidate.origin === "platform";
  const provider = String(candidate.provider || "");
  const title = String(candidate.title || candidate.name || candidate.label || provider);
  return {
    provider,
    handlerKey: String(candidate.handlerKey || ""),
    origin: platform ? "platform" : "board",
    providerLabel: platform ? t("provider.local") : title,
    boardName: platform ? "" : String(candidate.name || ""),
    supportsConnections: Boolean(methods.connections || candidate.connections),
    // terminal@1 resume: the provider lists its kept sessions and re-attaches them (declared methods, passed through unchanged).
    supportsResume: methods.sessions?.kind === "call"
      && methods.attach?.kind === "channel" && methods.attach.resumable === true,
  };
}

/** Board provider ids are long digests: show one only to tell apart providers that share a title. */
function disambiguateLabels(records) {
  for (const record of records) {
    const twins = records.filter((item) => item.providerLabel === record.providerLabel);
    if (twins.length < 2 || record.origin === "platform") continue;
    const sameName = twins.filter((item) => item.boardName === record.boardName).length > 1;
    const suffix = record.boardName && !sameName ? record.boardName : record.provider.slice(0, 8);
    record.displayLabel = `${record.providerLabel} (${suffix})`;
  }
  for (const record of records) {
    if (record.displayLabel) record.providerLabel = record.displayLabel;
    delete record.displayLabel;
  }
  return records;
}

export async function refreshProviders() {
  try {
    const candidates = await P.capabilities.providers("terminal");
    state.providers = disambiguateLabels((Array.isArray(candidates) ? candidates : [])
      .filter((item) => Number(item.version) === 1)
      .filter((item) => item.enabled !== false && item.trusted !== false)
      .map(providerRecord));
    state.providers.sort((a, b) => {
      if (a.origin === "platform") return -1;
      if (b.origin === "platform") return 1;
      return a.providerLabel.localeCompare(b.providerLabel);
    });
    if (state.binding) await validateBinding();
  } catch (error) {
    state.providers = [];
    report(t("error.discovery", { detail: error.message }), "error");
  }
}

export async function bindTarget(provider, connectionId = "", open = true, connectionLabel = "") {
  if (!provider || state.binding) return false;
  if (connectionId && (!provider.supportsConnections || provider.origin === "platform")) return false;
  const sameProvider = state.providers.filter((item) => item.provider === provider.provider);
  if (sameProvider.length > 1) {
    report(t("error.ambiguous"), "error");
    return;
  }

  state.binding = {
    provider: provider.provider,
    handlerKey: provider.handlerKey,
    origin: provider.origin,
    ...(connectionId ? { connectionId, connectionLabel } : {}),
    providerLabel: provider.providerLabel,
  };
  state.tabs = [];
  state.selected = null;
  await updateHostTitle();
  await run("savePageState");
  run("render");
  state.agentModelChanged?.();
  if (open) await openDefaultTab();
  return true;
}

/**
 * A page opened without a target (from the board list, or a request with neither provider nor connection) binds to
 * the local provider and opens its default shell. Remote pages are bound only by a `terminal.session` request,
 * such as the SSH board's Open Terminal.
 */
export async function bindLocal() {
  const local = state.providers.find((item) => item.origin === "platform");
  if (!local) {
    report(t("error.localUnavailable"), "error");
    return false;
  }
  return bindTarget(local);
}

export function getProviderRecords() {
  return state.providers;
}

export async function validateBinding() {
  if (!state.binding) return;
  const matches = state.providers.filter((item) =>
    item.handlerKey === state.binding.handlerKey
    && item.provider === state.binding.provider);
  if (matches.length !== 1) {
    report(t("error.providerMissing", { name: state.binding.providerLabel }), "error");
    return;
  }
  const provider = matches[0];
  state.binding.providerLabel = provider.providerLabel;
  if (state.binding.connectionId && provider.supportsConnections) {
    try {
      const proxy = await P.getCapability("terminal", {
        version: 1,
        provider: provider.provider,
      });
      const { connections = [] } = await proxy.connections();
      const found = connections.find((item) => item.id === state.binding.connectionId);
      if (!found) {
        report(t("error.connectionMissing", {
          name: state.binding.connectionLabel,
        }), "error");
      } else {
        state.binding.connectionLabel = found.label;
      }
    } catch (error) {
      report(t("error.providerUnavailable", { detail: error.message }), "error");
    }
  } else if (state.binding.connectionId) {
    report(t("error.connectionsUnavailable"), "error");
  }
  await updateHostTitle();
  run("render");
}

export async function updateHostTitle() {
  const binding = state.binding;
  const title = binding
    ? binding.connectionId
      ? `${t("app.title")} — ${binding.connectionLabel || "?"}`
      : binding.origin === "platform"
        ? `${t("app.title")} — ${t("binding.local")}`
        : `${t("app.title")} — ${binding.providerLabel}`
    : t("app.title");
  try {
    await P.setPageTitle(title);
  } catch {
    document.title = title;
  }
  setBindingText(bindingText());
}

function bindingText() {
  const binding = state.binding;
  if (!binding) return "";
  if (binding.connectionId) return `${binding.connectionLabel} · ${binding.providerLabel}`;
  return binding.origin === "platform" ? t("binding.local") : binding.providerLabel;
}

export function renderBinding() {
  const bound = Boolean(state.binding);
  el.panel.hidden = !bound;
  el.splitter.hidden = !bound;
  el.newTab.disabled = !bound;
  el.newTabMenu.disabled = !bound;
  setBindingText(bindingText());
}
