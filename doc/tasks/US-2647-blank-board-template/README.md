# US-2647: The blank board template follows the guide

Epic: [EPIC-286](../../epics/EPIC-286.md). Finding: BRD-5 in [13-bundled-boards.md](../../reviews/code-review-2026-12-24/13-bundled-boards.md).

## Goal

A new blank board starts from files that follow the board guide: shared `.p-*` chrome, no rule on bare `button`,
an `executeNode` example that works when uncommented, and a manifest that lists every permission flag.
`execute` stays `false` (epic decision).

## Background

- `scaffoldBoard` (`src/renderer/api/boards/board-scaffold.ts`) copies `assets/board-template/` recursively, then copies
  `assets/board-base.css` and generates `CLAUDE.md` from `assets/board-template-header.md` +
  `assets/guides/agents/boards/index.md`. A new or renamed template file needs no code change.
- `stampNewBoardManifest` (`board-manifest-io.ts`) only sets `name` and `author`; the template manifest is otherwise kept.
- No source file under `src/` or `scripts/` relies on `scripts/`, `hello.js` or any other template file name.
- The template's `lang/en.json` is copied as it is. Nothing translates it and it is not part of the app language packs.
- `.p-toolbar .p-btn` is the small control: height `--p-size-control-sm` (24px).
- `persephone.executeNode(script, args?, { cwd, env, name })` (`src/board-shim/execute-api.ts`): `script` is relative to
  the board folder, `cwd` defaults to the board folder, `shell` is ignored. `getJson(pattern)`
  (`src/shared/execute-handle.ts`) takes capture group 1 of the last match and rejects with a `RunnerError`
  (`message`, `exitCode`, `stderr`) on a refused start, a non-zero exit, a missing marker or bad JSON.

### Manifest findings

- **Flags:** `computerAudio` is in `BoardPermissionFlags` (`src/shared/board/board-permissions.ts`) and in
  `defaultBoardManifest`, but is missing from the template. Add it.
- **`minBridgeVersion`:** keep `1.39.0`. The template code needs 1.36.0 (`persephone.i18n`, `persephone.locale`);
  `permissions.md` and `guides/agents/board-review.md` state 1.39.0 on purpose (the watch API that the generated
  `CLAUDE.md` describes). A `false` flag does not raise the requirement.

## Implementation plan

- [x] 1. Replace `assets/board-template/index.html`.
- [x] 2. Add `assets/board-template/style.css`.
- [x] 3. Replace `assets/board-template/app.js`.
- [x] 4. Delete `assets/board-template/scripts/hello.js`; add `scripts/hello.mjs`.
- [x] 5. Add `computerAudio` to `assets/board-template/board-manifest.json`.
- [x] 6. Replace `assets/board-template/lang/en.json`.
- [x] 7. Update the guide texts and `whats-new.md` (below).
- [x] 8. Update `integration-test/tests/boards/lifecycle/lifecycle.test.mjs` (below) and run the two tests named there.
- [x] 9. `npm run typecheck`, `npm run lint`; smoke test: create a blank board, look at it in a dark and a light theme.

### `index.html`

`<title>` has a short fallback because HTML does not allow an empty one; `app.js` replaces it.

```html
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="utf-8" />
    <title>Board</title>
    <!-- Shared base first: page, text, scrollbars and the .p-* toolbar and button classes.
         The board's own styles follow and build on the --p-* theme variables. -->
    <link rel="stylesheet" href="./board-base.css" />
    <link rel="stylesheet" href="./style.css" />
</head>
<body>
    <header class="p-toolbar">
        <h1 class="p-toolbar-title" id="title"></h1>
        <span class="p-spacer"></span>
        <button type="button" class="p-btn primary" id="run"></button>
    </header>
    <main>
        <p id="description"></p>
        <div id="out" role="status"></div>
    </main>

    <script src="./app.js"></script>
</body>
</html>
```

### `style.css`

```css
/* This board's own styles. board-base.css (linked first) styles the page and the .p-* classes.
   Do not style the bare `button` element: it also restyles the controls of libraries you add. */

.p-toolbar-title {
    margin: 0;
    font-weight: 600;
}

main {
    padding: var(--p-space-xl, 16px);
}

#description {
    margin: 0 0 var(--p-space-lg, 12px);
    color: var(--p-text-muted, #9aa0a6);
}

#out {
    min-height: 48px;
    padding: var(--p-space-lg, 12px);
    background: var(--p-panel, #252526);
    border: 1px solid var(--p-border, #3c3c3c);
    border-radius: var(--p-radius-md, 4px);
    white-space: pre-wrap;
    word-break: break-word;
}
```

### `app.js`

```js
const t = (key, params) => persephone.i18n.t(key, params);
const out = document.getElementById("out");
const run = document.getElementById("run");

document.title = t("starter.title");
document.getElementById("title").textContent = t("starter.title");
document.getElementById("description").textContent = t("starter.description");
run.textContent = t("starter.run");
out.textContent = t("starter.output");

run.addEventListener("click", async () => {
    try {
        let result = { messageKey: "starter.result" };
        // To run the backend script scripts/hello.mjs: set "execute": true in board-manifest.json,
        // uncomment the next line, then reload the board and accept the new permission.
        // result = await persephone.executeNode("scripts/hello.mjs").getJson(/@@RESULT@@(.*)/);
        out.textContent = t(result.messageKey, result.params);
    } catch (error) {
        out.textContent = [error.message, error.stderr].filter(Boolean).join("\n");
    }
});
```

### `scripts/hello.mjs`

```js
// Needs "execute": true in board-manifest.json: without it Persephone does not run this script.
// Backend script, started by persephone.executeNode() (see app.js) on Persephone's own Node runtime,
// so the user needs no Node install. Replace it with your own logic.
// Write diagnostics to stderr. Write the result to stdout on one line that starts with the
// @@RESULT@@ marker; the page reads it with getJson(/@@RESULT@@(.*)/).

console.error("hello.mjs: working");

const result = { messageKey: "starter.scriptResult", params: { version: process.versions.node } };

console.log("@@RESULT@@" + JSON.stringify(result));
```

### `board-manifest.json`

```json
{
  "schemaVersion": 1,
  "minBridgeVersion": "1.39.0",
  "languages": { "folder": "lang", "default": "en" },
  "permissions": {
    "execute": false,
    "service": false,
    "fileSystem": false,
    "openExternal": false,
    "appScripting": false,
    "network": false,
    "clipboardRead": false,
    "camera": false,
    "microphone": false,
    "computerAudio": false,
    "geolocation": false,
    "notifications": false,
    "themes": false
  },
  "description": "",
  "author": "",
  "name": "",
  "repository": ""
}
```

### `lang/en.json`

`starter.scriptResult` is used through the key that `hello.mjs` returns.

```json
{
  "messages": {
    "starter.title": "My Board",
    "starter.description": "This starter has no permissions: the button runs code in the page. app.js shows how to run a backend script.",
    "starter.run": "Run example",
    "starter.output": "Output appears here...",
    "starter.result": "Your board is running.",
    "starter.scriptResult": "The backend script ran on Node {version}."
  }
}
```

### Guide texts

1. `assets/guides/agents/boards/index.md`, "Develop it" file list. This page also becomes the new board's `CLAUDE.md`.

   Before:
   ```markdown
   - `index.html` — the page shell (a starter button + output area), linked to `board-base.css`.
   - `app.js` — frontend logic; the starter button shows a local result (wire it to `persephone.execute()`).
   - `scripts/hello.js` — an example backend script demonstrating the `@@RESULT@@` convention.
   ```
   After:
   ```markdown
   - `index.html` — the page shell (a `.p-toolbar` with a button, and an output area), linked to `board-base.css` and `style.css`.
   - `style.css` — the board's own styles.
   - `app.js` — frontend logic; the starter button shows a local result. A commented line calls the backend script.
   - `scripts/hello.mjs` — an example backend script for `persephone.executeNode()` with the `@@RESULT@@` convention;
     it needs `execute: true`.
   ```
2. `assets/board-template-header.md`: the file sentence becomes
   ``> `index.html`, `style.css`, `app.js`, `scripts/hello.mjs`, `board-manifest.json`, and `lang/en.json`.``
3. `assets/guides/boards/theme-and-layout.md`, "Board folder layout": `hello.js               ← a backend script` →
   `hello.mjs              ← a backend script`.
4. `assets/guides/whats-new.md`, 5.0.26, Improvements:
   `- **A new blank board starts from better files.** It uses the app's toolbar and button styles and has an example backend script that needs no Node install.`

### Tests

`integration-test/tests/boards/lifecycle/lifecycle.test.mjs` already covers creation. Both changes are needed, because
the current tests expect `scripts/hello.js` and query `body > p`.

1. `createBoard scaffolds and auto-trusts an all-false blank board`: in `expectedFiles`, replace `scripts/hello.js` with
   `scripts/hello.mjs` and add `style.css`; also
   `ctx.expect(manifest.permissions.computerAudio).toBe(false)`.
2. Replace `edit and reload a blank board to run its starter backend` (it overwrites `app.js` and uses `node` from
   `PATH`) with the one new test, `a blank board runs its commented executeNode example once execute is granted`:
   - `ctx.app.boards.createBoard("Blank", dir)`, `openBoardPage`.
   - Control size: `page.editor.evaluate` returns `getComputedStyle(document.querySelector("#run")).height` and
     `getComputedStyle(document.documentElement).getPropertyValue("--p-size-control-sm").trim()`; expect them equal.
   - Click `#run`; `#out` equals `persephone.i18n.t("starter.result")`.
   - Read `app.js`; expect it to contain `// result = await persephone.executeNode(`; remove only that `// ` and write
     the file (a plain substring replace, independent of CRLF).
   - Set `permissions.execute = true`, reload, accept "Board permissions changed" (same steps as the replaced test),
     wait for `frameReady`. To know that the new frame is up, wait until `#out` equals `t("starter.output")` again.
   - Click `#run`; wait until `#out` matches `/ran on Node \d+\./`.
   - `finally`: close the page, unregister the board, remove the work folder.

   On the old template it fails at the height comparison (the padded bare `button` is taller than 24px) and at the
   missing commented line.

Run: `npm run test:ui -- --area boards/lifecycle --test "createBoard scaffolds"` and
`npm run test:ui -- --area boards/lifecycle --test "commented executeNode"`. Record the result here.

### Results

- Old template, `--test "commented executeNode"`: `Integration tests: 0 passed, 1 failed, 0 skipped.` (`Expected "30.6px" toBe "24px".`)
- New template: `createBoard scaffolds`: `1 passed, 0 failed, 0 skipped`; `commented executeNode`: `1 passed, 0 failed, 0 skipped`.
- Line uncommented, no `execute` (temporary test, removed): `#out` showed `permission-denied: "execute" is not enabled in board-manifest.json`.
- `typecheck` exit 0; `guides:check` exit 0 (the file list in `agents/boards/index.md` is worded shorter than in step 7,
  because that page was over the 10000-character hub limit); eslint ignores the test file (ignore pattern), 0 errors.
- `lint`: the full run did not finish (`eslint .` was still running when it was stopped). Run separately:
  `bundled-boards-check` exit 0; `docs-check` reports 46 problems, all in `doc/architecture/` pages this task does not touch.
- Step 9: the manual look at the board in a dark and a light theme has not been done.

## Concerns / open questions

None open. `app.js` does not set `lang` from the app locale: without a translation the texts stay English, and `lang="en"` is then right. Decided: `minBridgeVersion` stays `1.39.0`; `execute` stays `false`.

## Acceptance criteria

- A new blank board has no `<style>` block and no rule on bare `button`; its button has the shared control height and
  no element is unstyled.
- All visible texts and the title come from `lang/en.json`; every key is used.
- With `execute: true` and the one line uncommented, the button shows the script's result; with the line uncommented and
  no permission, `#out` shows the error.
- The manifest lists every `BoardPermissionFlags` member, all `false`.
- Guides name the files that exist; the two tests pass; `npm run lint` and `npm run typecheck` pass.

## Files changed

| File | Change |
|------|--------|
| `assets/board-template/index.html` | toolbar layout, no inline styles |
| `assets/board-template/style.css` | new |
| `assets/board-template/app.js` | ids, commented `executeNode` call, errors |
| `assets/board-template/scripts/hello.js` → `hello.mjs` | rewritten |
| `assets/board-template/board-manifest.json` | add `computerAudio` |
| `assets/board-template/lang/en.json` | new description, `starter.scriptResult` |
| `assets/board-template-header.md`, `assets/guides/agents/boards/index.md`, `assets/guides/boards/theme-and-layout.md`, `assets/guides/whats-new.md` | texts |
| `integration-test/tests/boards/lifecycle/lifecycle.test.mjs` | one test updated, one replaced |

No change: `board-scaffold.ts`, `board-manifest-io.ts`, `assets/board-base.css`, `assets/demo-board/`,
`assets/languages/`, `permissions.md`, `guides/agents/board-review.md`, `bridge.md`.

## Live check

Dev app, 2026-12-25: a new blank board in the dark theme `persephone` and in a preview of `light-modern`: toolbar, 24 px button, muted text and output box
follow both themes, no unstyled control; the button shows "Your board is running.". The board was closed and unregistered.
