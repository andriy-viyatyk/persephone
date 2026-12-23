# US-2516: Keys: clear errors, and held keys that reach the mouse

**Epic:** [EPIC-266](../../epics/EPIC-266.md). Findings: AUT-B7, AUT-B10
([06-automation-testing.md](../../reviews/code-review-2026-12-21/06-automation-testing.md)). Both are still present.

## Goal

`pressKey` presses what was asked or fails with a message that names the unknown part. A key held with `keyDown`
applies to mouse actions too, and can never stay held by accident.

## Differences from the epic design

1. **Names that work today are more than the Electron names.** On the trusted route without Control/Alt/Meta, Chromium
   keeps a standard DOM `key` value (`F13`, `ContextMenu`, `CapsLock`, `MediaPlayPause`, ...) and any single
   character in `event.key`. The table must accept these as well as the Electron names.
2. **Held keys move from "per frame route" to "per registration"**, not only the mask. Today `keyDown` in one frame and
   `keyUp` in another leaves the key held in the first; with a mask over all frames that would turn every later click
   into a Ctrl+click.
3. **Adding the mask in `dispatchMouseEvent` alone is wrong for internal focus clicks** (`pressKey` with `target`,
   `type`). Those clicks must not carry held modifiers.
4. **`Input.dispatchDragEvent` needs the mask too.** It is in US-2515's drag file (proposal below).

## Background

### Owners today

| File | Role |
|---|---|
| `src/renderer/automation/input.ts` | `KEY_DEFINITIONS`, `resolveKeyDefinition` (unknown name -> `keyCode 0`), `MODIFIER_BITS`, route choice (Electron for Control/Alt/Meta, F5, F12; else CDP), `pressKey` (drops unknown modifiers by `filter`), `dispatchKeyDown/Up`, `typeMappedCharacter`, synthetic dispatch (its own copy of the split) |
| `src/renderer/automation/input-route-state.ts` | held keys per `registrationKey\|sessionId`, pointer state, `release` |
| `src/renderer/automation/keyboard.ts` | target focusing (`clickElement` / `focusElement`), then the functions above |
| `src/renderer/automation/pointer-actions.ts` | `dispatchMouseEvent`: every trusted mouse event except those in `release` |
| `src/main/cdp-key-input.ts`, `ipc/main/cdp-handlers.ts` (`cdpSendInputEvent`) | `webContents.sendInputEvent`; returns `false` for boards, which then use CDP |

Callers of the key functions: `keyboard.ts` (public `pressKey`, `keyDown`, `keyUp`), `forms.ts` (`pressKey` "Enter" and
"Delete", `typeMappedCharacter`), `synthetic.ts` (`pressKey` "Enter"), `browser-playwright-aliases.ts` (`press` ->
`pressKey`), `releaseAutomationInputs` (`board-frame-composition.ts`, `BrowserPopupModel.ts`, `BrowserTestRun.ts`).
None of these callers needs a signature change.

### Measured (dev app, loopback page recording key, code, keyCode, modifiers, keypress, input)

`""` means the page got a keydown with an empty `key`.

**Trusted route, no Control/Alt/Meta (CDP):**

| Sent today | Page gets today | After |
|---|---|---|
| `a`, `A`, `1`, `-`, `=` | key, code, keyCode, text input | unchanged |
| `!`, `?` | `key` right, no code, keyCode 0, nothing typed | typed; code `Digit1` / `Slash`, keyCode 49 / 191 |
| `é`, `ї`, `€`, `ß`, `😀` | `key` right, nothing typed | typed (CDP `keyDown` with `text` inserts it: measured) |
| `+` | error "A key is required." | typed `+` |
| `Shift+1` | key `1`, types `1` | key `!`, code `Digit1`, types `!` |
| `Shift+?` | key `?`, keyCode 0, nothing typed | types `?` |
| `Shift+a` | `A`, types `A` | unchanged |
| `Esc`, `esc`, `Return`, `Left`, `Up`, `Del`, `Ins`, `pagedown`, `enter`, `Ctrl`, `Cmd`, `Win`, `Plus`, `Numpad1`, `Page Down` | `""` (silently nothing) | the named key; `Page Down` and `Numpad1` (a code name) are errors |
| `Foo`, `Hello`, `F25` | `""` | error |
| `Foo+a` | types `a` | error |
| `F13`, `F24`, `ContextMenu`, `CapsLock`, `NumLock`, `Pause`, `PrintScreen`, `Help`, `AltGraph`, `MediaPlayPause`, `AudioVolumeUp`, `BrowserBack` | `key` right, keyCode 0 | still accepted, `key` unchanged |

**Trusted route, with Control/Alt/Meta (Electron on app and browser pages, CDP on boards):**

| Sent today | Page gets today | After |
|---|---|---|
| `Control+a`, `Control+A` | `a`, ctrlKey, no shift | unchanged |
| `ctrl+a`, `ControlOrMeta+a` | **types `a`** (modifier dropped) | Control+a |
| `Control+Left`, `Control+F13`, `Control+Enter`, `Shift+Alt+f` | right key with modifiers | unchanged |
| `Control+Plus`, `Control+=` | Control keydown only; the key is taken by the browser zoom | unchanged (app shortcut) |
| `Control++` | error "A key is required." | same as `Control+Plus` |

**Electron `sendInputEvent` directly** (names, no modifiers): accepts `Left/Right/Up/Down`, `Esc`, `Escape`, `Return`,
`Enter`, `Delete`, `Insert`, `Plus`, `Space`, `Tab`, `Backspace`, `PageUp/Down`, `Home`, `End`, `F1`-`F24`,
`Capslock`, `Numlock`, `Scrolllock`, `num0`, `numadd/numsub/nummult/numdiv/numdec`, `VolumeUp`, `MediaPlayPause`,
`MediaNextTrack`, `PrintScreen`, `Super/Command/Cmd` (Meta), `Ctrl`, `Option` (Alt), `AltGr`. It gives `""` for
`ArrowLeft`, `Del`, `Ins`, `F25`, `ContextMenu`, `Pause`, `Help`, `Clear`, `é`, `ї`. It applies the US shift itself:
`1` + shift -> `!`, `=` + shift -> `+`, `?` adds shift, `A` without shift -> `a`.

**Synthetic route:** today `Control+A` -> key `A` with ctrlKey; `Shift+a` -> key `a` with shiftKey; `Esc`, `Left`,
`?` are passed as written with keyCode 0; `Ctrl+a` works.

**Mouse:** `keyDown("Control")`, `click`, `wheel`: keydown has ctrlKey, the mouse and wheel events do not. The same
calls with `{ modifiers }` set CDP `modifiers` and the page sees ctrlKey / shiftKey.

### Key names in use (all keep working)

Searched: `assets/guides`, `assets/boards`, `assets/demo-board`, `boards-assets`, member help, `automation.d.ts`,
`integration-test`, `../persephone-boards`, `../persephone-site-extensions`, `scripts`, `qa`.

| Names | Where | What changes |
|---|---|---|
| `Enter`, `Escape`, `Tab`, `Space`, `Delete`, `F1`, `F2`, `F5`, `Arrow*`, `a b z X Z 0 = -` | tests, guides, board docs | nothing |
| `Control`, `Shift` (keyDown/keyUp) | tests | nothing |
| `Control+a/A/c/C/v/V/x/s/S/z/Z/l/f/o/O/W/N`, `Control+Tab/Enter/End/Home/Insert/Delete`, `Control+Shift+Delete/z/i` | tests, guides, help | nothing |
| `Shift+ArrowRight/Down`, `Shift+Alt+f`, `Shift+Alt+ArrowDown`, `Control+Alt+ArrowDown`, `Alt+ArrowLeft/Right` | tests | nothing |
| `Ctrl+N/W/S/Tab/Shift+Tab/=/-/0`, `Ctrl+Alt+]`, `Ctrl+Alt+[`, `Alt+V` (voice shortcut setting) | tests | nothing |
| `for (const character of value) pressKey(character)` | grid, switching, compare, navigation tests | punctuation that was silently dropped is now typed; current values use letters, digits, `-`, `.` |

`boards-assets`, site extensions and `.d.ts` files name no keys beyond `Control+a` and `Shift+Enter` in a comment.

## Implementation plan

### 1. New `src/renderer/automation/key-chord.ts` (pure, no CDP, no state)

Moves `KeyDefinition`, `KEY_DEFINITIONS`, `resolveKeyDefinition` and `MODIFIER_BITS` out of `input.ts`.
`input.ts` re-exports `MODIFIER_BITS` (`pointer-actions.ts` imports it from there and is not ours to edit).

```ts
export type ModifierName = "Alt" | "Control" | "Meta" | "Shift";
export interface KeyChord { modifiers: ModifierName[]; key: string /* table id */ }

export function parseKeyChord(text: string): KeyChord;                                 // pressKey
export function parseSingleKey(text: string, method: "keyDown" | "keyUp"): string;     // table id
export function keyDefinition(id: string, shift: boolean): KeyDefinition;             // never "unknown"
```

`KeyDefinition` gains `unmodifiedText?: string` and `accelerator?: string | null` (`null`: Electron cannot express it).

**Table.** `KEY_DEFINITIONS` keeps today's rows unchanged. New rows, all with multi-character ids:

- `F13`-`F24` (keyCode 124-135, code = name); `CapsLock` 20, `NumLock` 144, `ScrollLock` 145, `Pause` 19,
  `PrintScreen` 44.
- `num0`-`num9` (key = digit, text = digit, code `Numpad0`.., keyCode 96..105, location 3), `numadd` 107, `numsub`
  109, `nummult` 106, `numdiv` 111, `numdec` 110.
- `AudioVolumeUp/Down/Mute` (175/174/173; accelerator `VolumeUp/Down/Mute`), `MediaPlayPause` 179, `MediaTrackNext`
  176 (`MediaNextTrack`), `MediaTrackPrevious` 177 (`MediaPreviousTrack`), `MediaStop` 178.
- DOM-only names, `keyCode 0`, `code ""` (exactly what CDP gets today), accelerator `null`: `ContextMenu`, `Help`,
  `Clear`, `Cancel`, `AltGraph` (accelerator `AltGr`), `BrowserBack`, `BrowserForward`, `BrowserRefresh`,
  `BrowserStop`, `BrowserSearch`, `BrowserFavorites`, `BrowserHome`, `Copy`, `Cut`, `Paste`, `Undo`, `Redo`, `Find`,
  `ZoomIn`, `ZoomOut`, `Power`, `Execute`, `Select`. `ContextMenu` keeps keyCode 0 on purpose: 93 would open a menu.
- Existing rows get `accelerator`: `" "` -> `Space`, `ArrowLeft/Right/Up/Down` -> `Left/Right/Up/Down`; `Pause` -> `null`.

**US shift pairs** live in a separate map, `SHIFTED_US`, built from `` `~!@#$%^&*()_+{}|:"<>? `` over
`` `1234567890-=[]\;',./ ``. They are **not** added to `KEY_DEFINITIONS`, so `typeMappedCharacter` is unchanged.

**`keyDefinition(id, shift)`**, in this order:

1. `id` in `KEY_DEFINITIONS`: with `shift` and a letter, key and text are upper case, `unmodifiedText` lower case
   (today's rule); with `shift` and a base key of a shift pair, key and text are the shifted character, code and
   keyCode those of the base; otherwise the row.
2. `id` in the shifted characters (`!`, `?`, `+`, ...): key and text = the character, code and keyCode of the base
   key, no shift added. `+` has accelerator `Plus`.
3. Any other single code point: `{ key: id, text: id, keyCode: 0, code: "", accelerator: null }`.

Default accelerator: a letter in upper case, otherwise the id. For `Control+Shift+1` Electron gets `1` with shift and
produces `!` itself, so pass the **id**, not the shifted key.

**Name resolution** (`resolveKeyName`):

- One code point stays exactly as written (`a` and `A` differ). `"\n"`, `"\r"` -> `Enter`; `"\t"` -> `Tab`.
- Longer names match in any case: every multi-character id, plus the aliases `Esc`, `Return`, `Del`, `Ins`, `Left`,
  `Right`, `Up`, `Down`, `Plus` (`+`), `Spacebar`/`Space` (`" "`), `Capslock`, `Numlock`, `Scrolllock`,
  `VolumeUp/Down/Mute`, `MediaNextTrack`, `MediaPreviousTrack`, `AltGr` (`AltGraph`).
- Modifier aliases, any case: `Control`, `Ctrl`, `ControlOrMeta`, `CommandOrControl`, `CmdOrCtrl` -> Control;
  `Alt`, `Option` -> Alt; `Shift`; `Meta`, `Cmd`, `Command`, `Super`, `Win` -> Meta. They are also valid as the key.

**Grammar** of `parseKeyChord`:

```
chord = key | modifier ("+" modifier)* "+" key
```

1. One code point -> that key (so `"+"` is the plus key).
2. Ends with `"++"` -> key `+`, the text before the two characters holds the modifiers.
3. Otherwise split at the last `+`. No `+` -> the whole text is the key name.
4. Trim each part unless it is only spaces (`"Control+ "` is Control+Space).
5. Duplicate modifiers count once.

**Errors** (thrown before any click, focus or event):

| Case | Text |
|---|---|
| unknown modifier, or empty one (`"+a"`) | `Unknown modifier "Foo" in "Foo+a". Modifiers: Control (Ctrl, ControlOrMeta), Alt, Shift, Meta (Cmd).` |
| unknown key | `Unknown key "Retrun" in "Control+Retrun". Use one character or a key name such as Enter, Tab, Escape, ArrowLeft, PageDown, Delete, F1-F24.` |
| no key (`"Control+"`) | `No key after "+" in "Control+". The plus key is "+" or "Plus", e.g. "Control++".` |
| chord given to keyDown / keyUp | `keyDown takes one key, not "Control+a". Call keyDown("Control") then keyDown("a"), or use pressKey("Control+a").` |

`requireKeyName` in `keyboard.ts` keeps the message for a missing or non-string key.

### 2. `input.ts`

- `keyInputRoute`: `electron` only when today's condition holds **and** `keyDefinition(id, false).accelerator !== null`;
  otherwise `cdp` (so `Control+é` reaches the page through CDP instead of arriving as `""`).
- `electronKeyboardInputEvent`: remove the local `acceleratorKeys` map; `keyCode` = the accelerator from step 1.
- `eventParams`: take everything from `keyDefinition(id, shift)`; `text` / `unmodifiedText` still only on `keyDown`
  without Control/Alt/Meta.
- `pressKey`: replace the split and filter with `parseKeyChord(key)`; the rest of the press/release order stays.
- `dispatchKeyDown` / `dispatchKeyUp`: the held map is per registration and stores `{ route, sessionId }`:

```ts
const keys = inputRouteState.heldKeys(cdp);
keys.set(key, { route, sessionId });
```

- `typeMappedCharacter`: still reads `KEY_DEFINITIONS[key]` only. Compute `modifiers | MODIFIER_BITS.Shift` locally
  instead of adding `Shift` to the held map and deleting it (same value sent).
- Synthetic path: use `parseKeyChord` and `keyDefinition(key, shift)` for `key`, `code`, `keyCode`, and the chord's
  modifiers for the flags. `Shift+a` now gives key `A`, `Shift+1` gives `!`.

### 3. `input-route-state.ts`

```ts
export interface HeldKey { route: KeyInputRoute; sessionId?: string }
private readonly keysByRegistration = new Map<string, Map<string, HeldKey>>();
private readonly modifiersSuppressed = new Map<string, number>();

heldKeys(cdp): Map<string, HeldKey>
releaseHeldKey(cdp, key): void                    // any frame of the registration
heldModifierMask(cdp): number                     // OR of MODIFIER_BITS over heldKeys; 0 while suppressed
withoutHeldModifiers<T>(cdp, run: () => Promise<T>): Promise<T>   // depth counter, decremented in finally
```

- `clearTarget(cdp, sessionId)`: delete the held keys whose `sessionId` equals the argument (plus the pointer state as
  today).
- `release`: first `undo.keyUp(cdp, key, sessionId)` for a copy of the held map (context loss -> `clearTarget`, another
  error -> remembered), then the pointer routes, hover and pointer-rest steps as today. Keys are up before the buttons
  are released, so the direct `cdp.send` mouse events there need no mask.

### 4. `keyboard.ts`

- `pressKeyOnTarget`: `parseKeyChord(key)` before `keyboardAction`. `keyDownOnTarget` / `keyUpOnTarget`:
  `parseSingleKey(key, ...)` first and pass the id on.
- `keyboardAction`: the focus click runs without held modifiers:

```ts
await inputRouteState.withoutHeldModifiers(action.cdp, () => clickElement(target, locator, { ...options, checkClick: false }));
```

### 5. `pointer-actions.ts`, body of `dispatchMouseEvent` only

```ts
const held = inputRouteState.heldModifierMask(cdp);
const modifiers = (typeof params.modifiers === "number" ? params.modifiers : 0) | held;
await cdp.send("Input.dispatchMouseEvent", held ? { ...params, modifiers } : params, sessionId);
```

Paths covered: click (including the recheck moves), hover, mouseDown, mouseMove, mouseUp, wheel, clickAt, dragTo,
drag, and the label click of `check`. All are user actions, so all carry held modifiers. An explicit `modifiers`
option is OR-ed with the held ones.

### 6. Outside this task's files (coordinate with US-2515)

- `forms.ts`, `typeTextInto`: wrap its focus `clickElement` in `withoutHeldModifiers` (otherwise `type` while Control
  is held Ctrl+clicks the field).
- US-2515's drag file, **proposal**: give `Input.dispatchDragEvent` the mask,
  `modifiers: modifierFlags | inputRouteState.heldModifierMask(cdp)`, so `drop` sees ctrlKey (Ctrl-drag = copy), as
  the press and release of the same drag do.

### 7. Help and guides

`browser-automation-members.ts`:

- `pressKey` help, add: `key is one character or a key name (Enter, Tab, Escape, ArrowLeft/Left, PageDown, Delete, F1-F24, …; any case), after optional Control (Ctrl, ControlOrMeta), Alt, Shift, Meta joined by "+". "Shift+1" types "!"; the plus key is "+" or "Plus". An unknown name is an error.`
- `keyDown` summary: `Hold one key (no "+" chord) until keyUp; held Control/Alt/Shift/Meta also apply to mouse actions.`
- `keyUp` summary: `Release the key held with keyDown (one key, options as pressKey).`

`src/renderer/api/types/automation.d.ts` (copied to `assets/editor-types/`): the same two facts in the `pressKey`,
`keyDown` and `keyUp` comments.

`assets/guides/agents/browser-automation.md`, paragraph "For keys": the grammar in one sentence, "`keyDown` takes one
key", and "held modifiers apply to `click`, `wheel`, drag and the other mouse actions until `keyUp`; the click that
`pressKey` or `type` uses to focus a target does not carry them". Run `npm run guides:check`.

## Tests

New module `integration-test/tests/browser/automation/keys/keys.test.mjs` (area `browser/automation/keys`), with
fixtures `integration-test/fixtures/http/browser/automation/keys.html` (an input, a box, a log of key and mouse
events; inside an iframe it posts each entry to `parent`) and `keys-frame.html` (records those messages and embeds
`keys.html` with `hostname = "localhost"`). Every test uses its own page, releases held keys in `finally`, and reads
the log after the call returns (input dispatch is awaited; use `ctx.waitFor` for the iframe messages).

| Test | Steps | Today |
|---|---|---|
| `ctrl+a` and `ControlOrMeta+a` select all | fill input, `pressKey` each, read `selectionStart/End`, value unchanged | types `a` |
| unknown key and modifier | `pressKey("Retrun")`, `("Foo+a")`, `("Control+")`, `keyDown("Control+a")`; error texts; log and value empty | silent |
| punctuation | `?`, `Shift+1`, `+`, `é`: value `?!+é`; `code`/`keyCode` of `!` is `Digit1`/49 | nothing / `1` / error |
| plus chords | `Control+Alt++` gives key `+` with ctrlKey and altKey; `Control++` does not throw and sends Control (the browser zoom takes the key, so do not assert it; reset zoom in `finally`) | error |
| aliases | `pressKey("esc")`, `("Left")`, `("Del")`: event keys `Escape`, `ArrowLeft`, `Delete` | `""` |
| Control held over clicks | `keyDown("Control")`, click twice: both ctrlKey; `keyUp`, click: false | false |
| wheel and hover | `keyDown("Shift")`, `wheel`, `hover`: shiftKey (Shift, because Control+wheel zooms) | false |
| focus click stays plain | `keyDown("Control")`, `type("#input", "x")` and `pressKey("z", { target })`: their `mousedown` has no ctrlKey | guard |
| tabs do not share | two pages; `keyDown("Control")` on one; click on the other: false | guard |
| iframe | `keyDown("Control")`, click a ref in the iframe: ctrlKey; `keyUp` | false |
| keyUp in another frame releases | `keyDown("Control", { target: iframe ref, focus: "focus" })`, `keyUp("Control")` without target, click and `pressKey("b", { target: iframe ref })`: no ctrlKey | key stays held in the iframe route |
| slow typing unchanged | `type(input, "a!é+", { slowly: true })`: value right, keydown only for `a` | guard |

No clipboard. A board test is not needed: boards use the same CDP code with a session id, which the iframe test covers.
Run: `npm run test:ui -- --area browser/automation/keys --with virtual-desktop,git --desktop 2`.

## Concerns

- **Can a modifier stay stuck?** `keyUp` removes it whatever frame it was pressed in, also when the send fails. Tab,
  popup, frame retire and test-page release call `release`; a lost context on a key send drops that frame's keys. A
  navigation keeps the key held, as a real keyboard does.
- **App window (`window.screen`)** is never released: a forgotten `keyDown("Control")` lasts until `keyUp` or a window
  reload, and now also affects `window.screen` clicks. This is the meaning of holding a key; tests use `finally`.
- **Two tabs** have different registration keys, so they never share a mask.
- **Existing test that clicks with Control held:** `editors/image/annotations.test.mjs` clicks an annotation tool
  between `keyDown` and `keyUp`. That click becomes a Ctrl+click. The toolbar does not branch on it as far as read;
  check this once by hand in the dev app (the module is not one of this task's tests).
- **`Control+A`** stays `a` without shift on the Electron route and `A` without shift on the CDP (board) route, as
  today. Not unified.
- **DOM key names outside the table** (rare ones such as `TVPower`) worked as a bare `event.key` and now fail with a
  clear error. Add a row when one is needed.
- **Text on new characters:** `pressKey("?")` now also inserts `?` into a focused field and fires `keypress`; pages
  that listen for `event.key` see the same key.
- **Code names** (`KeyA`, `Digit1`, `Numpad1`) are errors; they never worked.
- **`Shift` with a character outside the US layout** types the character as written.
- **Suppression is a counter per registration:** a mouse call running in parallel with a focus click on the same tab
  would also lose the held modifiers. Calls on one page are sequential in practice.
- **US-2515 overlap:** `keyboard.ts` and `forms.ts` call `clickElement`; if its signature or file changes, only the
  two wrapped calls follow.

## Acceptance criteria

- [x] `parseKeyChord` is the only key-name parser; trusted and synthetic paths use it.
- [x] Unknown modifier, unknown key, missing key and a chord given to `keyDown`/`keyUp` fail with the texts above and
      send nothing.
- [x] Every name in "Key names in use" behaves as before.
- [x] `?`, `Shift+1`, `+`, `Control++`, `ctrl+a`, `ControlOrMeta+a` behave as in the tables.
- [x] Slow typing sends the same events as before.
- [x] A held modifier is on every mouse and wheel event of its tab, over all frames, not on focus clicks, and is gone
      after `keyUp` from any frame.
- [x] Help, types and the guide updated; `npm run typecheck`, `npm run lint`, `npm run guides:check` pass.

## Files changed

| File | Change |
|---|---|
| `src/renderer/automation/key-chord.ts` | new: table, modifier bits, parser |
| `src/renderer/automation/input.ts` | use the parser and definitions; per-registration held keys |
| `src/renderer/automation/input-route-state.ts` | held keys per registration, mask, suppression, release |
| `src/renderer/automation/keyboard.ts` | validate first; plain focus click |
| `src/renderer/automation/pointer-actions.ts` | body of `dispatchMouseEvent` only |
| `src/renderer/automation/forms.ts` | plain focus click in `typeTextInto` |
| `src/renderer/scripting/ai-vision/browser-automation-members.ts` | help text |
| `src/renderer/api/types/automation.d.ts`, `assets/editor-types/automation.d.ts` | comments |
| `assets/guides/agents/browser-automation.md` | key paragraph |
| `integration-test/tests/browser/automation/keys/keys.test.mjs`, two fixtures | new |

## Files that need no change

`mouse.ts` (US-2515), `synthetic.ts`, `browser-playwright-aliases.ts`, `src/main/cdp-key-input.ts`,
`ipc/main/cdp-handlers.ts`, `ipc/browser-ipc.ts`, `board-frame-composition.ts`, `BrowserPopupModel.ts`,
`BrowserTestRun.ts`.

## Progress

- [x] Tests written and run on unfixed code
- [x] `key-chord.ts`, `input.ts`
- [x] `input-route-state.ts`, `keyboard.ts`, `dispatchMouseEvent`, `forms.ts`
- [x] Help, types, guide
- [x] Tests run, typecheck, lint, guides check

## Test results

`browser/automation/keys`, before the change: 9 failed, 3 passed (the three guards: plain focus click, tabs do not
share, slow typing). After: 12 passed, 0 failed, 0 skipped.

`editors/image`, the one test "Primary modifier reveals annotation controls and pin keeps them visible": 1 passed.

`npm run typecheck`, `npm run lint` and `npm run guides:check` pass. The `Input.dispatchDragEvent` mask in
`drag.ts` has no test.

## Notes from implementation

- `typeMappedCharacter` asks `hasKeyOfItsOwn` in `key-chord.ts`, so the table stays private there.
- The keys paragraph of the guide is shorter than planned: the page was over its size limit.
