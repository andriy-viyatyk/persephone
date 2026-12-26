# US-2631: Keys and typing reach the named element

Epic: [EPIC-284](../../epics/EPIC-284.md). Findings: AUT2-4, AUT2-B1, AUT2-B2, AUT2-B7 ([06-automation-testing.md](../../reviews/code-review-2026-12-24/06-automation-testing.md)).

## Goal

Keys and text reach the element that was named, or the place where the focus is, also in a cross-site iframe. A field that cannot take text says so. `type`, `clear`, `pressKey`, `keyDown`,
`keyUp` and `focus` wait by the same rule as `click`.

## Background

### AUT2-B1, confirmed (test run on unfixed code)

`keyInputRoute` (`src/renderer/automation/input.ts`) picks the Electron route from key and modifiers only. `webContents.sendInputEvent` (`cdpSendInputEvent` in `src/ipc/main/cdp-handlers.ts`)
delivers to the widget of the **main frame**, whatever frame has the focus. With the focus in a cross-site iframe, `Control+a` gave: the top document got `keydown` `Control`, `a`; the field in
the iframe stayed unselected (`"select me"` + `z` = `"select mez"`). Same result with `focus: "click"`, `focus: "focus"`, no target, and `keyDown("Control")` around `pressKey("a")`.

Facts measured in the test app (they carry the design):

- `webContents.focusedFrame` of the guest names the cross-site frame after `focus({ ref })` and after `click({ ref })`, and the main frame after focus returns. It is `null` before any focus.
- CDP `Control+a` with the frame's session selects all in the frame; the top document gets nothing.
- CDP without a session already goes to the focused widget (a plain `z` reaches the iframe).
- A same-site iframe is correct today on the Electron route (the renderer routes inside its process).
- CDP key events do not reach `before-input-event`, so app shortcuts need the Electron route (US-2123). `F5` with the focus in the iframe reloads the page today.
- The app window's `focusedFrame` also reports frames of a `<webview>` guest, so the app target needs a narrower rule (see the plan).

### AUT2-B2, confirmed

`validateEditableElement` (`forms.ts`) checks tag and type only. `Input.insertText` does nothing in a read-only field, so `type`/`clear` report success. A read-only `type="date"` input is worse:
the native path sets the value through the prototype setter and **changes** it.

### AUT2-B7, confirmed

`dispatchKeyUp` builds the mask with the released key still in the held map: `keyup` of `Control` has `ctrlKey: true`, of `Shift` has `shiftKey: true`.

### AUT2-4

`typeTextInto` calls `resolveActionablePoint`, then reads details once without retry, then `clickElement` resolves again with a second full timeout. `keyboardAction` (`keyboard.ts`) does the same
double resolve. `focusElement` uses `resolveActionablePoint` directly.

### Two more defects on the same path (found by test)

- `pressKey(key, { target, synthetic: true })` does not reach the target: the synthetic click (`this.click()`) does not focus, and the event goes to `document.activeElement` of the **top**
  document.
- `keyDown`/`keyUp` with `synthetic: true` each send `keydown`, `keypress` and `keyup`.

### App shortcuts on a browser page

| Keys | Handler | With the focus in an iframe, real press | Route after this task |
|---|---|---|---|
| `Ctrl` `=` `+` `-` `0` | `BrowserGuest.handleInput` | app (zoom) | Electron |
| `F5`, `Ctrl+F5`, `Ctrl+R`, `Ctrl+Shift+R` | same | app (reload) | Electron |
| `F12` | same | app (DevTools) | Electron |
| `Alt+Left`, `Alt+Right` | same | app (history) | Electron |
| Voice typing shortcuts (default `Alt+V`) | `VoiceTypingController.handleInput` | app | Electron |
| `Escape` in HTML fullscreen | `handleInput` | app | CDP (not an Electron key today; unchanged) |
| `Ctrl+F`, `Escape` | `preload-webview/page-reporters.ts`, main frame only | nothing from a subframe | CDP (same as real) |

App window (`window.screen`): only `Ctrl`/`Meta` `+` `=` `-` `0` (`open-window.ts`) and voice typing are taken in main.

## Design

Main decides the route, because only main knows the focused frame and owns the shortcut handlers. The renderer asks for the Electron route as today; main answers `false` (use CDP) when the chord
is **not** an app shortcut **and** either the named element is in an out-of-process frame (the renderer says so: it has a session id) or the focus is in one. The session id alone would not cover
the no-target case; `focusedFrame` alone would depend on focus timing for a named target. The renderer keeps no shortcut list.

Owners: `src/main/app-shortcuts.ts` (new) — which chords the app takes; `src/main/cdp/cdp-key-input.ts` — which way a key goes; `mouse.ts` — the focus click; `action-pipeline.ts` — the wait for
an editable field.

## Implementation plan

### 1. Shortcut list in one place (main)

- [x] New `src/main/app-shortcuts.ts`, pure functions over `{ key, code, control, shift, alt, meta }` (`Electron.Input` fits):
  `windowZoomShortcut(input): "in" | "out" | "reset" | undefined` (the condition of `open-window.ts`: `control || meta`);
  `guestShortcut(input): { kind: "zoom", zoom } | { kind: "reload", hard } | { kind: "devtools" } | { kind: "history", back } | undefined` (the conditions of `handleInput`, unchanged,
  with `isShortcutKey(input, letterShortcuts.reload)`).
- [x] `src/main/browser/BrowserGuest.ts` `handleInput`: keep voice typing, `noteKey` and the fullscreen `Escape`; replace the rest with one `switch` on `guestShortcut(input)`.
  The file must shrink.
- [x] `src/main/windows/open-window.ts`: use `windowZoomShortcut` in `before-input-event`. Add `isVoiceTypingShortcut(input)` that asks a new public
  `VoiceTypingController.isShortcut(input)` (the two `inputMatchesShortcut` checks; `handleInput` uses it too).

### 2. Route (main and IPC)

- [x] `src/ipc/browser-ipc.ts`: `interface BrowserKeyContext { key: string; code: string; inFrame: boolean }`.
- [x] `src/renderer/automation/CdpSession.ts`: `sendInputEvent(input, context: BrowserKeyContext)` passes `context` as one more IPC argument.
- [x] `src/main/cdp/cdp-key-input.ts`: add

```ts
/** True when a key must go through CDP: it is for another process's frame and the app does not take it. */
export function keyBelongsToFrame(
    kind: "browser" | "app", webContents: WebContents, owner: WebContents,
    input: BrowserKeyboardInputEvent, context: BrowserKeyContext,
): boolean
```

  - Build the shortcut input from `context.key`, `context.code` and `input.modifiers`.
  - App shortcut → `false`: `kind === "browser" ? guestShortcut(s) : windowZoomShortcut(s)`, or `openWindows.findByWindow(BrowserWindow.fromWebContents(owner))?.isVoiceTypingShortcut(s)`.
  - `context.inFrame` → `true`.
  - Else `const frame = webContents.focusedFrame;` true when `frame` exists, `frame.processId !== webContents.mainFrame.processId`, and (`kind === "browser"` or `frame.url` starts with
    `board:`).
- [x] `src/ipc/main/cdp-handlers.ts` `cdpSendInputEvent`: after the board check, `if (keyBelongsToFrame(target.kind, webContents, event.sender, input, context)) return false;`.

### 3. Renderer: route data and key release (`input.ts`)

- [x] `dispatchKeyEvent`: pass `{ key: def.key, code: def.code, inFrame: sessionId !== undefined }`, `def = keyDefinition(key, Boolean(modifiers & MODIFIER_BITS.Shift))`.
  The existing fallback then sends CDP with `sessionId`, and the recorded route is `"cdp"`.
- [x] `dispatchKeyUp`: `const modifiers = modifierMask(keys) & ~(MODIFIER_BITS[key] ?? 0);`. The `finally` stays.

### 4. Synthetic keys (`input.ts`, `keyboard.ts`, `synthetic.ts`)

- [x] `dispatchSyntheticKey(cdp, key, types, on?: { locator: ElementLocator; nth?: number })`: dispatches only `types`, with `composed: true`.
  With `on`: `runOnLocator(cdp, on.locator, "action", on.nth, …)` — `this.focus?.()` then dispatch on `this` (works in every frame).
  Without `on`: from `document.activeElement`, go down through `shadowRoot?.activeElement` and `contentDocument?.activeElement`; fall back to `document.body`.
- [x] `pressKey` synthetic: `["keydown", "keypress", "keyup"]`; `keyDown`: `["keydown", "keypress"]`; `keyUp`: `["keyup"]`. Replace `pressSyntheticKey` with one export that takes `types`.
- [x] `keyboard.ts`: with a target, all three pass the locator as `on`.
- [x] `synthetic.ts` `typeText` with `submit` and a `ref`: dispatch `Enter` on that ref (today it goes to the top document).

### 5. One action flow (AUT2-4, AUT2-B2)

- [x] `page-scripts.ts`: new `FIELD_KIND_SOURCE`, a function `(el) => ({ kind: "text" | "native" | "contenteditable", type })`. It throws `ACTIONABILITY_FATAL:` with today's texts
  (`Cannot type into a file input; use setInputFiles.`, `Cannot type into non-editable <tag> (#id, role=…, label=…).`). Order: file input; native
  (`date time datetime-local month week color range`); text (`textarea`, or input of `text search email url tel password number`); `isContentEditable` or `contenteditable="true"`; else throw.
  (Text before contenteditable also fixes an input that sits inside an editing host.)
- [x] `locator.ts`: option `editable?: boolean` on `resolveActionablePoint` → `extra.editable`; in `actionabilityFunction`, right after `if (!el)` / `checkable`, compute `field` and return it
  with the point (`ActionablePoint.field?`). It runs before the waits, so a target that can never take text fails at once, also with `force`.
- [x] `locator.ts` stale ref: replace `/stale|removed|detached|No node with given id/i` with `/detached|No node with given id/i`. `resolveRef`'s "is stale — … Re-take the snapshot." is then
  thrown at once.
- [x] `action-pipeline.ts`: `editable` in `IActOptions`; new `waitUntilEditable(action, locator, options, deadline, timeout)`:
  poll `runOnLocator` for `this.readOnly === true && (this.localName === 'textarea' || [text types, date types].includes(this.type))` every `AUTOMATION_POLL_INTERVAL_MS`; transient locator errors
  keep polling. Not read-only → return. `options.force` → throw `Element is read-only.` at once. Past `deadline` → `Timed out after ${timeout} ms: Element is read-only.`
  `color`, `range` and contenteditable are not asked (`readonly` has no meaning there).
- [x] `mouse.ts`: move the body of `clickElement`'s `act` into `pressElement(target, action, locator, options)`. Add

```ts
/** The click that gives an element the focus before keys or text: no held modifiers, no lost-click check. */
export async function clickToFocus(target, locator, options: ClickActionOptions & { editable?: boolean },
    then: (action: ActionablePoint) => Promise<void>): Promise<void>
```

  = `clearForcedHoverForLocator`, then `inputRouteState.withoutHeldModifiers(target.cdp(options.tabId), () => actOn(target, locator, { ...options, reveal: true },
  { focus: true, pointer: { modifiers: getModifierFlags(options.modifiers) }, act: async action => { await pressElement(… checkClick: false); await then(action); } }))`.
- [x] `forms.ts` `typeTextInto` (not synthetic): delete `getEditableElementDetails`, `EditableElementDetails`, `validateEditableElement`.

```ts
const timeout = clampAutomationTimeout("action", options.timeout ?? AUTOMATION_TIMEOUTS.action.defaultMs);
const deadline = Date.now() + timeout;
await clickToFocus(target, locator, { ...options, editable: true }, async action => {
    await waitUntilEditable(action, locator, options, deadline, timeout);
    await fillResolvedElement(action, locator, text, options);   // uses action.field
});
```

- [x] `keyboard.ts`: `keyboardAction(target, options, send)` runs `send(cdp, sessionId, on)` inside `clickToFocus` (click) or after `focusElement` (focus) or directly (no target).
- [x] `focus.ts`: `actOn(target, locator, { ...options, hitTest: false }, { focus: true, act })`; the body of `act` is today's `this.focus` check on `action.cdp`; return `{ cdp, sessionId }`
  from `action`.

### 6. Small items

- [x] `locator.ts`, the enabled check: `el.disabled` → `el.matches(":disabled")`, so a field in `<fieldset disabled>` is waited for too (today `type` reports success there). Add it to
  `editable.test.mjs`: `a field of a disabled fieldset is waited for like a disabled one` (before: reports success).
- [x] `lost-click.ts`: delete `requiresClick` (always true).
- [x] Comments above nothing: `forms.ts` (above `fillForm`: "Agents often pass the locator first"; last line "Evaluate an expression…"), `navigation.ts` (first of the two lines above
  `waitForNavigationEvents`; last line "Click an element…"), `ref.ts` (`fillInput` is in `synthetic.ts`, not `input.ts`). `navigation.ts` is also US-2632's: use a small edit.

### 7. Text for agents and users

| File | Change |
|---|---|
| `src/renderer/scripting/ai-vision/browser-automation-members.ts` | `type` help: "A read-only field is waited for and then fails with 'Element is read-only'." `pressKey` help: "A chord for a cross-site iframe goes to that frame; shortcuts the app takes stay with the page." |
| `assets/guides/agents/browser-automation.md`, first paragraph | add that `synthetic: true` does not check disabled or read-only; a synthetic key with `target` is dispatched on that element. |
| same, "Actions retry until … enabled, and receives pointer events" | add: `type`/`clear` also wait while the field is read-only, after the focus click (a field that unlocks on focus or click works). |
| same, table rows "Text, search … textarea" and "date, time …" | add "waits while read-only". |
| same, "Targeted keyboard calls click by default" | add: the keys reach the frame of the target; without a target they go where the focus is. |
| same, "On a browser page, `pressKey` also reaches browser shortcuts (zoom, reload, DevTools)." | "…(zoom, reload, DevTools, `Alt+Left/Right`), also when the focus or the target is in an iframe." |
| `assets/guides/agents/pages.md`, "`window.screen.pressKey` also invokes app-window shortcuts, including zoom and voice typing." | add: other keys go where the focus is, also into a board frame. |
| `assets/guides/scripting/api/page-editor-facades.md`, "Actions check that the target is attached, visible, stable, enabled…" | add: `type()` and `clear()` also need a field that is not read-only. |
| `assets/guides/scripting/api/window.md`, "Mouse and keyboard actions use trusted input and check target actionability by default." | no change needed (it links to the page above). |

No `.d.ts` change (no signature changes), no `BOARD_BRIDGE_VERSION` bump, no i18n keys.

## Concerns and decisions

1. **Read-only is waited for after the focus click, not before it** (differs from the epic text). Login and date widgets remove `readonly` on focus or click; today `type` works on them. A wait
   before the click (Playwright) would make them fail. `disabled`, visibility and "can this ever take text" are still checked before the click. A field that stays read-only gets the click (as
   today) and then fails with its value unchanged.
2. **`force`** skips waits, not the truth: a read-only field fails at once.
3. **`aria-readonly`** is ignored: the browser accepts text there; a wrong attribute must not block a working field.
4. **`contenteditable="false"`** keeps failing at once as non-editable, also if a click would turn editing on (unchanged).
5. **Synthetic `type`** stays without checks and still writes a read-only value: it is the explicit DOM path. Synthetic held modifiers are not tracked.
6. **`window.screen` without a target**, focus in a `<webview>` page: unchanged (the app document gets the chord), so `Control+L` and friends from agents keep working.
   With the focus in a board frame a non-zoom chord now goes to the board, like a plain key and like a real press. A board that must hand it to the app does so as for a real press.
7. **Same-site iframes:** snapshot and locators cannot see elements in them (measured: no refs, `count` 0). Only "no target" keys can be tested there. Not part of this task.
8. **Popups** use the browser rule; they have no guest shortcuts, so a shortcut chord stays on the Electron route there, as today.

## Edge cases

| Case | Result |
|---|---|
| `keyDown("Control")` in main frame, focus moves to an iframe, `keyUp` | main answers `false`; keyUp goes by CDP |
| `keyDown` by CDP in a frame, `keyUp` after focus returned | stays on CDP (held route) |
| `Control` held in a frame, then `pressKey("F5")` | Electron route with `control` → hard reload, as with a real keyboard |
| `Control+Shift+a` | releases: `a` (ctrl, shift), `Shift` (ctrl), `Control` (none) |
| `keyUp` of a key that is not held | mask without that key; harmless |
| Repeated `keyDown` of one key | one `keyUp` releases it (unchanged). Only left modifiers exist |
| `CapsLock`, `NumLock`, `ScrollLock` | key events only; no toggle state, typed case unchanged |
| `focusedFrame` is `null` | Electron route (today) |
| Field replaced while waiting for read-only | `select()` focuses the new element before insert |
| `submit`, `slowly`, `clear`, `fillForm` | same path; `fillForm` wraps the text with the field name. Earlier fields stay |
| `focus()` on a read-only field | works (no editable check) |
| Disabled then enabled and read-only | waits twice within one deadline |
| `focus: "focus"` + `force` | skips the waits, still needs real DOM focus |

## Tests

Written and run on unfixed code (2026-12-25). `browser/automation/keys/keys.test.mjs` unless noted; fixtures `keys.html` (now logs `input`), `keys-frame.html` (now logs top `keydown`),
new `keys-same.html`, `editable.html`.

| Test name | Unfixed | After fix |
|---|---|---|
| `frame chord: target in a cross-site iframe, focus click` | fails: `"select mez"`, top got Control, a | pass: `"z"`, `[]` |
| `frame chord: target in a cross-site iframe, focus without click` | fails, same | pass |
| `frame chord: no target while the focus is in a cross-site iframe` | fails, same | pass |
| `frame chord: a modifier held with keyDown across a press in the frame` | fails, same | pass |
| `frame chord: F5 reloads the page while the focus is in a cross-site iframe` | passes (guard) | pass |
| `frame chord: same-site iframe, no target` | passes (guard) | pass |
| `synthetic key with a target reaches that element, in the page and in a cross-site iframe` | fails: target `""` | pass |
| `synthetic key without a target goes into a same-site iframe that has the focus` | added by the epic owner after the fix, not run before | pass |
| `synthetic keyDown and keyUp send their own events only` | fails: six events | pass: three |
| `keyUp of a modifier reports it as released, on both routes` | fails: flags `true` | pass |
| `input/editable.test.mjs`: `type and clear on a read-only field wait and then say read-only` | fails: all `ok` | pass |
| same file: `type waits for a read-only field to be unlocked` | fails: `old` | pass |
| same file: `type unlocks a field that drops readonly on focus` | passes (guard) | pass |
| same file: `forced type into a read-only field says read-only at once` | fails: `ok` | pass |
| same file: `a ref of a node that is gone fails at once and says to re-take the snapshot` | fails: 5 s, "Element is detached." | pass |
| same file: `window.screen.type says read-only in the app window` | fails: `ok` | pass |
| same file: `a field of a disabled fieldset is waited for like a disabled one` | fails: `ok` | pass |

Existing test made wrong: `boards/frame-sessions/frame-sessions.test.mjs` `a stale ref keeps the board's console history` — change `/Element is detached/` to `/is stale/`; run it.

Run one by one after the fix (`--test "frame chord"`, `"synthetic"`, `"keyUp"`, `"read-only"`, `"drops readonly"`, `"ref of a node"`). Also run the existing tests that use the changed paths:
in `keys`: `ctrl+a`, `held Control`, `focus click`, `keyUp releases`, `chords with the plus`; in `input`: `type replaces`, `clear removes`, `fillForm`, `held-key sequence`, `F5`, `clipboard`,
`synthetic input`; `capabilities/voice` `voice-typing` (window voice shortcut); `browser/navigation` (the `Control+l` test).

After the fix (2026-12-25): every test of the table passed with 0 skipped, also the existing tests listed below and the changed `frame-sessions` test.

Live check, done with two temporary tests that were removed afterwards (both passed): on a browser page `pressKey("Control+=", { target: <iframe ref> })` zooms the page; on `window.screen` with the focus inside a board, `Control+a` selects in the board.

## Acceptance criteria

- [x] All tests of the table pass, 0 skipped; the guards still pass.
- [x] No list of app shortcuts in the renderer; `BrowserGuest.ts` is shorter.
- [x] `type`, `clear`, `pressKey`, `keyDown`, `keyUp`, `focus` go through `actOn`; no `clickElement` call remains in `forms.ts` or `keyboard.ts`.
- [x] `npm run typecheck`, `npm run lint`.

## Implementation notes

- Enabled checks use `el.disabled || el.matches(":disabled") || aria-disabled`, not `:disabled` alone: a custom element with its own `disabled` property
  does not match `:disabled` and was waited for before. The pre-check of `check`/`uncheck` got the same condition.
- `assertClickWasDispatched` lost its `clickCount` parameter, which only `requiresClick` read.
- `browser-automation.md` is at its page limit. The new sentences are shorter than planned (no "waits while read-only" in the two table rows), and some
  sentences near them were shortened.
- `keyBelongsToFrame` answers `false` for destroyed web contents, so the send still says "WebContents not found or destroyed".

## Files changed

| File | Change |
|---|---|
| `src/main/app-shortcuts.ts` | new |
| `src/main/cdp/cdp-key-input.ts`, `src/ipc/main/cdp-handlers.ts`, `src/ipc/browser-ipc.ts` | route |
| `src/main/browser/BrowserGuest.ts`, `src/main/windows/open-window.ts`, `src/main/windows/voice-typing-controller.ts` | use the shared rules |
| `src/renderer/automation/input.ts`, `CdpSession.ts`, `keyboard.ts`, `synthetic.ts` | route data, mask, synthetic |
| `src/renderer/automation/forms.ts`, `focus.ts`, `mouse.ts`, `action-pipeline.ts`, `locator.ts`, `page-scripts.ts` | one flow, editable, stale ref |
| `src/renderer/automation/lost-click.ts`, `navigation.ts`, `ref.ts` | small items |
| `src/renderer/scripting/ai-vision/browser-automation-members.ts`, guides of section 7 | text |
| `integration-test/tests/browser/automation/keys/keys.test.mjs`, `input/editable.test.mjs`, `fixtures/http/browser/automation/{keys,keys-frame,keys-same,editable}.html` | done in planning |
| `integration-test/tests/boards/frame-sessions/frame-sessions.test.mjs` | message |

## Files that need no change

`input-route-state.ts`, `key-chord.ts`, `AutomationSurface.ts`, `AppTargetModel.ts`, `BrowserTargetModel.ts`, `BoardTargetModel.ts` (boards answer `false` already),
`preload-webview/page-reporters.ts`, `BrowserShortcutTable.ts`, `browser-editor.d.ts`.

## For the backlog

- Snapshot and locators do not see same-process iframe content.
- Synthetic `type` with `slowly` or into contenteditable in a cross-site iframe acts on the top document; synthetic keys without a target cannot enter a cross-site iframe.
- Synthetic `type` writes read-only and disabled fields.
