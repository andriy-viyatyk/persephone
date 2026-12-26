import { bindingSupportsResume, report, run, state, t, visibleTab } from "./board-context.js";
import { attachTab, capability, fitTerminal, queueText } from "./terminal-tab.js";

/** Same size for every tab: the fitted visible tab (all hosts share one area), clamped as openChannel does. */
function attachSize() {
  const reference = visibleTab()?.term ? visibleTab() : state.tabs.find((tab) => tab.term);
  if (!reference) return { cols: 80, rows: 24 };
  fitTerminal(reference);
  return { cols: Math.max(2, reference.term.cols), rows: Math.max(1, reference.term.rows) };
}

/** Provider cannot attach now (or the list failed): the tab shows the ended text and keeps its session id. */
function showRestored(tab) {
  void queueText(tab, `${t("state.restoredEnded")}\r\n`);
}

/** The provider no longer has the session: say so and forget the id. */
function showGone(tab) {
  void queueText(tab, `${t("state.sessionGone")}\r\n`);
  tab.sessionId = "";
  void run("savePageState");
}

/** Attach then close: the close frame is the kill request. A failure (for example the 16-channel limit while
 * 16 tabs are live) leaves the session for the next load. */
async function closeKeptSession(cap, sessionId, size) {
  try {
    const channel = await cap.attach({ sessionId, ...size });
    channel.close();
  } catch {
    // Retried by the next load.
  }
}

/** Re-attaches the sessions the provider kept while this frame was away, and closes the ones no tab refers to. */
export async function resumeSavedTabs() {
  if (!state.restoredFromSaved) return;
  const candidates = state.tabs.filter((tab) => tab.sessionId && !tab.live);
  // No saved session id means no gate (state.resumeGate), so a racing New terminal could be taken for an orphan: skip.
  if (!candidates.length) return;
  if (!bindingSupportsResume()) {
    for (const tab of candidates) showRestored(tab);
    return;
  }
  const cap = await capability();
  let listed;
  try {
    listed = (await cap.sessions()).sessions || [];
  } catch (error) {
    report(t("error.resumeList", { detail: error.message }), "error");
    for (const tab of candidates) showRestored(tab);
    return;
  }
  const ids = new Set(listed.map((item) => item.id));
  const size = attachSize();
  await Promise.allSettled(candidates.map(async (tab) => (ids.has(tab.sessionId)
    ? attachTab(tab, size)
    : showGone(tab))));
  const known = new Set(state.tabs.map((tab) => tab.sessionId).filter(Boolean));
  for (const item of listed) {
    if (!known.has(item.id)) await closeKeptSession(cap, item.id, size);
  }
}
