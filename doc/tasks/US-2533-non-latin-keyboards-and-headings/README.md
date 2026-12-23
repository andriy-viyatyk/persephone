# US-2533: Shortcuts and heading anchors for non-Latin scripts

**Epic:** [EPIC-269](../../epics/EPIC-269.md) · **Findings:** EDC-B16, EDC-B15 · **Status:** Implemented

## Goal

Letter shortcuts work with a keyboard layout that types no Latin letters (Ukrainian, Greek, …), and headings in any
script get anchors. Nothing that works today stops working, and old heading links keep resolving.

## Background

### Shortcuts

`src/shared/keymap.ts` matches by `event.code` (`matchesShortcut`). It is used only by
`api/internal/KeyboardService.ts`, behind a `switch (e.code)`. The other letter shortcuts compare `event.key` with a
Latin letter.

`keymap.ts` imports `shared/platform.ts`, which reads `process.platform` at load:

| Bundle | Can load `keymap.ts`? |
|---|---|
| renderer, main | yes |
| preload-webview | yes (`process` exists in a preload), but it needs none of the platform part |
| board-shim (IIFE in the board frame) | **no**, there is no `process` |
| uikit (renderer) | **no**: lint zone `uikitZone` allows only `core/`, `theme/`, `uikit/` and `shared/disposable-store.ts` |

So the letter rule moves to a new module without imports, `src/shared/shortcut-keys.ts`. There is no
re-export and no second list: every call site imports from that module. It gets a second stated exception in `uikitZone`.

### Headings

`editors/markdown/rehypeHeadingIds.ts` `slugifyHeading` keeps only `\w` (ASCII). Ids are assigned **after**
`rehype-sanitize` (`MarkdownBlockView.renderTree`), so the sanitizer does not touch them; `clobber` is empty, so
author ids are kept too. `findAnchorTarget` (`MarkdownBlockView.ts`) tries: exact id, case-insensitive id, then the
slug of the fragment against the slug of each heading's text. `CSS.escape` handles non-ASCII ids.

Fragments arrive decoded on every path: the preview's link click (`MarkdownBodyView.onLinkClickCapture`,
`decodeURIComponent`), `content/link-utils.ts` `splitUrlFragment` (`data.fragment`, used by the parsers and schemes,
then `revealFragment`). No change there.

`hast-dom.ts` `applyHastProperties` writes a `dataLegacyAnchor` property as the attribute `data-legacy-anchor`.
The sanitize schema allows no `data-*` attributes, so a document cannot set this one itself.

## Implementation plan

### 1. New `src/shared/shortcut-keys.ts`

- [x] No imports at all (say so in the header comment: board frame, guest preload, uikit and main load it).
- [x] Move `ShortcutModifier`, `ShortcutDescriptor` and the `shortcut()` helper here from `keymap.ts`.

```ts
export interface ShortcutKeyEvent { readonly code: string; readonly key: string; }
export interface CtrlShortcutEvent extends ShortcutKeyEvent {
    readonly ctrlKey: boolean; readonly altKey: boolean; readonly shiftKey: boolean;
}

export const letterShortcuts = {
    find: shortcut("KeyF", "F"),
    undo: shortcut("KeyZ", "Z"),
    selectAll: shortcut("KeyA", "A"),
    copy: shortcut("KeyC", "C"),
    cut: shortcut("KeyX", "X"),
    paste: shortcut("KeyV", "V"),
    reload: shortcut("KeyR", "R"),
    save: shortcut("KeyS", "S"),
    focusAddress: shortcut("KeyL", "L"),
} as const;

const LATIN_LETTER = /^[a-z]$/i;
const LETTER_CODE = /^Key[A-Z]$/;

/** For a letter shortcut the typed Latin letter decides; the physical key counts only when the layout types none. (Final rule, see Concerns.) */
export function isShortcutKey(event: ShortcutKeyEvent, descriptor: ShortcutDescriptor): boolean {
    if (LATIN_LETTER.test(event.key) && LETTER_CODE.test(descriptor.code)) {
        return descriptor.code === `Key${event.key.toUpperCase()}`;
    }
    return event.code === descriptor.code;
}

/** Ctrl + the key. Alt is refused (AltGr types letters and can arrive as Ctrl+Alt). Shift is the caller's. */
export function isCtrlShortcut(event: CtrlShortcutEvent, descriptor: ShortcutDescriptor): boolean {
    return event.ctrlKey && !event.altKey && isShortcutKey(event, descriptor);
}

/** Ctrl + the key without Shift and Alt. */
export function isPlainCtrlShortcut(event: CtrlShortcutEvent, descriptor: ShortcutDescriptor): boolean {
    return !event.shiftKey && isCtrlShortcut(event, descriptor);
}
```

### 2. `src/shared/keymap.ts`

- [x] No re-export and no second list: `keymap.ts` only imports what it uses (the types, `shortcut()`,
  `isShortcutKey`, and `copyImage: letterShortcuts.copy`). Call sites import `letterShortcuts` and the functions
  directly from `shortcut-keys.ts`. `ShortcutEvent` gets `readonly key: string`.

```ts
// before
if (event.code !== descriptor.code || !isPrimaryModifier(event)) return false;
// after
if (!isShortcutKey(event, descriptor) || !isPrimaryModifier(event)) return false;
```

`KeyboardService.ts` does not change: its `switch (e.code)` reaches `matchesShortcut` only when the code already
matches, so the letter branch never changes a window shortcut.

### 3. Call sites

Modifiers: "any" = not checked. Meta is left as it is everywhere.

| Site | Accepted today | Accepted after |
|---|---|---|
| Markdown find | Ctrl or Meta; Alt any; Shift off (key is lower-case `f`) | Ctrl or Meta; no Alt; no Shift |
| Image undo | primary; Alt any; Shift any | primary; no Alt; Shift any |
| Image copy (viewport) | primary (else Ctrl); Alt any; Shift off | primary (else Ctrl); no Alt; no Shift |
| Browser focus address | Ctrl; Alt any; Shift off | Ctrl; no Alt; no Shift |
| Browser find | Ctrl; Alt any; Shift any | Ctrl; no Alt; Shift any |
| Browser reload / hard reload | Ctrl; Alt any; Shift off / on | Ctrl; no Alt; Shift off / on |
| Tree search (`TreeProviderView`) | Ctrl; Alt any; Shift off | Ctrl; no Alt; no Shift |
| Select all, copy, cut, paste (3 files) | Ctrl; no Alt; no Shift | unchanged |
| Guest Ctrl+R (main) | Ctrl; Alt any; Shift selects hard reload | Ctrl; no Alt; Shift as before |
| Guest Ctrl+F (preload) | Ctrl; Alt any; Shift any | Ctrl; no Alt; Shift any |
| Board Ctrl+S (shim) | Ctrl or Meta; Alt any; Shift any | Ctrl or Meta; no Alt; Shift any |
| Test clipboard recorder Ctrl+V | Ctrl; Alt any; Shift any | Ctrl; no Alt; Shift any |

- [x] `editors/markdown/MarkdownBodyView.ts` `onKeyDown`:

```ts
// before
if (event.key === "f" && (event.ctrlKey || event.metaKey)) {
// after
if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && isShortcutKey(event, letterShortcuts.find)) {
```

- [x] `editors/image/ImageAnnotationInteraction.ts` `onKeyDown` (the `stopPropagation` is explained under
  "No key press is handled twice"):

```ts
// before
if (primary && event.key.toLowerCase() === "z" && model.drawingMode) {
    event.preventDefault();
    model.undo();
}
// after
if (primary && !event.altKey && isShortcutKey(event, letterShortcuts.undo) && model.drawingMode) {
    event.preventDefault();
    event.stopPropagation();
    model.undo();
}
```

- [x] `uikit/ImageViewport/ImageViewportView.ts` `onKeyDown`: replace `case "c":` with a `default:` branch
  (import from `../../../shared/shortcut-keys`):

```ts
default:
    if (!event.altKey && !event.shiftKey && isShortcutKey(event, letterShortcuts.copy)
        && (this.props.matchesPrimaryModifier?.(event) ?? event.ctrlKey)) {
        event.preventDefault();
        void this.copyToClipboard();
    }
    break;
```

- [x] `editors/browser/BrowserShortcutTable.ts`:

```ts
// before
matches: (event) => event.ctrlKey && event.key === "l",
matches: (event) => event.ctrlKey && event.key.toLowerCase() === "f",
matches: (event) => event.key.toLowerCase() === "r" && event.ctrlKey && !event.shiftKey,
matches: (event) => event.key.toLowerCase() === "r" && event.ctrlKey && event.shiftKey,
// after
matches: (event) => isPlainCtrlShortcut(event, letterShortcuts.focusAddress),
matches: (event) => isCtrlShortcut(event, letterShortcuts.find),
matches: (event) => isCtrlShortcut(event, letterShortcuts.reload) && !event.shiftKey,
matches: (event) => isCtrlShortcut(event, letterShortcuts.reload) && event.shiftKey,
```

- [x] `components/tree-provider/TreeProviderView.ts` `onRootKeyDown`:
  `event.ctrlKey && event.key === "f"` → `isPlainCtrlShortcut(event, letterShortcuts.find)`.
- [x] `components/tree-provider/CategoryViewModel.ts` `onKeyDown`:
  `e.ctrlKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "a"` → `isPlainCtrlShortcut(e, letterShortcuts.selectAll)`.
- [x] `components/tree-provider/tree-keyboard-actions.ts` `handleTreeClipboardKeyDown`:

```ts
// before
if (ProviderItemController.isEditableTarget(event)
    || !event.ctrlKey || event.altKey || event.shiftKey) return false;
const key = event.key.toLowerCase();
if (key !== "c" && key !== "x" && key !== "v") return false;
// after
if (ProviderItemController.isEditableTarget(event)) return false;
const action = (["copy", "cut", "paste"] as const).find((name) => isPlainCtrlShortcut(event, letterShortcuts[name]));
if (!action) return false;
```
  then `key === "v"` → `action === "paste"`, `"c"` → `"copy"`, `"x"` → `"cut"`.
- [x] `uikit/Tree/TreeKeyboardHandler.ts`: `tree.props.multiSelect && isPlainCtrlShortcut(e, letterShortcuts.selectAll)`.
- [x] `main/browser/BrowserGuest.ts` `handleInput`: delete `keyLower`.

```ts
// before
if (input.key === "F5" || (keyLower === "r" && input.control)) {
// after
if (input.key === "F5" || (input.control && !input.alt && isShortcutKey(input, letterShortcuts.reload))) {
```

- [x] `preload-webview/page-reporters.ts`:
  `e.ctrlKey && e.key.toLowerCase() === "f"` → `isCtrlShortcut(e, letterShortcuts.find)`.
- [x] `board-shim/frame-behaviours.ts`:

```ts
// before
if ((event.ctrlKey || event.metaKey) && (event.key === "s" || event.key === "S")) {
// after
if ((event.ctrlKey || event.metaKey) && !event.altKey && isShortcutKey(event, letterShortcuts.save)) {
```

  This changes no `window.persephone` member, so `BOARD_BRIDGE_VERSION` stays.
- [x] `editors/browser/test-run/page-clipboard-recorder.ts`: the function is serialized with `toString()`, so it
  cannot import the rule. Spell it out, with a comment that names `shared/shortcut-keys.ts`:

```ts
// before
const pasteShortcut = (event.ctrlKey && event.key.toLowerCase() === "v")
// after
const pasteShortcut = (event.ctrlKey && !event.altKey && (event.code === "KeyV" || event.key.toLowerCase() === "v"))
```

### 4. Lint zone

- [x] `eslint.config.mjs` `uikitZone`: add `"shared/shortcut-keys.ts"` to `except`, name it in the comment (no
  imports, the shortcut letter rule) and in the message.
- [x] `doc/architecture/overview.md`, Rule 6 line: name the second file.

### 5. Heading ids: `editors/markdown/rehypeHeadingIds.ts`

```ts
// before
.replace(/[^\w\s-]/g, "")
// after
.replace(/[^\p{L}\p{M}\p{N}\p{Pc}\s-]/gu, "")
```

- [x] Update the comment: the character set is GitHub's and `scripts/docs-check.mjs`'s; the one difference that
  stays is that the app collapses hyphen runs and trims them, `docs-check` does not.
- [x] Add the old rule and count its duplicates separately, as the old code did (author ids are not counted, an
  empty slug is not counted):

```ts
/** The rule before US-2533 (ASCII only). Kept so that links written against it still resolve. */
function legacySlug(text: string): string {
    return text.trim().toLowerCase().replace(/[^\w\s-]/g, "").replace(/[\s-]+/g, "-").replace(/^-+|-+$/g, "");
}

function nextId(base: string, used: Map<string, number>): string | undefined {
    if (!base) return undefined;
    const seen = used.get(base) ?? 0;
    used.set(base, seen + 1);
    return seen === 0 ? base : `${base}-${seen}`;
}

// assignId(heading, used, usedLegacy)
if (heading.properties.id) return; // author-supplied — leave alone
const text = textContent(heading);
const id = nextId(slugifyHeading(text), used);
const legacyId = nextId(legacySlug(text), usedLegacy);
if (id) heading.properties.id = id;
if (legacyId && legacyId !== id) heading.properties.dataLegacyAnchor = legacyId;
```

### 6. `editors/markdown/MarkdownBlockView.ts` `findAnchorTarget`

```ts
// before
const slug = slugifyHeading(fragment);
if (!slug) return null;
…
return headings.find((heading) => slugifyHeading(heading.textContent || "") === slug) ?? null;

// after
const comparable = (text: string) => slugifyHeading(text).normalize("NFC");
const slug = comparable(fragment);
if (slug) {
    const match = …headings.find((heading) => comparable(heading.textContent || "") === slug);
    if (match) return match;
}
// A link written for the ASCII-only slugs (`#rsum` for "Résumé", `#2` for "Крок 2").
return Array.from(root.querySelectorAll<HTMLElement>("[data-legacy-anchor]"))
    .find((element) => element.dataset.legacyAnchor === lower) ?? null;
```

The fragment is compared with the old slugs as written; it is never slugged with the old rule, which would turn
`#крок-3` into `3`.

### 7. Shipped guide with broken text

- [x] `assets/guides/scripting/api/pages.md` line 56 has a double-encoded arrow (`â†’`) in the `openFolder`
  heading. Write `→`. Without this the new rule keeps the `â`, and this one id of the 1,560 shipped headings would
  change. `assets/guides/scripting/index.md` has seven lines of the same damage (`â€”`, no heading): fix them too.

## No key press is handled twice

- Browser shell: the root listener runs before the document listener, calls `preventDefault`, and the global path of
  `BrowserShortcutTable.dispatch` skips a prevented event. Unchanged.
- Guest page: Ctrl+R is cancelled in `before-input-event`, so neither the page nor the host DOM sees it. Ctrl+F is
  seen only by the guest preload, which leaves it to a page that calls `preventDefault`.
- Trees: `TreeKeyboardHandler` select all and the tree clipboard keys call `stopPropagation`; so does tree search.
  Inside the menu bar a matched tree search therefore never reaches the menu bar's `KeyF` handler (with a Ukrainian
  layout today it does, because the tree does not match).
- Monaco: none of these handlers is an ancestor of a Monaco editor that handles the same key.
- Markdown Ctrl+Shift+F stays with `TextPageKeymap` (search in folder): find refuses Shift.
- Window shortcuts (`KeyboardService`, codes `W`, `N`, `O`): the new physical keys (`F Z A C X V R S L`) do not
  overlap them. The letter matches are the ones that work today, so **no new overlap appears**.
- One overlap exists today: on AZERTY the key labelled `Z` has code `KeyW`, so Ctrl+Z while drawing undoes a mark
  **and** `KeyboardService` closes the page (which then asks to discard the marks). The `stopPropagation` in step 3
  ends this for undo.
- Still open, not part of this task: on Dvorak the key labelled `R` has code `KeyO`, so Ctrl+R in the browser shell
  reloads and also opens the file dialog. Window shortcuts do not change in this epic.

## Other places checked, and why they stay

| Place | Reason |
|---|---|
| `editors/base/TextPageKeymap.ts`, `ui/sidebar/MenuBarView.ts` | already compare `event.code` |
| `api/internal/KeyboardService.ts` | `switch (e.code)` |
| `uikit/ImageViewport` `+ = - _ 0`, `main/windows/open-window.ts`, `BrowserGuest` zoom | digits and signs: out of scope |
| All other `event.key` comparisons in `src/renderer` (Enter, Escape, Tab, arrows, Home/End, PageUp/Down, Delete, Insert, F1–F12, space, Control/Meta/Shift) | named keys, the same in every layout |
| `automation/input.ts`, `automation/key-chord.ts`, `uikit/Dialog/dialog-keys.ts` | send keys, or test `keyCode 229` |
| `shared/voice-typing-shortcut.ts` | user-chosen chord, already built from `event.code` |
| `preload-webview/cinema-mode.ts`, `board-shim/board-context-menu.ts` | Escape only |
| `board-shim/frame-behaviours.ts` theme cycle | already `event.code` |
| `av-grid` (grid copy/paste, select all) | uses `code` and native clipboard events |
| `renderer/api/setup/configure-monaco.ts`, `editors/monaco/MonacoBodyView.ts` | Monaco key codes; Monaco handles layouts |

## Concerns (resolved)

- **US position on Latin layouts:** changed at the final review. The first version also took the US position, so QWERTZ Ctrl+Y
  (physical `KeyZ`) undid a mark. Now only the labelled letter works there.
- **NFC/NFD:** ids keep the text's own form (as GitHub does). Only the tolerant comparison normalizes to NFC.
- **Mixed scripts:** `Крок 2` was `2`, is `крок-2`; `#2` resolves through the old slug. If another heading is now
  exactly `2`, the exact id wins.
- **Only emoji or signs:** no id, as today. A variation selector is a mark, so `## ⚠️ Warning` gets `️-warning`
  (with U+FE0F in front), as on GitHub; `#warning` still works through the old slug.
- **Shipped guides:** old and new ids were compared over all of `assets/guides` (145 files, 1,560 headings) with the
  app's parser. One differs, the damaged `openFolder` heading (step 7). After that fix no id changes.
- **Copy, cut, paste** are not tested: they write the system clipboard. The image copy key is not tested for the
  same reason.
- **Test method:** the tests raise synthetic `keydown` events (automation key presses describe a US keyboard only).
  For the guest Ctrl+R the guest's `before-input-event` is emitted from a main script. A test by hand with a real
  Ukrainian layout is still worth doing at completion.

## Acceptance criteria

- [x] With a Ukrainian layout: Ctrl+F (Markdown, Explorer tree, browser shell, web page), Ctrl+R (browser shell, web
  page), Ctrl+Z (image drawing), Ctrl+S (board) work.
- [x] With a German layout Ctrl+Z still undoes; Ctrl+Shift+F in Markdown does not open the find bar.
- [x] A table-of-contents link to a Cyrillic heading scrolls to it, also with `-1`.
- [x] `#rsum`, `#rsum-1` and `#2` still reach `Résumé` and `Крок 2`.
- [x] The new tests pass with 0 skipped; `npm run typecheck`, `npm run lint` and `npm run guides:check` pass.

## Tests

Helper: `integration-test/tests/helpers/layout-keys.mjs`. Run:
`npm run test:ui -- --area editors/markdown,editors/image,browser/navigation,sidebar/explorer,boards/bridge --test "Keyboard layout:" --with virtual-desktop,git --desktop 2`
and `--area editors/markdown --test "Heading anchors:"`.

| Test | Module | Before the fix |
|---|---|---|
| Keyboard layout: Ctrl+F opens the Markdown find bar on a Ukrainian layout | editors/markdown | failed: find bar stays closed |
| Keyboard layout: Ctrl+Shift+F in a Markdown page does not open the find bar | editors/markdown | passed (guard) |
| Keyboard layout: Ctrl+Z undoes an image mark on a Ukrainian layout | editors/image | failed: the mark stays |
| Keyboard layout: Ctrl+Z still undoes an image mark on a German layout | editors/image | passed (guard) |
| Keyboard layout: Ctrl+F and Ctrl+R work in the browser shell on a Ukrainian layout | browser/navigation | failed: no find bar (reload step not reached) |
| Keyboard layout: Ctrl+F and Ctrl+R work inside a web page on a Ukrainian layout | browser/navigation | failed: no find bar (reload step not reached) |
| Keyboard layout: Ctrl+F searches the Explorer tree on a Ukrainian layout | sidebar/explorer | failed: no search field |
| Keyboard layout: Ctrl+S saves from a board on a Ukrainian layout | boards/bridge | failed: the key is not cancelled |
| Heading anchors: table-of-contents links scroll to Cyrillic headings, also a repeated one | editors/markdown | failed: `#встановлення` does not scroll |
| Heading anchors: old ASCII links to accented and mixed-script headings still work | editors/markdown | passed (guard) |

After the fix (2026-12-23): all ten pass, 0 skipped.

Control run on the unfixed code: with the helper's letters temporarily set to the Latin ones (`f`, `r`, `s`, `z`), the six
"on a Ukrainian layout" tests all passed, reload steps and the main-process event included. So the failures above are
caused by the letter only. The board test checks that the bridge cancels the key, not that a file was written.

## Files changed

| File | Change |
|---|---|
| `src/shared/shortcut-keys.ts` | new: letter descriptors and the letter rule, no imports |
| `src/shared/keymap.ts` | imports from `shortcut-keys.ts`, `matchesShortcut` also takes the typed Latin letter |
| `src/renderer/editors/markdown/MarkdownBodyView.ts` | find |
| `src/renderer/editors/image/ImageAnnotationInteraction.ts` | undo |
| `src/renderer/uikit/ImageViewport/ImageViewportView.ts` | copy image key |
| `src/renderer/uikit/Tree/TreeKeyboardHandler.ts` | select all |
| `src/renderer/editors/browser/BrowserShortcutTable.ts` | address, find, reload |
| `src/renderer/editors/browser/test-run/page-clipboard-recorder.ts` | paste key |
| `src/renderer/components/tree-provider/TreeProviderView.ts` | tree search |
| `src/renderer/components/tree-provider/CategoryViewModel.ts` | select all |
| `src/renderer/components/tree-provider/tree-keyboard-actions.ts` | copy, cut, paste |
| `src/main/browser/BrowserGuest.ts` | reload |
| `src/preload-webview/page-reporters.ts` | find |
| `src/board-shim/frame-behaviours.ts` | save |
| `src/renderer/editors/markdown/rehypeHeadingIds.ts` | Unicode slug, old slug attribute |
| `src/renderer/editors/markdown/MarkdownBlockView.ts` | NFC comparison, old slug lookup |
| `eslint.config.mjs`, `doc/architecture/overview.md` | uikit zone exception |
| `assets/guides/scripting/api/pages.md`, `assets/guides/scripting/index.md` | damaged characters |
| `integration-test/tests/helpers/layout-keys.mjs` and five test modules | tests (written) |

## Files that need no change

`KeyboardService.ts`, `TextPageKeymap.ts`, `MenuBarView.ts`, `markdown-sanitize.ts`, `hast-dom.ts`,
`MarkdownBodyView.ts` link handling, `content/link-utils.ts`, `scripts/docs-check.mjs`, `main/windows/open-window.ts`.
No catalog messages change, so there are no translations.
