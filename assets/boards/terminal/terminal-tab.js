import {
  P,
  createId,
  el,
  bindingSupportsResume,
  isCurrent,
  report,
  run,
  state,
  t,
  visibleTab,
} from "./board-context.js";
import { terminalPalette } from "./theme.js";
import { closePopupMenu } from "./popup-menu.js";
import { showShellMenu } from "./shell-menu.js";
import { hideLinkHover, showLinkHover } from "./link-hover.js";

const {
  Terminal,
  FitAddon,
  SearchAddon,
  Unicode11Addon,
  WebLinksAddon,
  WebglAddon,
} = window;
const OUTPUT_HIGH_WATER = 1024 * 1024;
const OUTPUT_LOW_WATER = 256 * 1024;
const INPUT_LIMIT = 4 * 1024 * 1024;
const INPUT_CHUNK = 64 * 1024;
let tornDown = false;

export function capability() {
  if (!state.binding) throw new Error(t("error.notBound"));
  return P.getCapability("terminal", {
    version: 1,
    provider: state.binding.provider,
  });
}

function makeTab(shellId, label) {
  const title = label || t("tab.terminal");
  const tab = {
    id: createId(),
    shellId: shellId || "",
    title,
    fallbackLabel: title,
    status: "starting",
    generation: ++state.generation,
    opened: null,
    exitReceived: false,
    term: null,
    addons: [],
    fit: null,
    channel: null,
    disposers: [],
    outstanding: 0,
    queuedInput: 0,
    flowPaused: false,
    writeQueue: Promise.resolve(),
    outputQueue: Promise.resolve(),
    markers: [],
    pendingWaits: 0,
    runPending: false,
    // The folder the tab was opened in; persisted, so Restart starts there.
    cwd: "",
    openedPromise: null,
    closedPromise: null,
    closeResolve: null,
    live: false,
    host: null,
    resizeTimer: null,
    webgl: null,
    // The provider's id of this tab's kept session (terminal@1 resume); persisted, never output or an owner key.
    sessionId: "",
  };
  tab.closedPromise = new Promise((resolve) => { tab.closeResolve = resolve; });
  return tab;
}

/** A tab rebuilt from page state: ended until a resume or a Restart; carries every field a live tab has. */
export function restoredTab(saved) {
  const tab = makeTab(saved.shellId, saved.title);
  const title = saved.title || saved.fallbackLabel || t("tab.ended");
  return Object.assign(tab, {
    id: saved.id,
    title,
    fallbackLabel: saved.fallbackLabel || saved.title || t("tab.ended"),
    status: "ended",
    generation: 0,
    exitReceived: true,
    sessionId: typeof saved.sessionId === "string" ? saved.sessionId : "",
    cwd: typeof saved.cwd === "string" ? saved.cwd : "",
  });
}

function createTerminal(tab) {
  const host = document.createElement("div");
  host.className = "terminal-host";
  host.hidden = tab.id !== state.selected;
  tab.host = host;
  el.terminalArea.append(host);

  try {
    tab.term = new Terminal({
      allowProposedApi: true,
      cursorBlink: true,
      cursorStyle: "bar",
      cursorWidth: 2,
      convertEol: false,
      scrollback: 5000,
      fontFamily: String(state.settings.fontFamily
        || "Cascadia Mono, Consolas, monospace"),
      fontSize: state.fontSize,
      theme: terminalPalette(),
      // OSC 8 links. allowNonHttpProtocols stays off: other schemes stay plain text.
      linkHandler: {
        activate: (_event, url) => { hideLinkHover(); activateLink(url); },
        hover: (event, url) => showLinkHover(event, url),
        leave: () => hideLinkHover(),
      },
    });
    tab.term.open(host);
  } catch (error) {
    host.remove();
    tab.host = null;
    throw new Error(t("error.terminalCreate", { detail: error.message }));
  }

  try {
    loadAddons(tab);
    tab.fitNow = () => requestAnimationFrame(() => fitTerminal(tab));
    attachTerminalEvents(tab);
    watchTerminalSize(tab);
    fitTerminal(tab);
  } catch (error) {
    tab.term.dispose();
    host.remove();
    tab.term = null;
    tab.host = null;
    throw new Error(t("error.addonLoad", { detail: error.message }));
  }
}

function loadAddons(tab) {
  const fit = new FitAddon();
  tab.term.loadAddon(fit);
  tab.fit = fit;
  tab.addons.push(fit);

  const search = new SearchAddon();
  tab.term.loadAddon(search);
  tab.search = search;
  tab.addons.push(search);

  const unicode = new Unicode11Addon();
  tab.term.loadAddon(unicode);
  tab.addons.push(unicode);
  tab.term.unicode.activeVersion = "11";

  const links = new WebLinksAddon((event, url) => activateLink(url));
  tab.term.loadAddon(links);
  tab.addons.push(links);

  let webgl;
  try {
    webgl = new WebglAddon();
    webgl.onContextLoss(() => {
      webgl.dispose();
      if (tab.webgl === webgl) tab.webgl = null;
      report(t("state.webglFallback"));
    });
    tab.term.loadAddon(webgl);
    tab.webgl = webgl;
    tab.addons.push(webgl);
  } catch {
    try {
      webgl?.dispose();
    } catch {
      // The addon may have partially disposed itself during initialization.
    }
    report(t("state.webglFallback"));
  }

  const markerHandler = tab.term.parser.registerOscHandler(133, (data) => {
    const [marker, code] = String(data).split(";");
    if (!["A", "B", "C", "D"].includes(marker)) return false;
    const buffer = tab.term.buffer.active;
    const position = { row: buffer.baseY + buffer.cursorY, col: buffer.cursorX };
    const parsedCode = /^-?\d+$/.test(code || "") ? Number(code) : null;
    const item = {
      marker,
      code: marker === "D" ? parsedCode : null,
      position,
      // An xterm marker follows its line when old scrollback is trimmed and is disposed once the line is gone.
      anchor: tab.term.registerMarker(0),
      time: Date.now(),
    };
    tab.markers.push(item);
    if (tab.markers.length > 256) tab.markers.shift()?.anchor?.dispose();
    if (marker === "A" && (tab.runTimedOut || tab.runWaitingPrompt)) {
      tab.runTimedOut = false;
      tab.runWaitingPrompt = false;
      tab.runPending = false;
      state.agentModelChanged?.();
      run("renderTabs");
    }
    return true;
  });
  tab.disposers.push(() => markerHandler.dispose());
}

function activateLink(url) {
  if (!/^(https?:|mailto:)/i.test(url)) return;
  P.openRawLink(url).catch((error) => {
    report(t("error.link", { detail: error.message }), "error");
  });
}

function attachTerminalEvents(tab) {
  tab.term.onData((data) => {
    if (isCurrent(tab)) enqueueInput(tab, data);
  });
  tab.term.onTitleChange((title) => updateTerminalTitle(tab, title));
  tab.term.onSelectionChange(() => {
    if (isCurrent(tab) && state.settings.copyOnSelect && tab.term.hasSelection()) {
      void copySelection(tab);
    }
  });
  tab.term.attachCustomKeyEventHandler((event) => handleTerminalKey(tab, event));
  tab.term.onKey(({ domEvent }) => {
    if (domEvent.ctrlKey && domEvent.key.toLowerCase() === "s") {
      domEvent.preventDefault();
    }
  });
  tab.disposers.push(tab.term.onResize(({ cols, rows }) => {
    if (tab.live && tab.channel) debounceResize(tab, cols, rows);
  }));
}

function watchTerminalSize(tab) {
  if (typeof ResizeObserver === "undefined") return;
  const observer = new ResizeObserver(() => fitTerminal(tab));
  observer.observe(tab.host);
  tab.disposers.push(() => observer.disconnect());
}

function handleTerminalKey(tab, event) {
  if (event.type !== "keydown") return true;
  if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "c") {
    event.preventDefault();
    void copySelection(tab);
    return false;
  }
  if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "v") {
    event.preventDefault();
    void pasteClipboard(tab);
    return false;
  }
  if (event.ctrlKey && event.shiftKey && event.key === "PageUp") {
    event.preventDefault();
    run("selectRelative", -1);
    return false;
  }
  if (event.ctrlKey && event.shiftKey && event.key === "PageDown") {
    event.preventDefault();
    run("selectRelative", 1);
    return false;
  }
  if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "t") {
    event.preventDefault();
    void openDefaultTab();
    return false;
  }
  if (event.ctrlKey && event.key.toLowerCase() === "s") event.preventDefault();
  return true;
}

function updateTerminalTitle(tab, title) {
  if (!isCurrent(tab)) return;
  const value = String(title || "").trim();
  if (!value || isExecutableTitle(value, tab)) return;
  tab.title = value;
  run("renderTabs");
  void run("savePageState");
}

function isExecutableTitle(title, tab) {
  // The agent run sentinel must never surface in the tab list.
  if (title.includes("__PSX_")) return true;
  const normalized = title.replaceAll("/", "\\").toLowerCase();
  const isAbsolute = /^[a-z]:\\/.test(normalized) || normalized.startsWith("\\\\");
  // Windows consoles title themselves "<exe path>" or "<exe path> - <running command>".
  if (isAbsolute && /\.exe(?: - .*)?$/.test(normalized)) return true;
  const launched = String(tab.shellId || "").replaceAll("/", "\\").toLowerCase();
  return Boolean(launched && normalized === launched);
}

export function fitTerminal(tab) {
  if (!tab.fit || !tab.host || tab.host.hidden) return;
  const rect = tab.host.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  try {
    tab.fit.fit();
    if (tab.live) void sendResize(tab);
  } catch {
    // Terminal geometry can briefly be unavailable during a layout transition.
  }
}

/** Runs `apply(done)` after everything queued before it. A closed or torn-down tab (generation -1) is skipped;
 *  a restored tab (generation 0) is written. It never rejects, so one failure cannot stop the queue. */
function enqueueScreen(tab, apply) {
  tab.outputQueue = tab.outputQueue.then(() => new Promise((resolve) => {
    if (tab.generation < 0 || !tab.term) { resolve(); return; }
    try { apply(resolve); } catch { resolve(); }
  }));
  return tab.outputQueue;
}

/** The only way the board puts text on a terminal, so nothing overtakes output. */
export function queueText(tab, text) {
  return enqueueScreen(tab, (done) => tab.term.write(text, done));
}

function writeOutput(tab, data) {
  tab.outstanding += data.length;
  if (!tab.flowPaused && tab.outstanding > OUTPUT_HIGH_WATER) {
    tab.flowPaused = true;
    void enqueueOutgoing(tab, { type: "pause" });
  }
  void enqueueScreen(tab, (done) => tab.term.write(data, () => {
    if (isCurrent(tab)) {
      tab.outstanding = Math.max(0, tab.outstanding - data.length);
      if (tab.flowPaused && tab.outstanding < OUTPUT_LOW_WATER) {
        tab.flowPaused = false;
        void enqueueOutgoing(tab, { type: "resume" });
      }
    }
    done();
  }));
}

function onMessage(tab, message) {
  if (!isCurrent(tab) || !message || typeof message.type !== "string") return;
  if (message.type === "opened") {
    tab.opened = message;
    if (message.resumed === true) {
      // The screen chunks that follow are the whole state; markers refer to the old screen.
      void enqueueScreen(tab, (done) => {
        tab.term.reset();
        for (const item of tab.markers.splice(0)) item.anchor?.dispose();
        done();
      });
    }
    if (typeof message.sessionId === "string" && message.sessionId && bindingSupportsResume()) {
      tab.sessionId = message.sessionId;
    }
    tab.status = "running";
    tab.shellId = message.shellId || tab.shellId;
    // The title given at open time is provisional (a provider name or "Terminal") until the shell reports its label;
    // a title the shell already set through OSC 0/2 differs from it and is kept.
    const provisional = tab.fallbackLabel;
    tab.fallbackLabel = message.label || tab.fallbackLabel;
    if (!tab.title || tab.title === t("tab.terminal") || tab.title === provisional) {
      tab.title = message.label || tab.fallbackLabel;
    }
    run("renderTabs");
    void run("savePageState");
    clearTimeout(tab.openTimer);
    tab.openedResolve?.(message);
  } else if (message.type === "output" && typeof message.data === "string") {
    writeOutput(tab, message.data);
  } else if (message.type === "exit") {
    clearTimeout(tab.openTimer);
    tab.openedReject?.(new Error(t("agent.error.openFailed")));
    onExit(tab, message);
  } else if (message.type === "error") {
    clearTimeout(tab.openTimer);
    tab.openedReject?.(new Error(message.message || t("agent.error.openFailed")));
    onTerminalError(tab, message);
  }
}

function onExit(tab, message) {
  clearAgentState(tab);
  tab.exitReceived = true;
  tab.sessionId = ""; // the session is over for every provider
  void queueText(tab, `\r\n${exitMessage(message)}\r\n`).then(() => {
    if (!isCurrent(tab)) return;
    tab.status = "ended";
    tab.live = false;
    tab.channel = null;
    run("renderTabs");
    void run("savePageState");
  });
}

function onTerminalError(tab, message) {
  clearAgentState(tab);
  tab.exitReceived = true;
  const detail = message.message || message.code || t("error.unknown");
  let line = t("error.providerMessage", { message: detail });
  if (message.code === "no-session") {
    tab.sessionId = "";
    line = t("state.sessionGone");
  }
  void queueText(tab, `\r\n${line}\r\n`).then(() => {
    if (!isCurrent(tab)) return;
    tab.status = "ended";
    tab.live = false;
    run("renderTabs");
    void run("savePageState");
  });
}

function exitMessage(message) {
  if (message.exitCode != null) return `[${t("state.exitedCode", { code: message.exitCode })}]`;
  if (message.signal != null) return `[${t("state.exitedSignal", { signal: message.signal })}]`;
  return `[${t("state.exitedUnknown")}]`;
}

function onChannelClose(tab, reason) {
  clearTimeout(tab.openTimer);
  if (!tab.opened) tab.openedReject?.(new Error(t("agent.error.openFailed")));
  clearAgentState(tab);
  if (!isCurrent(tab)) return;
  if (reason?.code === "channel-detached") {
    // Another view of this page took the session over: not an error. Keep the session id and do not save page
    // state (the new owner of the session writes it; saving from this stale frame could overwrite its ids).
    tab.exitReceived = true;
    void queueText(tab, `\r\n${t("state.takenOver")}\r\n`);
    tab.status = "ended";
    tab.live = false;
    tab.channel = null;
    run("renderTabs");
    return;
  }
  if (tab.status !== "ended" && !tab.exitReceived) {
    const detail = reason?.message || reason?.code || t("state.closedUnexpectedly");
    void queueText(tab, `\r\n${t("state.closed", { reason: detail })}\r\n`);
  }
  tab.status = "ended";
  tab.live = false;
  tab.channel = null;
  run("renderTabs");
  void run("savePageState");
}

function clearAgentState(tab) {
  tab.runPending = false;
  tab.runTimedOut = false;
  tab.runWaitingPrompt = false;
  state.agentModelChanged?.();
  run("renderTabs");
}

function enqueueOutgoing(tab, message) {
  if (!tab.channel || !isCurrent(tab)) {
    if (message.type === "input") {
      tab.queuedInput = Math.max(0, tab.queuedInput - message.data.length);
    }
    return Promise.resolve();
  }
  tab.writeQueue = tab.writeQueue
    .catch(() => {})
    .then(async () => {
      while (tab.channel && isCurrent(tab)) {
        if (!tab.channel.writable) {
          await tab.channel.whenWritable();
          continue;
        }
        try {
          tab.channel.send(message);
          return;
        } catch (error) {
          if (error?.code !== "channel-backpressure") throw error;
          await tab.channel.whenWritable();
        }
      }
    })
    .catch((error) => {
      if (isCurrent(tab)) report(t("error.send", { detail: error.message }), "error");
    });
  if (message.type === "input") {
    tab.writeQueue = tab.writeQueue.finally(() => {
      tab.queuedInput = Math.max(0, tab.queuedInput - message.data.length);
    });
  }
  return tab.writeQueue;
}

function enqueueInput(tab, text) {
  if (text.length > INPUT_LIMIT) {
    report(t("error.pasteTooLarge"), "error");
    return;
  }
  if (tab.queuedInput + text.length > INPUT_LIMIT) {
    report(t("error.inputQueueFull"), "error");
    return;
  }
  tab.queuedInput += text.length;
  for (let offset = 0; offset < text.length; offset += INPUT_CHUNK) {
    void enqueueOutgoing(tab, {
      type: "input",
      data: text.slice(offset, offset + INPUT_CHUNK),
    });
  }
}

function debounceResize(tab, cols, rows) {
  clearTimeout(tab.resizeTimer);
  tab.resizeTimer = setTimeout(() => {
    if (isCurrent(tab) && tab.live) {
      void enqueueOutgoing(tab, { type: "resize", cols, rows });
    }
  }, 60);
}

function sendResize(tab) {
  if (!tab.term || !tab.live) return Promise.resolve();
  return enqueueOutgoing(tab, {
    type: "resize",
    cols: tab.term.cols,
    rows: tab.term.rows,
  });
}

async function openChannel(tab, shellId, cwd = "") {
  const cap = await capability();
  const rect = tab.host.getBoundingClientRect();
  const cols = Math.max(2, tab.term.cols || Math.floor(rect.width / 9));
  const rows = Math.max(1, tab.term.rows || Math.floor(rect.height / 18));
  const open = {
    ...(shellId ? { shell: shellId } : {}),
    ...(cwd ? { cwd } : {}),
    cols,
    rows,
    shellIntegration: true,
    ...(state.binding.connectionId ? { connection: state.binding.connectionId } : {}),
  };
  const channel = await cap.open(open);
  if (!isCurrent(tab)) {
    channel.close();
    return;
  }
  bindChannel(tab, channel);
  await sendResize(tab);
}

function bindChannel(tab, channel) {
  tab.channel = channel;
  tab.live = true;
  tab.disposers.push(channel.onMessage((message) => onMessage(tab, message)));
  tab.disposers.push(channel.onClose((reason) => onChannelClose(tab, reason)));
  tab.status = "running";
  run("renderTabs");
  if (tab.id === state.selected) tab.term.focus();
}

function endTab(tab, text) {
  void queueText(tab, `\r\n${text}\r\n`);
  tab.status = "ended";
  tab.live = false;
  tab.channel = null;
  run("renderTabs");
  void run("savePageState");
}

/** Re-attaches a kept session; the tab keeps its session id when the attach is rejected. */
export async function attachTab(tab, size) {
  tab.status = "starting";
  tab.generation = ++state.generation;
  tab.exitReceived = false;
  // A hidden tab's xterm was never fitted; give it the attach size so the screen replay and the first resize agree.
  if (tab.term && (tab.term.cols !== size.cols || tab.term.rows !== size.rows)) {
    tab.term.resize(size.cols, size.rows);
  }
  run("renderTabs");
  let channel;
  try {
    const cap = await capability();
    channel = await cap.attach({ sessionId: tab.sessionId, cols: size.cols, rows: size.rows });
  } catch (error) {
    if (!isCurrent(tab)) return false;
    tab.exitReceived = true;
    endTab(tab, t("error.attach", { detail: error.message }));
    report(t("error.attach", { detail: error.message }), "error");
    return false;
  }
  if (!isCurrent(tab)) {
    channel.close(); // the tab was closed meanwhile: close is the kill, as in openChannel
    return false;
  }
  bindChannel(tab, channel);
  await sendResize(tab);
  return true;
}

export async function openTab(shellId = "", label = "", cwd = "", discardFailed = false, at = state.tabs.length) {
  await state.resumeGate;
  if (state.tabs.filter((tab) => tab.live).length >= 16) {
    report(t("error.channelLimit"), "error");
    return null;
  }
  const tab = makeTab(shellId, label);
  tab.cwd = cwd;
  tab.openedPromise = new Promise((resolve, reject) => {
    tab.openedResolve = resolve;
    tab.openedReject = reject;
    tab.openTimer = setTimeout(() => reject(new Error(t("error.openTimeout"))), 30000);
  });
  void tab.openedPromise.catch(() => {});
  state.tabs.splice(at, 0, tab);
  state.selected = tab.id;
  state.agentModelChanged?.();
  run("render");
  try {
    createTerminal(tab);
  } catch (error) {
    state.tabs = state.tabs.filter((candidate) => candidate !== tab);
    state.selected = state.tabs[0]?.id || null;
    report(error.message, "error");
    run("render");
    return null;
  }
  void run("savePageState");
  try {
    await openChannel(tab, shellId, cwd);
    await tab.openedPromise;
    return tab;
  } catch (error) {
    clearTimeout(tab.openTimer);
    if (!isCurrent(tab)) return null;
    tab.status = "ended";
    tab.live = false;
    void queueText(tab, `\r\n${t("error.open", { detail: error.message })}\r\n`);
    report(t("error.open", { detail: error.message }), "error");
    run("renderTabs");
    await run("savePageState");
    if (discardFailed) await closeTab(tab.id);
    return null;
  }
}

export function createRestoredTerminal(tab) {
  if (tab.term) return;
  try {
    createTerminal(tab);
    // A tab with a session id gets its text from session-resume.js once it is known whether the session exists.
    if (!tab.sessionId) void queueText(tab, `${t("state.restoredEnded")}\r\n`);
  } catch (error) {
    report(error.message, "error");
  }
}

async function listShells() {
  const cap = await capability();
  if (typeof cap.shells !== "function") return { shells: [], defaultId: "" };
  return cap.shells();
}

function selectDefaultShell(shells, defaultId) {
  const configured = String(state.settings.defaultShellId || "");
  const validConfigured = shells.find((shell) => shell.id === configured);
  if (configured && !validConfigured) {
    report(t("error.shellFallback", { shell: configured }), "error");
  }
  const selected = validConfigured || shells.find((shell) => shell.id === defaultId);
  return selected || shells[0] || null;
}

export async function openDefaultTab() {
  if (!state.binding) return null;
  try {
    const { shells, defaultId } = await listShells();
    const selected = selectDefaultShell(shells || [], defaultId);
    if (!selected && state.binding.origin === "platform") {
      report(t("error.noShells"), "error");
      return null;
    }
    return openTab(selected?.id || "", selected?.label || state.binding.providerLabel);
  } catch (error) {
    const key = state.binding.origin === "platform" ? "error.shellList" : "error.shellListRemote";
    report(t(key, { detail: error.message }), "error");
    return null;
  }
}

/** The ▾ button: a dropdown of every shell (the default first, checked); one click opens the chosen one. */
export async function openShellChoice(anchor) {
  if (closePopupMenu() || !state.binding) return null;
  let shells;
  let defaultId;
  try {
    ({ shells, defaultId } = await listShells());
  } catch (error) {
    report(t("error.shellList", { detail: error.message }), "error");
    return null;
  }
  shells = shells || [];
  if (shells.length <= 1) return openDefaultTab();

  const defaultShell = selectDefaultShell(shells, defaultId);
  // Every shell is listed, the default first, so the list reads as complete.
  const choices = defaultShell
    ? [defaultShell, ...shells.filter((shell) => shell.id !== defaultShell.id)]
    : shells;
  const chosen = await showShellMenu(anchor, choices, defaultShell?.id);
  return chosen ? openTab(chosen.id, chosen.label) : null;
}

export async function restartTab(tab) {
  if (!tab || tab.status !== "ended") return null;
  const shellId = tab.shellId;
  const label = tab.fallbackLabel || tab.title;
  const index = state.tabs.indexOf(tab);
  const cwd = tab.cwd;
  await closeTab(tab.id);
  return openTab(shellId, label, cwd, false, index);
}

export async function closeTab(id) {
  const index = state.tabs.findIndex((tab) => tab.id === id);
  if (index < 0) return;
  const tab = state.tabs[index];
  tab.closeResolve?.();
  clearTimeout(tab.openTimer);
  hideLinkHover();
  tab.openedReject?.(new Error("Tab closed."));
  tab.generation = -1;
  clearTimeout(tab.resizeTimer);
  try {
    tab.channel?.close();
  } catch {
    // A channel that already ended is considered closed.
  }
  for (const dispose of tab.disposers.splice(0)) {
    try {
      dispose?.();
    } catch {
      // Listener and observer disposers are idempotent.
    }
  }
  try {
    tab.term?.dispose();
  } catch {
    // xterm may already have disposed itself during frame teardown.
  }
  tab.host?.remove();
  state.tabs.splice(index, 1);
  state.agentModelChanged?.();
  if (state.selected === id) {
    state.selected = state.tabs[Math.min(index, state.tabs.length - 1)]?.id || null;
  }
  run("render");
  void run("savePageState");
}

export function waitForWrites(tab) {
  return tab.outputQueue;
}

export function sendAgentInput(tab, text) {
  if (!tab?.live || !isCurrent(tab)) throw new Error(t("agent.error.notLive"));
  enqueueInput(tab, text);
}

export function visibleLines(tab, buffer = tab?.term?.buffer.active) {
  if (!buffer || !tab?.term) return { text: "", truncated: false };
  const first = Math.max(0, buffer.baseY);
  const last = buffer.baseY + tab.term.rows - 1;
  const lines = [];
  for (let row = first; row <= last; row += 1) {
    const line = buffer.getLine(row);
    if (line) lines.push(line.translateToString(true));
  }
  return { text: joinTrimmed(lines), truncated: false };
}

/** Full-screen programs paint lines with real spaces; agents get each line without its trailing blanks. */
function joinTrimmed(lines) {
  return lines.map((line) => line.trimEnd()).join("\n");
}

export function scrollbackLines(tab, limit) {
  const buffer = tab?.term?.buffer.active;
  if (!buffer) return { text: "", truncated: false };
  const end = buffer.baseY + tab.term.rows - 1;
  const start = Math.max(0, end - limit + 1);
  const lines = [];
  let truncated = start > 0;
  for (let row = start; row <= end; row += 1) {
    const line = buffer.getLine(row);
    if (!line) continue;
    if (line.isWrapped && lines.length) lines[lines.length - 1] += line.translateToString(true);
    else lines.push(line.translateToString(true));
  }
  return { text: joinTrimmed(lines), truncated };
}

export function teardownAll() {
  if (tornDown) return;
  tornDown = true;
  hideLinkHover();
  for (const tab of state.tabs) {
    tab.closeResolve?.();
    tab.generation = -1;
    clearTimeout(tab.resizeTimer);
    try {
      // A tab with a session id is kept by the provider (a vanished channel is a detach) and re-attached on the next
      // load; any other tab ends its process as before. An explicit tab close (closeTab) still closes: the kill.
      if (!tab.sessionId) tab.channel?.close();
    } catch {
      // Teardown continues even if the peer is already gone.
    }
    for (const dispose of tab.disposers.splice(0)) {
      try {
        dispose?.();
      } catch {
        // Teardown continues through all tabs.
      }
    }
    try {
      tab.term?.dispose();
    } catch {
      // The host may already have disposed the frame.
    }
  }
}

export async function copySelection(tab) {
  const text = tab.term?.getSelection();
  if (!text) return;
  try {
    await P.clipboard.writeText(text);
  } catch (error) {
    report(t("error.clipboardWrite", { detail: error.message }), "error");
  }
}

async function pasteClipboard(tab) {
  try {
    const text = await navigator.clipboard.readText();
    if (text) tab.term.paste(text);
  } catch (error) {
    report(t("error.clipboardRead", { detail: error.message }), "error");
  }
}

export function handleRightClickPaste(event) {
  if (!event.target.closest(".xterm")) return;
  event.preventDefault();
  const tab = visibleTab();
  if (tab) void pasteClipboard(tab);
}
