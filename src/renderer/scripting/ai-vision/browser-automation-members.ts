import type { IAiMemberGroup } from "ai-vision";
import { callWaitPolicy, type IPersephoneAiMember } from "../../../shared/ai-vision-call-policy";

/** Key of the shared automation member group carried by browser pages, boards and `window.screen`. */
export const AUTOMATION_GROUP = "automation";

/**
 * The group header: printed once per session above the full member lines, and on the compact
 * line that later hosts print instead. Every host declares this same title.
 */
export const AUTOMATION_MEMBER_GROUPS: readonly IAiMemberGroup[] = [{
    key: AUTOMATION_GROUP,
    // Not a path segment: an identifier-like title was read as `<host>.automation.<member>` (EPIC-224 after-run).
    title: "Shared automation methods, called on this node itself (e.g. <this path>.snapshot()); locators and \"…\" options: click.$help",
}];

/** The one statement of the common options and the locator grammar, shown by `click.$help`. */
const LOCATOR_GRAMMAR = `"…" in a signature stands for the common options: nth (zero-based; actions pick among the
visible matches, reads among all matches), timeout (ms), force (skip actionability checks), synthetic
(legacy DOM events, where the member's help names it) and tabId (a browser tab, an owned pop-up or a board frame; window.screen has
none). Each member's $help lists its options.

Locator grammar (every member that takes a locator, target, source or destination):
- String: CSS (also css=), or an engine step: text=, role=, label=, placeholder=, testid=, title=, alt=.
  role= uses Chromium accessibility role/name: role=button[name="Save"]. Names normalize whitespace;
  unquoted or plain-quoted values are case-insensitive substrings, "value"s is case-sensitive exact,
  /pattern/flags is a regex. State filters: [checked] [disabled] [expanded] [level] [pressed] [selected];
  ignored accessibility nodes are excluded unless [include-hidden]. text="..." (quoted) is exact and
  case-sensitive after whitespace normalization; unquoted text= is a case-insensitive substring; nested
  visible text matches prefer the smallest element. testid= matches data-testid exactly.
- Chains: step >> step, e.g. role=dialog >> role=button[name="Save"]. Each step may end with
  :has-text("...") or :visible. A signed nth=N step picks from the raw ordered matches, hidden ones too.
- Frames: frame=<step> enters an <iframe> and the steps after it run inside: frame=#pay >> role=button. The
  step is CSS or an engine (frame=title="Payment", frame=ref=e12); chain it for nested frames; nth= right
  after it picks one of several. A selector without frame= reads the main frame only.
- Ref scope: a leading ref=e12 step scopes a string to a snapshot element, in any frame, and must be the
  first step: ref=e40 >> role=button[name="Delete"].
- Object: exactly one of role, label, placeholder, testId, title, alt, text, selector, plus name, exact,
  within, hasText, visible, nth. Example: { role: "button", name: "Save", within: { ref: "e12" }, nth: -1 }.
  A regex name is { regex, flags? } (JSON-safe).
- Shadow DOM: every engine enters open shadow roots (never closed ones) and CSS combinators cross them
  (x-card button). nth and query order: a host, its light children, then its shadow content.
- Snapshot ref: { ref: "e12" }, never a bare "e12". A direct ref keeps its frame, including joined
  cross-origin iframe content.
Strictness, actions (click, hover, type, select, check, drag, …): more than one visible match fails at once. Narrow
the locator, use a ref, or pass { nth } (zero-based, counted after visibility filtering).
Strictness, reads: hidden matches count too (as in Playwright). isVisible, isEnabled, isChecked, innerText and
boundingBox fail on more than one match of any kind; { nth } (zero-based) picks from all matches. count, allInnerTexts
and query take every match, or the one { nth } picks. getText, getValue, getAttribute, getHtml, exists and waitFor use
the first match. snapshot root, waitFor selector and waitForSelector take every locator form.`;

/**
 * Members shared by browser pages, boards and `window.screen`. Each host's own text states only its
 * differences (coordinate space, what it does not support).
 */
export const BROWSER_AUTOMATION_MEMBERS: readonly IPersephoneAiMember[] = ([
    {
        name: "snapshot", kind: "method",
        signature: "snapshot(options?: { root, interactive, maxNodes, maxChars, values, … })",
        summary: "Accessibility tree, a ref per line (pass as { ref: \"e12\" }); shows field values.",
        help: "Options: root, interactive, maxNodes, maxChars, values, tabId. interactive: true keeps interactive nodes and their ancestors (it can return an empty string when there are none); root (any locator or { ref }, also a ref inside a frame) narrows a large tree; a selector enters a frame with a frame= step. The content of a frame is indented below its frame line, and [content not shown: …] names a frame that was not read. A frame number (f1-) stays while the frame lives. maxNodes and maxChars bound the output (default 18,000 chars, under the 20,000-char call result cap); a shortened result ends with the omitted dialogs/landmarks and a recovery hint. A result may begin with # <overlay> when a modal covers the page. values: false leaves field values and editable text out. Password fields are masked; a password switched to plain text is recognized only by its autocomplete, name or id.",
    },
    {
        name: "click", kind: "method",
        signature: "click(locator, options?: { button, clickCount, modifiers, position, hoverFirst, checkClick, nativeMenu, … })",
        summary: "Trusted click; several visible matches fail unless { nth } (zero-based) picks one.",
        help: `Options: button, clickCount, modifiers, position, hoverFirst, checkClick, nativeMenu, nth, timeout, force, synthetic, tabId. Trusted CDP mouse input; actionability failures retry for up to 5 s, and targets scroll within nested containers first (a still-clipped point names the clipping container in the timeout). Returns once the event is dispatched, not after the page's handlers finish: wait for the expected state. position is relative to the element's border-box top-left. force skips actionability checks, but the click still lands on whatever is on top at that point. hoverFirst (default true) hovers once after a not-visible result. checkClick (default true on browser pages and boards) reports a trusted left click that dispatched no click event; pass false for pages that act on press. Right-clicks suppress Persephone's browser context menu while page contextmenu handlers still run; nativeMenu: true shows it (browser pages). Under the browser dialog policy \"manual\", a call that opens a dialog returns at once: pending, with the dialog and a runId.\n\n${LOCATOR_GRAMMAR}`,
    },
    { name: "focus", kind: "method", signature: "focus(locator, options?)", summary: "Focus an element without pointer input.", help: "Options: nth, timeout, force, tabId. The element must be visible, attached, stable and enabled; fails clearly when it cannot take DOM focus. A direct ref keeps its frame." },
    { name: "hover", kind: "method", signature: "hover(locator, options?: { position, modifiers, … })", summary: "Move the trusted pointer once over an element.", help: "Options: position, modifiers, nth, timeout, force, synthetic, tabId. On browser pages and boards it also forces CSS :hover on the target and its composed ancestors until the next pointer action; window.screen does not. position is relative to the element's border-box top-left. Retries actionability for up to 5 s." },
    { name: "type", kind: "method", signature: "type(locator, text, options?: { slowly, submit, … })", summary: "Clear, then type into an input or contenteditable.", help: "Options: slowly, submit, nth, timeout, force, synthetic, tabId. Trusted CDP input. slowly sends real key events; submit presses Enter. Native date/time/color/range controls get a validated value with untrusted input/change events. A read-only field is waited for and then fails with 'Element is read-only'." },
    { name: "select", kind: "method", signature: "select(locator, values: string | string[], options?)", summary: "Pick options of a native <select> by value or label; custom dropdowns: click() + pressKey().", help: "Each string is an option's value, else its label (exact, white space normalized). Options: nth, timeout, force, tabId. Dispatches untrusted bubbling input then change events; several values need a multiple select. Checks visible, enabled and stable but not the pointer hit-test (window.screen also hit-tests)." },
    { name: "check", kind: "method", signature: "check(locator, options?)", summary: "Check a checkbox or radio if needed, then verify.", help: "Waits for the control with the action timeout (default 5 s). A hidden or covered control is clicked through its visible label. Options: nth, timeout, force, position, modifiers, hoverFirst, synthetic, tabId." },
    { name: "uncheck", kind: "method", signature: "uncheck(locator, options?)", summary: "Uncheck a checkbox and verify; a radio cannot be unchecked.", help: "Waits and uses the label as check() does." },
    { name: "clear", kind: "method", signature: "clear(locator, options?)", summary: "Clear editable text with trusted input." },
    { name: "pressKey", kind: "method", signature: "pressKey(key, options?: { target, focus: 'focus' | 'click', … })", summary: "Press a key or combination (\"Control+a\") on the focused element or a target.", help: "key is one character or a key name (Enter, Tab, Escape, ArrowLeft/Left, PageDown, Delete, F1-F24, …; any case), after optional Control (Ctrl, ControlOrMeta), Alt, Shift, Meta joined by \"+\". \"Shift+1\" types \"!\"; the plus key is \"+\" or \"Plus\". An unknown name is an error. Options: target, focus, nth, timeout, synthetic, tabId. With target, a trusted click focuses it first; focus: 'focus' focuses without pointer input. A targetless call uses the current focus. Ctrl+C/V use the real OS clipboard (on a browser page, until its clipboard.arm()); Persephone does not save or restore clipboard contents. A chord for a cross-site iframe goes to that frame; shortcuts the app takes stay with the page." },
    { name: "keyDown", kind: "method", signature: "keyDown(key, options?)", summary: "Hold one key (no \"+\" chord) until keyUp; held Control/Alt/Shift/Meta also apply to mouse actions." },
    { name: "keyUp", kind: "method", signature: "keyUp(key, options?)", summary: "Release the key held with keyDown (one key, options as pressKey)." },
    { name: "drag", kind: "method", signature: "drag(source, destination | { by: { x, y } }, options?: { targetPosition, steps, holdMs, … })", summary: "Trusted drag between elements, or by an offset.", help: "Options: position, targetPosition, modifiers, steps, holdMs, nth, timeout, force, tabId. HTML5 drag data is intercepted and replayed. Not into or out of a cross-site frame. targetPosition may land outside the destination box once its in-box anchor is actionable. steps (default 4, 1–1000) counts moves; holdMs (0–10000) holds before moving. When source and destination cannot be visible together, it presses on the source first and then scrolls to the destination." },
    { name: "fillForm", kind: "method", signature: "fillForm(fields: IBrowserFormField[])", summary: "Apply type/select/check/uncheck fields in order; stops at the first failure.", help: "A field is { name, locator, action: 'type' | 'select' | 'check' | 'uncheck', value?, options? }. The error names the failing field; earlier changes remain." },
    { name: "setInputFiles", kind: "method", signature: "setInputFiles(locator, paths, options?)", summary: "Set local files on an input[type=file]; no file chooser opens.", help: "Options: tabId. Works on hidden inputs too; the files must exist." },
    { name: "evaluate", kind: "method", signature: "evaluate(code: string | Function, options?: { args, … })", summary: "Run JavaScript in the page with JSON-safe args.", caution: "runs code in the page", help: "Options: args, tabId. A string arrow function is invoked, not returned. A string may use await at top level: it then runs as in the DevTools console (end with the value, no return; write ({ a: await x }) with parentheses). Runs in the main frame only; read a frame with a frame= selector. Results cross `call` as JSON: a string that looks like JSON comes back parsed; return JSON.stringify(value) when key order or the raw text matters. Results can expose page data." },
    { name: "count", kind: "method", signature: "count(locator, options?)", summary: "Number of matches now (hidden included); a valid direct ref counts as one." },
    { name: "isVisible", kind: "method", signature: "isVisible(locator, options?)", summary: "Visible now; no match is false, several matches (hidden included) fail." },
    { name: "isEnabled", kind: "method", signature: "isEnabled(locator, options?)", summary: "Not disabled (native or inherited aria-disabled)." },
    { name: "isChecked", kind: "method", signature: "isChecked(locator, options?)", summary: "Checkbox, radio or aria-checked state; mixed state throws." },
    { name: "innerText", kind: "method", signature: "innerText(locator, options?)", summary: "innerText of exactly one element (hidden matches count)." },
    { name: "allInnerTexts", kind: "method", signature: "allInnerTexts(locator, options?)", summary: "innerText of every match, hidden included; [] when none." },
    { name: "boundingBox", kind: "method", signature: "boundingBox(locator, options?)", summary: "{ x, y, width, height } in viewport CSS pixels, or null when hidden; several matches fail.", help: "An element in a frame is measured in the viewport of the page: the box around it when its frame is scaled or rotated." },
    { name: "query", kind: "method", signature: "query(locator, options?: { fields, … })", summary: "Up to 200 matches as { matches, truncated }.", help: "Default fields: role, name, text, visible, enabled, checked, tag, ref; value and attributes are opt-in and can expose page data. role/name come from Chromium accessibility facts and may be null. Raise the call's maxLength for large results." },
    { name: "waitForFunction", kind: "method", signature: "waitForFunction(fn, options?: { args, polling, … })", summary: "Poll a page predicate until it returns a truthy JSON value.", caution: "runs code in the page", help: "Options: args, polling ('raf' default, or 10–10000 ms), timeout (default 10 s, clamped at 28,000 ms), tabId. args and the result must be JSON-safe. Runs in the main frame only." },
    { name: "waitFor", kind: "method", signature: "waitFor(options: { selector, state, text, textGone, time, timeout })", summary: "Wait for exactly one condition: selector, text, textGone or time.", help: "Combining conditions fails; to wait for text inside one element use a selector such as '#result:has-text(\"granted\")'. selector takes any locator; a { ref } whose element is gone counts as detached. text and textGone read the main frame only and include open shadow roots; a phrase split between two roots needs a text=\"…\" selector. selector takes frame=. state is 'attached' (default), 'detached', 'visible' (positive size, displayed, not visibility:hidden) or 'hidden'. Polls every 100 ms; timeout defaults to 10000 ms. Also takes tabId.", wait: callWaitPolicy("waitFor") },
    { name: "screenshot", kind: "method", signature: "screenshot(options?: { target, fullPage, format, quality, timeout, … })", summary: "View or element as PNG/JPEG; fullPage works on browser pages only.", help: "Returns the image through `call` (undefined when the capture session is unavailable). format is 'png' or 'jpeg'. target cannot be combined with fullPage. Boards and window.screen have no fullPage. A target is waited for (timeout, default 5000 ms) and scrolled into view; a target that is not there in time is an error." },
    { name: "networkRequests", kind: "method", signature: "networkRequests(options?: { includeBodies, maxBodyBytes, … })", summary: "Recorded request history; browser pages only.", help: "Boards and window.screen have no network history. Response bodies are omitted unless includeBodies is true; maxBodyBytes caps each (64 KiB default, 1 MiB maximum). Bodies exist only for requests after automation first touched the tab, while Chromium still buffers them; binary bodies are base64. Bodies may contain secrets and are never logged." },
    { name: "waitForResponse", kind: "method", signature: "waitForResponse(urlOrRegex: string | { regex, flags? }, options?: { includeBody, maxBodyBytes, … })", summary: "Wait for a final response (URL, glob, /path or regex); start it before the trigger.", help: "A string is the exact URL or a glob (* stops at /, ** crosses /, \\* is a literal *); one that starts with / is compared with the path on any host, with ?query and #hash only when it has them. Over `call` pass a RegExp as { regex, flags? }. Redirect hops do not resolve it. Resolves on headers, or once the body finishes with includeBody (64 KiB default cap, 1 MiB maximum). Also takes timeout and tabId.", wait: callWaitPolicy("waitForResponse") },
    { name: "consoleMessages", kind: "method", signature: "consoleMessages(options?: { since, level, … })", summary: "Recent console records, kept from the first automation command.", help: "since is a Unix-epoch time in ms; level is 'debug' | 'info' | 'log' | 'warning' | 'error'. At most 500 records. On window.screen these are Persephone's renderer records." },
    { name: "pageErrors", kind: "method", signature: "pageErrors(options?)", summary: "Recent uncaught page exceptions (up to 500)." },
    { name: "clickAt", kind: "method", signature: "clickAt({ x, y }, options?: { button, clickCount, nativeMenu, … })", summary: "Trusted click at a viewport point (coordinate space: the host's $help).", help: "Bypasses locator actionability; points beyond the viewport are left to Chromium to clip. window.screen takes no options; nativeMenu applies to browser pages." },
    { name: "mouseDown", kind: "method", signature: "mouseDown(target: locator | { x, y }, options?: { button, … })", summary: "Press a button (left by default) and hold it until mouseUp.", help: "Options: button, position, modifiers, nativeMenu, nth, timeout, force, tabId. A locator target uses hover actionability. Held state survives across calls, so the page can be inspected before release; it is released when the tab, frame or test page goes away." },
    { name: "mouseMove", kind: "method", signature: "mouseMove(target, options?: { steps, … })", summary: "Move the pointer; held buttons stay held.", help: "steps (default 1, max 1000) counts interpolated moves. Other options as mouseDown." },
    { name: "mouseUp", kind: "method", signature: "mouseUp(target?, options?)", summary: "Release a held button at target or the last pointer point." },
    { name: "wheel", kind: "method", signature: "wheel({ deltaX, deltaY }, target?, options?)", summary: "Trusted wheel deltas in CSS pixels at target or the last pointer point.", help: "Options: position, modifiers, nth, timeout, force, tabId." },
    { name: "dragTo", kind: "method", signature: "dragTo({ from: { x, y }, to: { x, y } }, options?: { steps, holdMs, … })", summary: "Trusted drag between two viewport points.", help: "steps (1–1000) counts moves; holdMs (0–10000) holds before moving. Uses the same dispatch as drag()." },
] satisfies IPersephoneAiMember[]).map(member => ({ ...member, group: AUTOMATION_GROUP }));
