# US-2603: Terminal board: links, order of the exit message, `run` after a resume

**Epic:** [EPIC-280](../../epics/EPIC-280.md)
**Findings:** BRD-B18, BRD-B19, BRD-B20 and the `terminal` small items of [13-bundled-boards.md](../../reviews/code-review-2026-12-24/13-bundled-boards.md)
**Implement after:** US-2601 (it changes `src/terminal-host/screen-mirror.ts` at the same time).

## Goal

OSC 8 links open and show their real target, the exit message stands after the last output, an agent can `run` in a resumed
terminal, Restart keeps the place and the start folder, and dead code of the board goes.

## Background

All paths are under `assets/boards/terminal/` unless they start with `src/`.

Verified in the code:

- **BRD-B18 (confirmed).** `terminal-tab.js` `createTerminal` gives no `linkHandler`. xterm 6.0.0 `OscLinkProvider` then uses its
  default: `confirm()`, then `window.open()` without a URL (main denies it). `allowNonHttpProtocols` is not set, so only
  `http:` / `https:` OSC 8 targets become clickable. The OSC provider is registered in xterm's core, before the web-links addon, so
  it wins when both match.
- **BRD-B19 (confirmed, reproduced with `@xterm/headless`).** `writeOutput` gives xterm one chunk at a time through
  `tab.outputQueue`. `writeAfterOutput` calls `term.write` directly, so its text goes in front of every chunk that is not yet
  submitted. With 20 queued chunks the exit line became line 0.
- **BRD-B20 (confirmed).** A resume resets the terminal and `tab.markers`; the screen of `SerializeAddon` has no OSC 133, so
  `agent-model.js` `runCommand` refuses until the next prompt.

Every place that writes to `tab.term`: `writeOutput`, `writeAfterOutput` (`onExit`, `onTerminalError`, `onChannelClose`
"closed"), `onChannelClose` "channel-detached" (direct `write`), `endTab` (direct), the catch of `openTab` (direct),
`createRestoredTerminal` (direct), `session-resume.js` `showRestored` and `showGone` (direct), and `tab.term.reset()` on
`opened.resumed`. `term.paste` and `term.resize` are not output and stay.

### Decision: the last marker comes at the end of the replayed screen, not in `opened`

The epic design says that the host reports the marker in `opened`. That does not work: `opened` is sent **before** the screen
chunks, and nothing tells the board which `output` message is the last one of the screen. So the board cannot set the marker "after
the screen was drawn" without a new message or a character count.

Smallest change: the **screen mirror** appends the last marker (`ESC ] 133 ; X BEL`) to the string that `snapshot()` returns. The
board's own OSC 133 handler puts it at the cursor, in stream order. Then `session.ts`, `terminal-messages.ts`, the message types and
the board's marker code do not change. Another provider that does not replay a marker keeps today's behavior (`run` refuses until the
next prompt). A shell without integration printed no marker, so nothing is appended.

`run` keeps its rule in every case: last marker `A` or `B`: allowed. `C` (a command runs, also a full-screen program) or `D` (the
prompt is not printed yet): refused; `A` and `B` follow live. In the alternate buffer `assertNormal` refuses as today.

## Implementation plan

### 1. Screen mirror remembers the last marker: `src/terminal-host/screen-mirror.ts`

Keep what US-2601 added. Add only:

```ts
/** The last shell-integration marker (OSC 133 A, B, C or D) that was parsed; empty without integration. */
private lastMarker = "";

// constructor, after the serializer is loaded:
this.term.parser.registerOscHandler(133, (data) => {
    const marker = data.split(";", 1)[0];
    if (/^[ABCD]$/.test(marker)) this.lastMarker = marker;
    return false;
});

// snapshot():
return new Promise((resolve) => this.term.write("", () => resolve(this.serializer.serialize()
    + (this.lastMarker ? `\u001b]133;${this.lastMarker}\u0007` : ""))));
```

Change the comment of `snapshot()`: the screen ends with the last marker, so a consumer knows where the shell is. The parser handles
a marker that is split over two writes (checked). `sendScreen` may split it over two messages; the board's parser handles that too.

### 2. One queue for every text: `terminal-tab.js`

Owner of the rule "nothing overtakes output": two new functions in `terminal-tab.js`. No other code calls `term.write` or
`term.reset`. Remove `writeTerminal` and `writeAfterOutput`.

```js
/** Runs `apply(done)` after everything queued before it. A closed or torn-down tab (generation -1) is skipped;
 *  a restored tab (generation 0) is written. It never rejects, so one failure cannot stop the queue. */
function enqueueScreen(tab, apply) {
  tab.outputQueue = tab.outputQueue.then(() => new Promise((resolve) => {
    if (tab.generation < 0 || !tab.term) { resolve(); return; }
    try { apply(resolve); } catch { resolve(); }
  }));
  return tab.outputQueue;
}

/** The only way the board puts text on a terminal. */
export function queueText(tab, text) {
  return enqueueScreen(tab, (done) => tab.term.write(text, done));
}
```

- `writeOutput`: keep the `outstanding` / pause logic; replace the chain by
  `void enqueueScreen(tab, (done) => tab.term.write(data, () => { ...today's isCurrent block...; done(); }));`.
- `onMessage`, `resumed === true`: replace the direct reset by
  `void enqueueScreen(tab, (done) => { tab.term.reset(); for (const m of tab.markers.splice(0)) m.anchor?.dispose(); done(); });`.
- `onExit` and `onTerminalError`: `void queueText(tab, "...").then(() => { <today's callback body, with its isCurrent check> });`.
  A channel close that follows at once still sets `ended` / `live = false` immediately, as today; `exitReceived` is already true there.
- `onChannelClose` (both branches), `endTab`, the catch of `openTab`, `createRestoredTerminal`: `void queueText(tab, "...")`.
- `session-resume.js` `showRestored` / `showGone`: import `queueText` from `./terminal-tab.js` and use it.

A `term.dispose()` with a write in flight can leave the queue unresolved. This is harmless: the tab is gone, and the agent code
already races the queue against `tab.closedPromise`. `waitForWrites` still returns `tab.outputQueue` and now covers every text.

### 3. OSC 8 links: `terminal-tab.js`, new `link-hover.js`, `style.css`, `tab-list.js`

New `link-hover.js` (the only owner of the tooltip):

```js
const MAX_SHOWN = 300;
let box = null;

/** The real target of an OSC 8 link, next to the pointer. `href` shows punycode hosts and encoded direction marks. */
export function showLinkHover(event, url) {
  if (!box) { box = document.createElement("div"); box.id = "link-hover"; document.body.append(box); }
  let target = url;
  try { target = new URL(url).href; } catch { /* Shown as printed. */ }
  box.textContent = target.length > MAX_SHOWN ? `${target.slice(0, MAX_SHOWN)}…` : target;
  box.hidden = false;
  const { width, height } = box.getBoundingClientRect();
  const below = event.clientY + 18;
  box.style.left = `${Math.max(8, Math.min(event.clientX, window.innerWidth - width - 8))}px`;
  box.style.top = `${below + height <= window.innerHeight - 8 ? below : Math.max(8, event.clientY - height - 10)}px`;
}

export function hideLinkHover() { if (box) box.hidden = true; }
```

Set `left`/`top` to `0px` before measuring, so an old position near the right edge does not narrow the box.

In the `Terminal` options of `createTerminal`:

```js
linkHandler: {
  activate: (_event, url) => { hideLinkHover(); activateLink(url); },
  hover: (event, url) => showLinkHover(event, url),
  leave: () => hideLinkHover(),
},
```

- `allowNonHttpProtocols` stays off (decision): OSC 8 targets with `file:` (`ls --hyperlink`) or another scheme stay plain text, with
  no dead pointer cursor. `http` and `https` go through `activateLink` to `openRawLink`. A single click opens, as today.
- Call `hideLinkHover()` also in `closeTab`, `teardownAll` and `tab-list.js` `renderApp` (a tab switch gives no `leave`).

`style.css`:

```css
/* The target of an OSC 8 link (link-hover.js). */
#link-hover { position: fixed; z-index: 20; max-width: min(640px, calc(100vw - 16px)); padding: 4px 8px; border: 1px solid var(--p-border-light, #444); border-radius: 4px; color: var(--p-text, #ddd); background: var(--p-panel, #252526); box-shadow: 0 4px 16px #0006; font-size: 12px; line-height: 16px; overflow-wrap: anywhere; pointer-events: none; }
#link-hover[hidden] { display: none; }
```

No new message.

### 4. Restart keeps the place and the start folder

- `terminal-tab.js` `makeTab`: add `cwd: ""`. `restoredTab`: `cwd: typeof saved.cwd === "string" ? saved.cwd : ""`.
- `openTab(shellId = "", label = "", cwd = "", discardFailed = false, at = state.tabs.length)`: set `tab.cwd = cwd` and replace
  `state.tabs.push(tab)` by `state.tabs.splice(at, 0, tab)`.
- `restartTab`: read `const index = state.tabs.indexOf(tab); const cwd = tab.cwd;` before `closeTab`, then
  `return openTab(shellId, label, cwd, false, index);`.
- `page-state.js`: `snapshot()` adds `cwd: tab.cwd || ""`; `validState` accepts `tab.cwd === undefined || typeof tab.cwd === "string"`.
  Version stays 1 (an older state has no `cwd`). So the folder also survives a restart of the app.

The folder is the one the tab was opened in, not the folder after a later `cd`.

### 5. Small items

- **Unused messages.** Remove `provider.remote`, `action.chooseShell`, `shell.default`, `error.shells` and `agent.help.activate` from
  all 18 files in `lang/` (the board's own packs; `assets/languages` has nothing of this board). Keep each file's line endings. No
  code uses these keys (checked).
- **`error.tabClosed`** is in no pack and never shown: in `closeTab` use `new Error("Tab closed.")`.
- **Serialize addon.** Remove `SerializeAddon` from the destructuring and the `serialize` block in `loadAddons` (`terminal-tab.js`);
  from `scripts/terminal-xterm-entry.js`; from `packages` in `scripts/build-terminal-lib.mjs`. In that script also list in
  "Locked versions" only the names of `packages` (today it lists every `@xterm/` entry, also headless). Delete
  `lib/LICENSE-addon-serialize`, then run `node scripts/build-terminal-lib.mjs` (installed versions match `VERSION.txt`; no
  `npm install`). Commit result: `lib/terminal-vendors.js`, `lib/VERSION.txt`. `package.json` keeps `@xterm/addon-serialize`: the
  host uses it.
- **`THIRD-PARTY-NOTICES.md`:** remove the serialize row and correct the rebuild sentence (today it names a script and folder that do
  not exist): "Rebuild with `node scripts/build-terminal-lib.mjs` from the Persephone repository root."
- **Theme accent** (`theme.js`): a helper that gives any CSS color an alpha, used for the four `${...}66/88/33/55` values:

```js
let probe = null;
/** `color` with the two-digit hex `alpha`, for any CSS color form; `fallback` when the canvas cannot read it. */
function withAlpha(color, alpha, fallback) {
  probe ||= document.createElement("canvas").getContext("2d");
  probe.fillStyle = fallback;
  probe.fillStyle = color;          // an invalid value leaves the fallback
  const value = String(probe.fillStyle);
  if (/^#[0-9a-f]{6}$/i.test(value)) return `${value}${alpha}`;
  const rgb = value.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!rgb) return `${fallback}${alpha}`;
  return `#${rgb.slice(1).map((part) => Number(part).toString(16).padStart(2, "0")).join("")}${alpha}`;
}
```

  Fallbacks: `#4daafc` for the accent, `#d4d4d4` for the foreground (both already in the file).
- **Version:** `board-manifest.json` `"version": "1.0.2"`. No new bridge member, so `minBridgeVersion` and `minAppVersion` stay and
  there is no `BOARD_BRIDGE_VERSION` change.
- **Multi-line paste question:** not part of this task; it has a row in [backlog.md](../backlog.md) (User Experience).

### 6. Documents

- `doc/architecture/capabilities.md` (section "Provider-neutral `terminal@1` capability", after the sentence with `resumed: true`): "The
  replayed screen should end with the last OSC 133 marker that the provider saw, so the consumer knows whether the shell is at a
  prompt."
- `assets/guides/boards/services-and-capabilities.md` (after "Attach sends the serialized screen and scrollback before live output"): the
  same rule, plus: "Without it, the bundled Terminal board's `run` refuses until the shell prints its next prompt."
- `doc/architecture/key-files/boards-host.md`, row of the local terminal host: the screen mirror also keeps the last OSC 133 marker.
- `assets/guides/editors/terminal.md`: a new section "Tabs, links and keys": Restart opens the shell in the same place of the list and
  in the start folder; a right click pastes at once (also several lines); a click opens a web link, and a link with other text shows
  its target on hover; Ctrl+Shift+C copy, Ctrl+Shift+V paste, Ctrl+Shift+T new terminal, Ctrl+Shift+PageUp / PageDown previous or
  next terminal, Ctrl+Shift+F find, Ctrl+Up / Ctrl+Down on a focused tab row moves it, Delete closes it.

### No change needed

`src/terminal-host/session.ts`, `session-output.ts`, `terminal-messages.ts`, `TerminalService`, `agent-model.js` (the `run` rule),
`binding.js`, `app.js`, `toolbar.js`, `settings.js`, `shell-menu.js`, `assets/languages/`, published provider boards.

## UI tests

In `integration-test/tests/boards/bundled/terminal.test.mjs`, with `requires: ["launch", "windows"]`. Open the page as the existing
test "opens a shell in the requested folder" does (`capabilities["terminal.session"].open` with a fixture `cwd`), close it in
`finally`. Add one local helper for "run when the prompt is idle" (the retry loop that the existing test has). For what the agent
model cannot read (an ended tab, the pointer), use `editor.evaluate` in the board frame:
`const { state } = await import(new URL("./board-context.js", location.href).href);`. Use `pages[id].editor.app` for all other steps.

1. **"an agent can run in a resumed Terminal tab after a board reload"** (B20). `tabs[0].run("echo us2603-before")`;
   `editor.reload()`; wait until `editor.app.tabs[0].status` is `running`; then `tabs[0].run("echo us2603-after")` with the retry
   loop (30 s). Expect the output to contain `us2603-after`. Unfixed: every try fails with "has not reported an idle prompt".
2. **"the exit message stands after the last output"** (B19). After a first `run` (idle prompt), make output processing slow so the
   order is certain: in the frame, `const term = state.tabs[0].term; const write = term.write.bind(term);
   term.write = (data, done) => setTimeout(() => write(data, done), 50);`. Then `tabs[0].type(...)` with
   `node -e "for(let i=0;i<8000;i++)console.log('us2603 line '+i)"; exit` and `\r`. Wait until the frame reads
   `state.tabs[0].status === "ended"` and `outputQueue` has resolved. Read the buffer: the last non-empty line is the exit message
   (`t("state.exitedCode", { code: 0 })` in brackets) and `us2603 line 7999` is above it. Unfixed: the exit line is inside the output.
3. **"an OSC 8 link shows its target and opens it"** (B18). `run` this command:
   `node -e "process.stdout.write('\x1b]8;;https://example.invalid/us2603\x07us2603-link\x1b]8;;\x07\n')"`. In the frame: replace
   `window.confirm` with a counter that returns false and `window.persephone.openRawLink` with a recorder that resolves (nothing may
   open a browser). Find the printed `us2603-link` cell (buffer row minus `viewportY`, column; cell size = `.xterm-screen` rectangle
   divided by `cols` / `rows`), dispatch `mousemove` there on `.xterm-screen`, expect `#link-hover` to be visible with the URL; then
   `mousedown` and `mouseup`; expect the recorder to hold exactly the URL and the confirm counter to be 0. Unfixed: no tooltip, one
   confirm, nothing opened.
4. **"Restart keeps the place in the list and the start folder"**. Open with a fixture `cwd`; `newTab()`; `tabs[0].type("exit\r")`; wait for
   `ended`; in the frame click the first `.tab-row`, then `(await import(new URL("./board-context.js", location.href).href)).run("restartSelected")`.
   Wait for two running tabs; the restarted one is at position 0 and `tabs[0].run("pwd")` prints the fixture folder name. Unfixed: the
   new terminal is last and starts in the home folder.

No test for the dead messages and the serialize addon (nothing to observe; `npm run lint`, `npm run -s i18n:check` and test 3 load the
rebuilt bundle) and none for the theme accent (needs a custom theme; check by hand in the smoke test).

## UI test results on the unfixed code (2026-12-24)

The four tests are written. Each was run alone on the dev target before any source change. All four failed for the expected reason.

| Test | Result on the unfixed code |
|------|----------------------------|
| an agent can run in a resumed Terminal tab after a board reload | failed: `run` refused for 30 s with "Shell integration has not reported an idle prompt" |
| the exit message stands after the last output | failed: the exit line is there, but it is not the last line (`exitIsLast: false`) |
| an OSC 8 link shows its target and opens it | failed: no tooltip, one `confirm`, nothing opened. ConPTY passes OSC 8 through |
| Restart keeps the place in the list and the start folder | failed: the new terminal is at position 1 and does not start in the folder |

## Concerns

- `SerializeAddon` does not keep OSC 8 hyperlinks: after a resume, old links are plain text. Not in the review, not fixed here.
- Test 3 assumes that ConPTY passes OSC 8 through. If the link is not in the buffer, print it with `term.write` from the frame and
  say so in this document.
- A click with any mouse button on a link activates it (xterm), so a right click on a link also pastes. It is today's behavior for
  plain links and stays.

## Acceptance criteria

- A click on an OSC 8 `http(s)` link opens it through Persephone with no question; hover shows the target.
- `[Process exited ...]` and every other board message stand after all output received before them.
- After a board reload or window reload, `run` works in an idle integrated shell of the local provider.
- Restart keeps the list position and the start folder, also after an app restart.
- `npm run typecheck`, `npm run lint`, `npm run -s i18n:check` (every pack complete, exit code 0) pass; the four tests pass.

## Progress

- [x] 1 mirror marker
- [x] 2 one queue
- [x] 3 links
- [x] 4 restart
- [x] 5 small items and library rebuild
- [x] 6 documents
- [x] tests written and run on the unfixed code
- [ ] tests run on the fixed code (by the epic owner)

Differences from the plan: `snapshot()` keeps the disposed check and the `try` that US-2601 added; the marker is added inside
that `try`.

## Files changed

| File | Change |
|------|--------|
| `src/terminal-host/screen-mirror.ts` | last OSC 133 marker at the end of the screen |
| `assets/boards/terminal/terminal-tab.js` | one queue, `linkHandler`, `cwd`, restart, serialize and `error.tabClosed` out |
| `assets/boards/terminal/session-resume.js` | use `queueText` |
| `assets/boards/terminal/link-hover.js` | new |
| `assets/boards/terminal/tab-list.js` | hide the tooltip on render |
| `assets/boards/terminal/style.css` | tooltip |
| `assets/boards/terminal/page-state.js` | persist `cwd` |
| `assets/boards/terminal/theme.js` | `withAlpha` |
| `assets/boards/terminal/lang/*.json` (18) | five unused keys out |
| `assets/boards/terminal/board-manifest.json` | version 1.0.2 |
| `assets/boards/terminal/lib/`, `THIRD-PARTY-NOTICES.md` | rebuilt without serialize |
| `scripts/terminal-xterm-entry.js`, `scripts/build-terminal-lib.mjs` | serialize out, version list |
| `doc/architecture/capabilities.md`, `doc/architecture/key-files/boards-host.md` | screen ends with the marker |
| `assets/guides/boards/services-and-capabilities.md`, `assets/guides/editors/terminal.md` | contract; tabs, links and keys |
| `integration-test/tests/boards/bundled/terminal.test.mjs` | four tests |
