import { P, report, run, state, t } from "./board-context.js";
import { bindTarget, getProviderRecords, refreshProviders } from "./binding.js";
import { activateTab } from "./tab-list.js";
import {
  closeTab,
  openTab,
  scrollbackLines,
  sendAgentInput,
  visibleLines,
  waitForWrites,
} from "./terminal-tab.js";

const RUN_LIMIT = 600000;
const OUTPUT_LIMIT = 16000;
const CALL_TIMEOUT = 605000;
let remote = null;
let shape = "";
let dead = false;

function recordFor(provider) {
  return getProviderRecords().filter((item) => item.provider === provider);
}

async function discoverTargets() {
  await refreshProviders();
  const grouped = new Map();
  const unavailable = [];
  for (const item of getProviderRecords()) {
    const list = grouped.get(item.provider) || [];
    list.push(item);
    grouped.set(item.provider, list);
  }
  const targets = [];
  const ambiguous = [];
  for (const [key, items] of grouped) {
    if (items.length !== 1) {
      ambiguous.push({ provider: key, registrations: items.length });
      continue;
    }
    const item = items[0];
    const provider = item.origin === "platform" ? "local" : key;
    try {
      const capability = await P.getCapability("terminal", { version: 1, provider: key });
      let connections;
      if (item.supportsConnections && typeof capability?.connections !== "function") {
        throw new Error(t("error.connectionsUnavailable"));
      }
      if (item.supportsConnections) {
        const result = await capability.connections();
        connections = (result.connections || []).map((connection) => ({
          id: String(connection.id),
          label: String(connection.label || connection.id),
        }));
      }
      targets.push({
        provider,
        label: item.providerLabel,
        ...(connections ? { connections } : {}),
      });
    } catch (error) {
      unavailable.push({ provider, message: String(error?.message || error) });
    }
  }
  return { targets, unavailable, ambiguous };
}

function bindingView() {
  const binding = state.binding;
  if (!binding) return null;
  return {
    provider: binding.origin === "platform" ? "local" : binding.provider,
    providerLabel: binding.providerLabel,
    connection: binding.connectionId
      ? { id: binding.connectionId, label: binding.connectionLabel || "" }
      : null,
    local: binding.origin === "platform",
  };
}

function makeBindingNode() {
  if (!state.binding) return null;
  return {
    aiVision: {
      kind: "TerminalBinding",
      summary: "The provider and optional saved connection bound to this page.",
      members: [
        { name: "provider", kind: "property", summary: "Canonical target key; local is named local." },
        { name: "providerLabel", kind: "property", summary: "Display label for the bound provider." },
        { name: "connection", kind: "property", summary: "Saved remote connection ID and label, or null." },
        { name: "local", kind: "property", summary: "Whether this page is bound to the local provider." },
      ],
      summarize: () => ({ kind: "TerminalBinding", ...bindingView() }),
    },
    ...bindingView(),
  };
}

function tabNode(tab) {
  return {
    aiVision: {
      kind: "TerminalTab",
      summary: "A visible terminal session; its methods operate on the same process shown to the user.",
      help: t("agent.help.tab"),
      members: [
        { name: "id", kind: "property", summary: "Stable tab ID; use it with tabs.get or activate." },
        { name: "position", kind: "property", summary: "Current zero-based position in the tab list." },
        { name: "title", kind: "property", summary: "Visible terminal tab title." },
        { name: "status", kind: "property", summary: "Current lifecycle status: starting, running, or ended." },
        { name: "active", kind: "property", summary: "Whether this is the selected visible terminal." },
        { name: "agentWorking", kind: "property", summary: "Whether an agent run or wait is pending on this tab." },
        { name: "run", kind: "method", signature: "run(command: string, options?: { timeoutMs?: number })",
          summary: "Run a single-line shell command and return best-effort rendered output.",
          help: t("agent.help.tab"), caution: "Executes code in the visible shell.", timeoutMs: CALL_TIMEOUT },
        { name: "screen", kind: "method", signature: "screen()",
          summary: "Read visible xterm lines, including the active TUI screen." },
        { name: "scrollback", kind: "method", signature: "scrollback(options?: { lines?: number })",
          summary: "Read recent rendered lines from the active terminal buffer.", help: t("agent.help.tab") },
        { name: "type", kind: "method", signature: "type(text: string)",
          summary: "Send literal text to the visible shell without pressing Enter.",
          caution: "Sends input to the visible shell." },
        { name: "keys", kind: "method", signature: "keys(spec: string)",
          summary: "Send one documented key to the visible terminal.",
          help: t("agent.help.tab"), caution: "Sends input to the visible shell." },
        { name: "waitFor", kind: "method",
          signature: "waitFor(textOrRegex, options?)",
          summary: "Wait for text in completed rendered terminal writes.", help: t("agent.help.tab"),
          timeoutMs: CALL_TIMEOUT },
        { name: "close", kind: "method", signature: "close()",
          summary: "Close this tab and end its terminal channel.",
          caution: "Immediately closes the visible process channel." },
      ],
      summarize: () => ({
        kind: "TerminalTab",
        id: tab.id,
        position: state.tabs.findIndex((item) => item.id === tab.id),
        title: tab.title,
        status: tab.status,
        active: tab.id === state.selected,
      }),
    },
    get id() { return tab.id; },
    get position() { return state.tabs.findIndex((item) => item.id === tab.id); },
    get title() { return tab.title; },
    get status() { return tab.status; },
    get active() { return tab.id === state.selected; },
    get agentWorking() { return (tab.pendingWaits || 0) > 0 || Boolean(tab.runPending); },
    run: (command, options) => runCommand(tab, command, options),
    screen: () => readScreen(tab),
    scrollback: (options) => readScrollback(tab, options),
    type: (text) => typeText(tab, text),
    keys: (spec) => sendKey(tab, spec),
    waitFor: (text, options) => waitForText(tab, text, options),
    close: () => closeTab(tab.id),
  };
}

const tabsNode = {
  aiVision: {
    kind: "TerminalTabs",
    summary: "The page's terminal sessions, indexed by position or stable tab ID.",
    members: [
      { name: "count", kind: "property", summary: "Number of terminal tabs on this page." },
      { name: "get", kind: "method", signature: "get(tabId: string)",
        summary: "Find a tab by its stable ID; throws when the ID is stale." },
    ],
    index: (key) => {
      const tab = typeof key === "number"
        ? state.tabs[key]
        : typeof key === "string" ? state.tabs.find((item) => item.id === key) : null;
      return tab ? tabNode(tab) : undefined;
    },
    summarize: () => state.tabs.map((tab) => ({
      id: tab.id,
      position: state.tabs.indexOf(tab),
      title: tab.title,
      status: tab.status,
      active: tab.id === state.selected,
    })),
  },
  get count() { return state.tabs.length; },
  get(tabId) {
    const tab = state.tabs.find((item) => item.id === tabId);
    if (!tab) throw new Error(t("agent.error.staleTab"));
    return tabNode(tab);
  },
};

function tabShape() {
  return `${Boolean(state.binding)}:${state.tabs.length > 0}`;
}

function refreshShape() {
  const next = tabShape();
  if (remote && next !== shape) {
    shape = next;
    try {
      remote.refresh();
    } catch (error) {
      report(t("error.agentModel", { detail: error.message }), "error");
    }
  }
}

export function publishAgentModel() {
  if (!P.aiVision?.expose || (P.view && P.view !== "main")) return;
  const model = {
    aiVision: {
      kind: "TerminalPage",
      summary: "The Terminal page's provider binding and visible terminal sessions.",
      overview: "The page's target is fixed when it opens: local, or the saved connection it was opened for. "
        + "Use tabs to inspect and control visible sessions.",
      help: t("agent.help.root"),
      members: [
        { name: "binding", kind: "property", node: true,
          summary: "The provider and saved connection bound to this page." },
        { name: "targets", kind: "method", signature: "targets()",
          summary: "List available terminal providers, saved connection IDs, unavailable providers, and ambiguities.",
          help: t("agent.help.targets"), caution: "Remote target discovery contacts live providers." },
        { name: "newTab", kind: "method", signature: "newTab(options?: { shell?: string })",
          summary: "Open a visible terminal on this page's existing binding and return its tab ID.",
          help: t("agent.help.newTab"), caution: "Opens a process in the visible terminal." },
        { name: "activate", kind: "method", signature: "activate(tabId: string)",
          summary: "Select a live tab by its stable ID." },
        { name: "tabs", kind: "property", node: true, indexable: true,
          summary: "Terminal sessions indexed by position or stable tab ID." },
      ],
      summarize: () => ({
        kind: "TerminalPage",
        binding: bindingView(),
        tabs: state.tabs.length,
      }),
    },
    get binding() { return makeBindingNode(); },
    targets: discoverTargets,
    newTab: addTab,
    activate,
    get tabs() { return tabsNode; },
  };
  remote = P.aiVision.expose(model);
  shape = tabShape();
  state.agentModelChanged = refreshShape;
}

export function teardownAgentModel() {
  dead = true;
  remote = null;
}

/** A saved connection by ID, or by its visible label when exactly one label matches. */
function findConnection(connections, wanted) {
  const byId = connections.find((item) => item.id === wanted);
  if (byId) return byId;
  const lower = wanted.toLowerCase();
  const byLabel = connections.filter((item) => String(item.label).toLowerCase() === lower);
  if (byLabel.length > 1) throw new Error(t("agent.error.ambiguous"));
  return byLabel[0] || null;
}

/**
 * Resolves an agent's { provider?, connection? } to one target. A connection alone selects its provider when
 * exactly one provider has it, so an agent can open "persephone-vm" without first reading targets().
 */
async function resolveTarget(provider, connection) {
  const validProvider = provider === undefined || (typeof provider === "string" && provider);
  const validConnection = connection === undefined || (typeof connection === "string" && connection);
  if (!validProvider || !validConnection || (provider === undefined && connection === undefined)) {
    throw new Error(t("agent.error.invalidBinding"));
  }
  const { targets, unavailable, ambiguous } = await discoverTargets();
  if (provider === undefined) {
    const hits = targets.flatMap((target) => {
      const found = target.connections ? findConnection(target.connections, connection) : null;
      return found ? [{ target, connection: found }] : [];
    });
    if (hits.length > 1) throw new Error(t("agent.error.ambiguous"));
    if (!hits.length) throw new Error(t("agent.error.unknownConnection"));
    return hits[0];
  }
  const target = targets.find((item) => item.provider === provider);
  if (!target) {
    const note = ambiguous.some((item) => item.provider === provider)
      ? t("agent.error.ambiguous")
      : unavailable.some((item) => item.provider === provider)
        ? t("agent.error.unavailable")
        : t("agent.error.unknownProvider");
    throw new Error(note);
  }
  if (target.provider === "local") {
    if (connection !== undefined) throw new Error(t("agent.error.localConnection"));
    return { target, connection: null };
  }
  if (!target.connections) {
    if (connection !== undefined) throw new Error(t("agent.error.unknownConnection"));
    return { target, connection: null };
  }
  if (connection === undefined) throw new Error(t("agent.error.connectionRequired"));
  const found = findConnection(target.connections, connection);
  if (!found) throw new Error(t("agent.error.unknownConnection"));
  return { target, connection: found };
}

async function bindResolved({ target, connection }) {
  const record = recordFor(target.provider === "local" ? "persephone" : target.provider);
  if (record.length !== 1) throw new Error(t("agent.error.ambiguous"));
  await bindTarget(record[0], connection?.id || "", false, connection?.label || "");
}

export async function bindIntentTarget(provider, connection) {
  if (state.binding) throw new Error(t("agent.error.invalidBinding"));
  await bindResolved(await resolveTarget(provider, connection));
}

export async function openIntentTab(shellId, cwd) {
  let shell = null;
  if (shellId !== undefined) {
    if (!shellId) throw new Error(t("agent.error.invalidShell"));
    const capability = await P.getCapability("terminal", {
      version: 1,
      provider: state.binding.provider,
    });
    const result = await capability.shells();
    shell = (result.shells || []).find((item) => item.id === shellId);
    if (!shell) throw new Error(t("agent.error.invalidShell"));
  }
  const tab = await openTab(
    shell?.id || "",
    shell?.label || state.binding.providerLabel,
    cwd || "",
    true,
  );
  if (!tab) {
    const error = new Error(t("agent.error.openFailed"));
    error.code = "open-failed";
    throw error;
  }
  return tab;
}

async function addTab(input = {}) {
  if (!state.binding) throw new Error(t("error.notBound"));
  if (input === null || typeof input !== "object" || Array.isArray(input)
      || Object.keys(input).some((key) => key !== "shell")) {
    throw new Error(t("agent.error.invalidTab"));
  }
  let shellId = "";
  let label = state.binding.providerLabel;
  if (input.shell !== undefined) {
    if (typeof input.shell !== "string" || !input.shell) throw new Error(t("agent.error.invalidShell"));
    const capability = await P.getCapability("terminal", {
      version: 1,
      provider: state.binding.provider,
    });
    const result = await capability.shells();
    const shell = (result.shells || []).find((item) => item.id === input.shell);
    if (!shell) throw new Error(t("agent.error.invalidShell"));
    shellId = shell.id;
    label = shell.label;
  }
  const tab = await openTab(shellId, label);
  refreshShape();
  if (!tab) throw new Error(t("agent.error.openFailed"));
  return { tabId: tab.id };
}

function activate(id) {
  const tab = getTab(id);
  activateTab(tab.id);
  return { tabId: tab.id };
}

function getTab(id) {
  const tab = state.tabs.find((item) => item.id === id);
  if (!tab || tab.status === "ended" || !tab.live) throw new Error(t("agent.error.staleTab"));
  return tab;
}

function assertNormal(tab) {
  if (tab.term.buffer.active.type !== "normal") throw new Error(t("agent.error.alternateBuffer"));
}

async function readScreen(tab) {
  getTab(tab.id);
  await waitForTabWrites(tab);
  if (!tab.live) throw new Error(t("agent.error.notLive"));
  return visibleLines(tab);
}

async function readScrollback(tab, options = {}) {
  getTab(tab.id);
  const lines = options?.lines ?? 200;
  if (!Number.isInteger(lines) || lines < 1 || lines > 5000) {
    throw new Error(t("agent.error.invalidLines"));
  }
  await waitForTabWrites(tab);
  if (!tab.live) throw new Error(t("agent.error.notLive"));
  return scrollbackLines(tab, lines);
}

function typeText(tab, text) {
  getTab(tab.id);
  if (typeof text !== "string" || text.length > 65536) throw new Error(t("agent.error.invalidText"));
  sendAgentInput(tab, text);
  return { sent: true };
}

const keys = {
  enter: "\r", "ctrl+c": "\x03", "ctrl+d": "\x04", "ctrl+z": "\x1a", tab: "\t",
  escape: "\x1b", backspace: "\x7f", up: "\x1b[A", down: "\x1b[B",
  right: "\x1b[C", left: "\x1b[D",
};

function sendKey(tab, spec) {
  getTab(tab.id);
  // Agents write "Enter" or "Ctrl+C" as often as "enter" / "ctrl+c": match case- and space-insensitively.
  const name = typeof spec === "string" ? spec.toLowerCase().replace(/\s+/g, "") : "";
  if (!Object.hasOwn(keys, name)) {
    throw new Error(t("agent.error.invalidKey", { keys: Object.keys(keys).join(", ") }));
  }
  const term = tab.term;
  let value = keys[name];
  if (["up", "down", "right", "left"].includes(name) && term.modes.applicationCursorKeys) {
    value = `\x1bO${{ up: "A", down: "B", right: "C", left: "D" }[name]}`;
  }
  sendAgentInput(tab, value);
  return { sent: true };
}

function normalizeTimeout(options) {
  const timeoutMs = options?.timeoutMs ?? 30000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > RUN_LIMIT) {
    throw new Error(t("agent.error.invalidTimeout"));
  }
  return timeoutMs;
}

function matcher(input) {
  if (typeof input === "string") {
    if (!input || input.length > 512) throw new Error(t("agent.error.invalidPattern"));
    return (text) => text.includes(input);
  }
  if (!input || typeof input !== "object" || typeof input.pattern !== "string"
      || input.pattern.length > 256 || (input.flags !== undefined && typeof input.flags !== "string")) {
    throw new Error(t("agent.error.invalidPattern"));
  }
  const flags = input.flags || "";
  if (/[^gimsuy]/.test(flags) || new Set(flags).size !== flags.length) {
    throw new Error(t("agent.error.invalidPattern"));
  }
  let regex;
  try { regex = new RegExp(input.pattern, flags); } catch { throw new Error(t("agent.error.invalidPattern")); }
  return (text) => { regex.lastIndex = 0; return regex.test(text); };
}

async function waitForText(tab, text, options = {}) {
  getTab(tab.id);
  const test = matcher(text);
  const timeoutMs = normalizeTimeout(options);
  return withWorking(tab, async () => {
    const deadline = Date.now() + timeoutMs;
    let matched = false;
    while (!matched && !dead && tab.live && Date.now() < deadline) {
      await waitForTabWrites(tab);
      if (!tab.live) throw new Error(t("agent.error.notLive"));
      const { text: current } = scrollbackLines(tab, 5000);
      matched = test(current);
      if (!matched) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return { matched, timedOut: !matched && tab.live };
  });
}

/** The row a recorded point is on now: its xterm marker's line, which tracks scrollback trimming. */
function currentRow(point) {
  const anchor = point.anchor;
  if (anchor) return anchor.isDisposed ? 0 : anchor.line;
  return (point.position || point).row;
}

function rangeText(tab, start, end) {
  const buffer = tab.term.buffer.active;
  const from = start.position || start;
  const to = end.position || end;
  const startRow = currentRow(start);
  const endRow = currentRow(end);
  const first = Math.max(0, Math.floor(startRow));
  const last = Math.max(first, Math.floor(endRow));
  const pieces = [];
  // A disposed marker means its line was trimmed from scrollback: the start of the output is gone.
  let truncated = startRow < 0 || last >= buffer.length || Boolean(start.anchor?.isDisposed);
  for (let row = first; row <= last; row += 1) {
    const line = buffer.getLine(row);
    if (!line) { truncated = true; continue; }
    const startCol = row === first && !start.anchor?.isDisposed ? from.col : 0;
    const endCol = row === last ? to.col : tab.term.cols;
    const value = line.translateToString(true, startCol, endCol);
    if (line.isWrapped && pieces.length) pieces[pieces.length - 1] += value;
    else pieces.push(value);
  }
  return { output: pieces.join("\n"), truncated };
}

async function runCommand(tab, command, options = {}) {
  getTab(tab.id);
  if (typeof command !== "string" || !command || command.length > 8192
      || /[\r\n\0\x01-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(command)) {
    throw new Error(t("agent.error.invalidCommand"));
  }
  const timeoutMs = normalizeTimeout(options);
  assertNormal(tab);
  if (tab.runPending) throw new Error(t("agent.error.runPending"));
  const integrated = Boolean(tab.opened?.shellIntegration);
  if (integrated) {
    const last = tab.markers.at(-1)?.marker;
    if (last !== "A" && last !== "B") throw new Error(t("agent.error.noPrompt"));
    if (tab.markers.at(-1)?.marker === "C" || tab.markers.at(-1)?.marker === "D") {
      throw new Error(t("agent.error.noPrompt"));
    }
  } else if (!["posix", "powershell", "cmd"].includes(tab.opened?.dialect)) {
    throw new Error(t("agent.error.unknownDialect"));
  }
  tab.runPending = true;
  run("renderTabs");
  const before = tab.markers.length;
  const buffer = tab.term.buffer.active;
  const initialRow = {
    row: buffer.baseY + buffer.cursorY,
    col: buffer.cursorX,
    anchor: tab.term.registerMarker(0),
  };
  const nonce = crypto.randomUUID().replaceAll("-", "");
  let payload = command;
  if (!integrated) {
    payload += tab.opened.dialect === "posix"
      ? `; printf '\\n__PSX_${nonce}_%s\\n' "$?"`
      : tab.opened.dialect === "powershell"
        ? `; "__PSX_${nonce}_$(if ($?) { 0 } elseif ($LASTEXITCODE) { $LASTEXITCODE } else { 1 })"`
        : ` & call echo __PSX_${nonce}_%^errorlevel%`;
  }
  sendAgentInput(tab, `${payload}\r`);
  try {
    return await withWorking(tab, async () => {
      const deadline = Date.now() + timeoutMs;
      let endMarker = null;
      while (Date.now() < deadline && tab.live) {
        await waitForTabWrites(tab);
        if (!tab.live) break;
        const recent = tab.markers.slice(before);
        if (integrated) {
          const start = recent.find((item) => item.marker === "C")
            || (recent.some((item) => item.marker === "D")
              ? { position: { row: currentRow(initialRow) + 1, col: 0 }, anchor: null } : null);
          endMarker = recent.find((item) => item.marker === "D");
          if (start && endMarker) {
            await waitForTabWrites(tab);
            if (!tab.live) break;
            const result = rangeText(tab, start, endMarker);
            const clipped = clipOutput(result.output);
            const endIndex = recent.indexOf(endMarker);
            tab.runWaitingPrompt = !recent.slice(endIndex + 1).some((item) => item.marker === "A");
            if (!tab.runWaitingPrompt) tab.runPending = false;
            return { ...clipped, exitCode: endMarker.code, timedOut: false,
              truncated: result.truncated || clipped.truncated };
          }
        } else {
          const { text: current } = scrollbackLines(tab, 5000);
          const sentinel = current.match(new RegExp(`__PSX_${nonce}_(\\d+|null)`));
          if (sentinel) {
            const lines = current.split("\n");
            const echoIndex = lines.findIndex((line) => line.includes(`__PSX_${nonce}_`));
            const sentinelIndex = lines.findIndex((line, index) => index > echoIndex
              && line.includes(`__PSX_${nonce}_`));
            if (echoIndex < 0 || sentinelIndex < 0 || sentinelIndex + 1 >= lines.length) {
              await new Promise((resolve) => setTimeout(resolve, 40));
              continue;
            }
            if (sentinelIndex <= echoIndex) {
              throw new Error(t("agent.error.uncertainBoundary"));
            }
            const output = lines.slice(echoIndex + 1, sentinelIndex).join("\n");
            const clipped = clipOutput(output);
            return { ...clipped, exitCode: tab.opened.dialect === "cmd"
              ? null : sentinel[1] === "null" ? null : Number(sentinel[1]),
              timedOut: false, truncated: clipped.truncated };
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      await waitForTabWrites(tab);
      if (!tab.live || !tab.term) throw new Error(t("agent.error.runEnded"));
      const result = rangeText(tab, initialRow, {
        row: tab.term.buffer.active.baseY + tab.term.buffer.active.cursorY,
        col: tab.term.buffer.active.cursorX,
      });
      const clipped = clipOutput(result.output);
      if (tab.live) {
        tab.runTimedOut = true;
        if (!integrated) void releaseFallbackRun(tab, nonce);
      }
      return { ...clipped, exitCode: null, timedOut: Boolean(tab.live),
        truncated: result.truncated || clipped.truncated };
    });
  } finally {
    initialRow.anchor?.dispose();
    if (!tab.runTimedOut && !tab.runWaitingPrompt) {
      tab.runPending = false;
      run("renderTabs");
    }
    refreshShape();
  }
}

async function releaseFallbackRun(tab, nonce) {
  while (tab.live && tab.runPending) {
    await waitForTabWrites(tab);
    const { text } = scrollbackLines(tab, 5000);
    const lines = text.split("\n");
    const sentinelIndex = lines.findIndex((line) => line.includes(`__PSX_${nonce}_`));
    if (sentinelIndex >= 0 && sentinelIndex + 1 < lines.length) {
      tab.runTimedOut = false;
      tab.runPending = false;
      run("renderTabs");
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function waitForTabWrites(tab) {
  return Promise.race([waitForWrites(tab), tab.closedPromise]);
}

function clipOutput(output) {
  const bytes = new TextEncoder().encode(output);
  if (bytes.length <= OUTPUT_LIMIT) return { output, truncated: false };
  let tail = bytes.slice(bytes.length - OUTPUT_LIMIT);
  while ((tail[0] & 0xc0) === 0x80) tail = tail.slice(1);
  return { output: new TextDecoder().decode(tail), truncated: true };
}

async function withWorking(tab, task) {
  tab.pendingWaits = (tab.pendingWaits || 0) + 1;
  run("renderTabs");
  refreshShape();
  try { return await task(); }
  finally {
    tab.pendingWaits = Math.max(0, tab.pendingWaits - 1);
    run("renderTabs");
    refreshShape();
  }
}
