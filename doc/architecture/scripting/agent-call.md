# Agent `call` Paths

How an agent's `call` path resolves: descriptors, events, pending calls, remote `.app` trees, timeouts, routing and result shaping.
The special nodes of the tree are in [agent-nodes.md](agent-nodes.md).

## AiVision path calls

The Persephone integration uses `ai-vision` 2.x, which contains the process-neutral descriptor
interfaces, path parser, resolver, hint builder, help search, and result shaper used by path callers.
Since 2.0 a path reaches only declared members and, below a value without a descriptor, plain data;
a call or an assignment that could not run is an error. Renderer wrappers and editor
facades implement `IAiVisible` with descriptors beside their public members; dynamic pages and
facades enumerate their own children so discovery does not probe side-effecting getters. Namespace
objects that cannot carry a descriptor use the shared instance registry.

The package also provides `dom` and `remote` entry points for UI element wiring and shape-based
hosts. Persephone imports the package's root and `dom` entry points; the internal engine and local
element helper are no longer part of the application.

The package's `$describe` path segment is the structured sibling of `$help`: it follows the same
resolver walk and returns a node descriptor as data (`path`, `kind`, `summary`, `members`, live
`children`, and any optional overview/help/identity/restriction fields). It must be the terminal
segment, is side-effect free, and can describe a restricted node without opening its descendants.
The local renderer root, remote board/page models, and main-side routing all pass this result through
the normal call result; `$help` remains the prose-oriented path for agents.

Three package features keep the hint text short. A member's `help` field holds its long-form text:
`<path>.<member>.$help` and `$describe` return it, member lists never print it. A member `group`
marks lines that print under one title; the browser, board and app-window automation members form
three groups (read, act, wait) in `browser-automation-members.ts`, printed once per MCP session and
named by one line each on every later kind that carries them (the per-session `seenKinds` set holds
the group keys, so no extra state crosses the renderer/main boundary). A shared group therefore holds
the same members on every host. A browser page adds its own groups around them: the list
`BROWSER_MEMBER_GROUPS` alone owns their order and titles, `member-groups.ts` sorts the rows by it
and fails at module load for a row without a known group. Listed live children are capped in hints and `$help`
with a "+N more" line, and a node's `childrenMore` text points to its list method; `$describe`
does not apply that cap (only `maxLength` cuts it). How to write the text itself is in
[standards/ai-vision-descriptors.md](../../standards/ai-vision-descriptors.md).

For a page with a primary content pipe, `pages[pageId].pipe` is an AiVision node. MCP path calls
and `$describe` expose its read-only `stages` and `summary` properties; stage entries identify the
provider or transformer and its current status snapshot. The MCP projection is observational only
and does not expose pipe operations or `onStatusChange`.

The renderer owns one AiVision event log per window in
`/src/renderer/scripting/ai-vision/event-log.ts`. The root `events` node is described by
`/src/renderer/scripting/ai-vision/namespaces/events.ts`; it reads retained events and waits using
the MCP call's cursor. Each forwarded `call` result is formatted against a cursor owned by the
main-process MCP server instance: it carries the newest three unseen entries and a count for older
unseen entries, then advances that session/window cursor. `recent()` reads newest-first history,
`since(seq)` reads the retained sequence range, and `wait(timeoutMs?)` waits for a newer entry with
a 50-second default and a 110-second maximum. Blocking renderer paths use a 125-second bridge
timeout, preserving the invariant renderer bound < bridge timeout < client timeout; a restarted
renderer clamps an old cursor back to the new log's sequence space.

The Board `persephone.call("events.wait")` bridge returns the resolver's plain value, so it cannot
use the MCP result envelope to advance a cursor. The host keeps a separate cursor for each board
editor, shared by its frames: its first wait starts at the event log's current tail (use `events.recent()` or
`events.since(seq)` to read history), and a wait that returns an event advances that cursor to the
event's sequence. Other board editors keep independent cursors.

The renderer producers currently record `shape-changed`, `board-reloaded`, `navigated`,
`session-locked` / `session-unlocked`, `page-activated`, `dialog-answered`, `remote-notify`, `alert-raised`, `guide-button`, and
`popup-opened` / `popup-closed` (from `BrowserPopupModel`, only for browser pages the agent may
access; the text carries the pop-up ID but never its URL).
The alert watcher subscribes to the renderer alert model during app bootstrap and forwards only
new `error` and `warning` toasts; routine `info` and `success` notifications stay out of the event
feed. Page activation is
installed with the native renderer mount lifecycle by
`/src/renderer/scripting/ai-vision/page-activation.ts`; it observes the page model's `onShow`
channel, prunes closed page ids, and reports a switch only when the old or new page was addressed
by the agent. Synchronous activation requested by the agent is suppressed, while the subscription
and its attention state are reset when the renderer mount is disposed. The event points at the
previous page and tells callers to reactivate it before geometry-dependent reads.

`shape-changed` and `board-reloaded` only say "your copy of `.app` is old", so they go to the sessions that have read
that page's model. "Read" means a walk took `editor.app`: the two editor facades note the page in `provide("app")`, on
`ModelReads` (`ai-vision/model-reads.ts`), which travels in `IAiCallContext` (also into `script.execute`, `app.call` and
a kept pending call). Main holds one set of page ids per MCP session, sends it as `knownModelPages`, and takes
`_modelReads` and `_eventCursor` off every answer. An event goes to a session when the page was known before the call,
or was read in the call and the event is newer than its start. `_eventCursor` passes the filtered events too, so they do
not come back. `events.wait()` follows the same rule; `events.recent()` and `events.since()` keep everything, and so do
the user's scripts and boards, which have no `ModelReads`.

## Help below a refused node

A `restricted` node (the window, a private page, an untrusted board, main scripts that are off) refuses every step from
it, `$help` and `$describe` included. `resolveHelpAlways` (`shared/ai-vision-refused-help.ts`), used by `aiCall` and by
the main-process branch of the `call` tool, answers a path that only asks for help: it reads `$describe` of the refused
node, keeps kind, summary, members, groups and help, and resolves the path over stand-in objects with those, adding
`Refused now: <reason>`. No member of the refused node is read. A child node that may be explained is declared by its
owner with `declareRefusedChild` (`window.screen.recording`, and `page.editor` of a browser page that lists it). A board
that is not permitted to script stays refused (its gate is the root), as are `app.call` and `persephone.call`.

A node that only exists to be read is declared with `declareHelpOnlyNode`, under its kind: `editors["browser-view"]`,
the browser page's static descriptor, readable while no page is open. Its `restricted` text says so and how to open a
page. A help path below it answers from the whole static descriptor (hidden rows included), without `Refused now`, and
names each member where it is called (`pages["<id>"].editor.<member>`). The static sub-nodes `storage`, `clock` and
`clipboard` are declared with `declareRefusedChild`, so a refused page explains them too. `editors` reaches the node
and the registry entry of every other editor through `index()`; it lists the browser node as a restricted child, which
`helpSearch` shows and does not enter. With `index()`, a name in brackets no longer reaches a member, so the registry
answers its own member names there itself.

An agent's call that passes an option name its member does not know keeps its result and gains the envelope's
`warning` (`Unknown option "tiemout" for click. Did you mean "timeout"?`), also next to an error and on a pending answer.
`ai-vision/call-options.ts` owns the names, a table by member path typed from the `.d.ts` methods; `aiCall` asks it once,
from the path and the arguments only. It does not walk the tree (a second walk runs getters again) and never prints a
value. A path the library refused (`reason`) gets no warning; `app.call` and boards use `resolveAiCall` and get none.

## Pending calls

`PendingCallRegistry` (`ai-vision/pending-calls.ts`) owns the run ids, the race between result, dialog and
time, expiry and reading for every forwarded call. `script.execute` and `script.result(runId, { timeoutMs? })`
answer "pending" themselves; every other call is raced in `aiCall` and answers
`pending` with a `runId` when it opens a dialog or runs past its limit. That limit is `pendingAfterFor`
(`shared/automation-timeouts.ts`): 25 seconds under the default 30-second bridge window, or two seconds before a
declared window ends; main sends it as `pendingAtMs`, an absolute time. A running entry is never removed. A finished one is
freed five minutes after completion, at most 32 finished entries are kept per pool, reading does not remove it, and a
stored error is thrown again. Toast answers have a pool of their own, so they push out no other result. A call's `ScriptContext` is disposed when the call ends, not when the answer
leaves. A script result cut at `maxLength` is kept too and returns its `runId`, so `script.result` with a larger
`maxLength` reads the rest without running the script again. Results exist only in the window that ran the call.

Two kinds of dialog end the wait with the reason `dialog`: a Persephone dialog in `dialogsState`, and a web page
dialog left open by the browser dialog policy `manual`. For the second, `aiCall` and `script.execute` of an agent
create a `PageDialogScope` per run; it travels in `IAiCallContext` to `BrowserEditorFacade`, which adds each driven
tab, and the kept entry holds it so that `script.result` sees a second dialog. `attention.ts` words the section:
the page's text is one quoted line (`shared/page-dialog-text.ts`), never in `_meta`. A dialog on a tab that the run
did not drive ends nothing. The user's scripts, `app.call` of a user script and boards create no scope.

An agent's own `call` reads `ui` through `ai-vision/call-ui-view.ts` (`AiRoot.ui`, chosen by the `delivery` slot
that only `aiCall` sets): `ui.notify` raises the toast and answers `{ key, runId }` at once, and the toast's answer
is kept as a pending call. Scripts, boards and `app.call` use the script view, whose promise settles when the toast
closes.

Two more rules of an agent's answer: `aiCall` removes Electron's IPC framing from the final `error`
(`stripIpcFraming` in `shared/utils.ts`; `convertToText` does the same for a script's error text), so a new IPC
method needs no line of its own. A writable member or text argument of the script API that takes a fixed type checks
it with `assertValueType` (`shared/value-type.ts`), so `call` and scripts get the same message.

## Remote AiVision trees

Remote object models are mounted only at `pages[i].editor.app`. A board's main frame publishes a
serializable shape through `persephone.aiVision.expose(root)`; `BoardAiVisionChannel` owns the shape,
transport registration, and request routing to the owning frame. `BoardEditorFacade` builds the
host-side proxy only after the board is trusted and registered. Board element declarations are
answered inside their owning frame, and a declaration with a secondary-view `view` causes that
frame to be mounted before the request is sent. Secondary frames do not publish separate roots.

The board registration has an explicit lifecycle. The initial `expose()` and any new remote after a
reload or second `expose()` arrive as an `aiVision.register` message with `reason: "register"`; the same
remote's `remote.refresh()` arrives as `reason: "refresh"`. The host stores two generations: `token`
changes for every registration and is the proxy-cache/shape-generation key, while `incarnation`
changes only for a new remote and validates requests that are already in flight. Consequently a
refresh rebuilds `pages[i].editor.app` from the new shape, records a `shape-changed` event when the shape differs, and does
not reject a request using the same live remote; a reload or replacement rejects it and the caller
must read `.app` again. A trusted board's `remote.notify(text)` records a rate-limited
`remote-notify` event with board attribution; it is separate from the board's user-facing toast.

A browser page may publish the same package remote through `window.__aiVision`. After a completed
cross-document load, `BrowserPageRemote` probes only pages allowed by the existing private-page
gate and caches a shape by browser tab and document generation. `BrowserEditorFacade` exposes it as
`.app` when present; navigation, reload, tab switching, closing, and disposal invalidate the cached
binding. Page-authored nodes are labelled with a `page:` kind prefix and an origin note, and remain
confined to `.app` rather than the page or application overview.

For participating browser pages, the CDP service installs the AiVision binding only for the
access-gated browser probe. `/src/main/cdp/cdp-ai-vision-binding.ts` filters `Runtime.bindingCalled` to the
AiVision binding before the signal enters the existing browser event route. The binding makes a
page's `refresh()` visible; lazy version revalidation remains the correctness check before each
remote request.

The Board and browser facade transports use the same timeout precedence: per-call `timeoutMs`, the
remote method's declared `timeoutMs`, the session-only `boards.callTimeoutMs`, then the 30-second
built-in fallback. The shared helper in `/src/shared/ai-vision-timeout.ts` resolves the level, while
the host emits the timeout error with the full agent path. The `boards.callTimeoutMs` setting is in
renderer memory and also bounds browser-page `.app` calls; it is not persisted.

The MCP `call` tool has a separate main-to-renderer IPC deadline. For paths into
`pages[i].editor.app`, main gives the renderer the per-call `timeoutMs` plus five seconds, or 125
seconds when the caller omits it. This leaves time for the renderer's policy to honor a method's
declared timeout, the session setting, or its 30-second fallback and return its own result. Other
forwarded calls continue to use the renderer bridge's 30-second default (with existing longer
deadlines for blocking calls and automation waits).

The deadline for automation waits comes from `classifyCall` in `src/shared/ai-vision-call-policy.ts`, the one owner
of forwarded-call member facts. Wait members (`waitFor`, `waitForSelector`, `waitForNavigation`, `waitForURL`,
`waitForResponse`, `waitForDownload`, `navigateAndWait`, `back`, `forward`, `reload`, `wait` and the Playwright
aliases) declare `wait: callWaitPolicy("<member>")` on their descriptor rows; the policy reads the requested wait from
the call arguments for every page spelling (`page`, `pages[i]`, `pages.activePage`, a call written in the path) and
`window.screen`, and the bridge allows that wait plus five seconds, never less than the 30-second default and at most
600 seconds. The same classifier decides whether the renderer waits for startup restore before resolving a path
(`call-command.ts`). `toAgentMember` strips the policy fields so `$describe` output is unchanged.

`CALL_PATH_POLICY` in the same file holds facts about full paths from the renderer root: `ownsPendingState`
(`script.execute`, `script.result` answer "pending" themselves and skip the generic race) and fixed bridge windows
for members that block until the user or an event answers (`events.wait`, `ui.guide.step`, `ui.guide.end`).

Every `call` result also carries a structured `_meta` next to its text blocks, so a client never has to parse the
prose. `buildCallMeta` (`src/main/mcp/tools/call-result-meta.ts`) writes `persephone/blocks` (the role of each content
block), `persephone/resultType`, and, when they apply, `persephone/pending`, `persephone/attention` (text plus items
stamped with their window index by `fillWindowIndex`; native attention is merged by `mergeAttention`),
`persephone/truncated` and `persephone/error` (the error code). The key names, wire types and the validated reader
`readCallMeta` live in `src/shared/mcp-result-type.ts`; the test runner reads them through it and keeps the prose parse
only as a fallback for apps that send no `_meta`. The request log and the runner redact sensitive members
(storage, clipboard, init-script source) through the one classifier in `ai-vision-call-policy.ts`.

## Routing and results

For renderer routes, the MCP `call` tool builds a fresh `ScriptContext` and resolves paths through
`AiRoot`; the main process separately resolves process-owned `windows`, `main` and `guides` paths
before forwarding renderer paths. The renderer root lists those three names only so the overview
is complete. `AppWrapper.call(path, options?)` uses the same resolver and renderer descriptors but
is rooted in the current script's page context, with hints disabled and JSON-safe results; it does
not route `main.*`, `windows[i]` or `guides`.
The Board `persephone.call()` surface is similarly page-scoped to the Board's hosting page, checks
trust for every request, and returns only shaped values. Before forwarding, the main-process board
RPC routes the path (`src/main/board-host/rpc/main-owned-call.ts`): `guides` paths are answered in
main against a guides-only root, after the same `appScripting` grant check; `main` and `windows`
reject as MCP-only. The main-owned root names, who may reach them (MCP only, or MCP and a board) and how
main routes them (local, or per window) are declared once in `src/shared/ai-vision-main-roots.ts`; the
call router, the board router, the main and board root descriptors, the renderer root hint and
`AppWrapper.call()`'s refusal all read that table. Use the MCP call path for main-process diagnostics or the settings-gated
`main.script.execute(code)` branch.

The MCP call tool keeps its `seenKinds` hint-deduplication set in the MCP server closure, so it is
shared by calls in one session while the renderer remains stateless. With automatic hints, a
descriptor kind's member list is sent once per session, in a hint or in `$help` (`hint.seen` and `seen` of the
answer say which); after that `$help` prints the member names only, and `hints: "always"` repeats the lines. Live
children are still handled by the resolver. A call with an omitted or empty path clears that set
before resolving, making the root call an orientation/reset operation after a client-side context
compaction. The root's overview is prose orientation, while its member list comes from the normal
descriptor hint, so it is not duplicated in `AiRoot`'s root overview.

Returned AiVision nodes provide a live canonical identity when one exists, so hints for a newly
created page address `pages["<id>"]` rather than the method that returned it. Identity-less nodes
still expose their children with relative paths. Result shaping applies `maxLength` to top-level
strings and structured arrays/objects; structured truncation keeps short entries whole, cuts long ones and reports
`shown` and `total` alongside the bounded result.

## Agent tips

Each MCP transport owns an `AgentTipsRegistry` in main. Forwarded MCP calls opt into a request-scoped renderer collector, including completed `script.execute` runs; ordinary scripts and board calls do not. Private observation metadata crosses IPC only to the owning session and is removed from request logs and MCP output. Pending runs discard their collector. Guide reads suppress the suggestion, and transport close disposes the registry.
