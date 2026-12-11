# US-2380: One launch-input dispatcher

**Epic:** [EPIC-245](../../epics/EPIC-245.md) (Window layer) | **Finding:** PLT-2 (area report
[07](../../reviews/refactoring-2026-12/07-platform-shell.md)) | **Roadmap:** item 3.3 (§3.6) of the
[2026-12 review](../../reviews/refactoring-review-2026-12.md) | **Bugs kept fixed:** BUG-5, BUG-8

Order inside the epic: US-2379 -> **US-2380** -> US-2381. All three edit `src/main/open-windows.ts`. Re-read the file
after US-2379 lands; line numbers below are from the pre-US-2379 tree and drift, so search by symbol.

## Goal

One module owns "a launch arrived; open these inputs" for all three entry points (second instance, launcher pipe,
startup row), and one rule owns "this path is a board folder" for every launch entry point and for the
`openBoardWindow` IPC. `open-windows.ts` keeps window operations only and shrinks (guardrail 3).

## Background

### Today: three orderings of the same steps

1. **Second instance.** `src/main/main-setup.ts` (`app.on("second-instance")`) calls
   `openWindows.handleSecondInstance(stripTestInstanceOptions(commandLine), workingDirectory)`.
   `handleSecondInstance` calls `parseLaunchInputs` (from `launch-inputs.ts`), reveals the window when the list is
   empty (`bringToFront()`), then `dispatchLaunchInputs(inputs)`.
2. **`openWindows.dispatchLaunchInputs(inputs)`** (EPIC-233, US-2320, BUG-8): `bringToFront()` when any input is not a
   board; `handleLaunchInput` for each board input at once; then
   `void this.dispatchNormalInputs(inputs).catch(console.warn)`. `dispatchNormalInputs` filters the non-board inputs,
   calls `ensureNormalWindow()`, awaits that window record's `whenReady` (resolved by `markRendererReady`, which the
   `windowReady` IPC triggers), then calls `handleLaunchInput` for each. `handleLaunchInput` is a switch over
   `handleOpenFile` / `handleOpenUrl` / `handleOpenDiff` (each `ensureNormalWindow()`, `send("eOpenFile" |
   "eOpenExternalUrl" | "eOpenDiff", ...)`, `focus()`) and `openBoardWindow(input.path)`. Those three senders have no
   caller outside `open-windows.ts` (verified by grep; other `handleOpenUrl` hits are unrelated classes).
3. **Launcher pipe.** `src/main/pipe-server.ts` `handleMessage`: `OPEN <arg>` -> `parseLaunchArguments([arg], cwd)` ->
   `dispatchInputs` -> `openWindows.dispatchLaunchInputs`; `DIFF a\tb` -> `parseLaunchArguments(["diff", a, b], cwd)` ->
   same; `SHOW` -> `openWindows.bringToFront()`; `BOARD <root>` -> `void openWindows.openBoardWindowFromRequest(root)`
   with a logged `.catch` (US-2317, BUG-5). `BOARD` is the only message that does not use `parseLaunchArguments` or
   `dispatchLaunchInputs`.
4. **Startup row.** `src/main/main-services.ts`, service "window restoration":
   ```ts
   const boardStartupInput = takeBoardStartupInput();
   openWindows.restoreState(!boardStartupInput);
   if (boardStartupInput) {
       openWindows.openBoardWindow(boardStartupInput.path);
       void openWindows.dispatchNormalInputs(takeStartupInputsForMain());
   }
   ```
   `src/main/launch-inputs.ts` parses `process.argv` once at module load (`parseLaunchInputs`), splits the first board
   input out (`boardStartupInput ??= input` -- later board inputs are silently dropped) and keeps the rest in
   `startupInputs`. When there is NO board input, nothing is dispatched from main: the normal window's renderer pulls
   `startupInputs` through `api.getStartupInputs` (`src/ipc/main/files-handlers.ts` -> `launch-inputs.getStartupInputs`)
   in the "startup-inputs" row of `src/renderer/api/app-startup.ts`, which waits for
   `startupRestore.settled` + `startupRestore.ready` and then calls `context.openStartupInput(input)` for each input
   (skipped when `startupRestore.isClosed`), then `checkEmptyPage()` and `releaseStartupEvents()`.

### Board-root validation today: three different rules

| Entry point | Check | Where |
|---|---|---|
| CLI `--board`: cold start, second instance, OPEN/DIFF pipe, shortcuts | resolved path `isDirectory()` only | `parseLaunchArguments` in `src/main/utils.ts` |
| Pipe `BOARD`, `openBoardWindow` IPC | `existsSync(<root>/board-manifest.json)` (so also a directory) | `openWindows.openBoardWindowFromRequest` |
| Anything else reaching `openBoardWindow(root)` | `BoardRoot.from(root)` only (throws for non-absolute) | `openWindows.openBoardWindow` |

US-2317 added the manifest check to the IPC/pipe path because the pipe is reachable by any process of the same user
(BUG-5: the pipe `BOARD` message used to open a board window for any path). The pipe check must stay at least that
strong.

What a board window does for a folder without a manifest: the window loads, the renderer's "launch-board-window" row
(`app-startup.ts`) opens `persephone-board-link` for `appWindow.boardRoot`, and the board runtime reads the manifest
through `readBoardManifest` (`src/main/board-manifest-reader.ts`, which returns `null` when the file is missing).
There is no useful board to show, so a window for such a folder is a dead window. Applying the manifest rule to the
CLI parser therefore only removes dead windows; no working launch is lost. Board shortcuts are created only for
existing boards (`createBoardShortcut`), so they always point at a folder with a manifest.

### Test-mode and other dependents (checked)

- `src/main/test-mode/` has no reference to `handleSecondInstance`, `dispatchLaunchInputs`, `handleLaunchInput`,
  `launch-inputs` or `pipe-server`. It provides `stripTestInstanceOptions`, `hasTestInstanceOptions`,
  `hasTestControllerArguments`, `isTestInstance`, which stay where they are. `launch-inputs.ts parseLaunchInputs` keeps
  calling `hasTestControllerArguments` and `launchOperands` (which calls `stripTestInstanceOptions`);
  `main-setup.ts` keeps its own `hasTestInstanceOptions` + `stripTestInstanceOptions` pre-filter before the
  second-instance handler.
- A grep of `tests/`, `test-ui/`, `qa/`, `scripts/` and `launcher/` finds no reference to the moved method names. The
  pipe line protocol is implemented by the Rust launcher; it is not touched.
- Import zones in `eslint.config.mjs` (`import-x/no-restricted-paths`) restrict `renderer`, `shared`, `main/git`;
  nothing restricts `src/main` top-level files from importing each other. The only risk is a module cycle, handled in
  the plan below.

### Why the owner shape is this one

Guardrail 3 (god files only shrink: `open-windows.ts` is 529 lines, baseline 455) and guardrail 8-12 style rules
(one owner per rule; extract on the second copy). The new collaborator has one job: turn a launch into window
operations. `openWindows` stays the owner of window operations (`ensureNormalWindow`, `openBoardWindow`,
`bringToFront`, readiness).

## Implementation plan

### Design decisions (all resolved)

- **Module:** `src/main/launch-dispatch.ts`, plain exported functions (no class, no state; the startup inputs already
  live in `launch-inputs.ts`). Imports `openWindows`, `launch-inputs`, `utils`. `open-windows.ts` stops importing
  `launch-inputs`, so there is no cycle (`launch-dispatch` -> `open-windows`, one direction).
- **Board-root rule:** one function `resolveBoardRoot(candidate, cwd)` in `src/main/utils.ts`, next to
  `parseLaunchArguments`. It returns a `BoardRoot` or `undefined`. Used by `parseLaunchArguments` (so every launch
  entry point, including the pipe `BOARD` after it is routed through the parser) and by
  `openWindows.openBoardWindowFromRequest` (the IPC). Rule: path resolves, is a directory, AND contains
  `board-manifest.json` (`BOARD_MANIFEST_FILE`); `BoardRoot.tryFrom` must accept it. Not weaker than US-2317.
- **Startup:** one row calls one function, `dispatchStartupLaunch()`. See Concerns for the renderer pull and the "all
  board inputs" decision.

### Steps

- [x] **1. `src/main/utils.ts`: add the board-root rule and use it in `parseLaunchArguments`.**
  Add imports `import { BoardRoot } from "../shared/board/board-root";` and
  `import { BOARD_MANIFEST_FILE } from "../shared/board/board-manifest-schema";`. Add before `parseLaunchArguments`:
  ```ts
  /** The one board-folder rule for every launch entry point and the openBoardWindow IPC: the path resolves to a
   *  directory that holds board-manifest.json. The pipe is reachable by any process of this user, so a path that
   *  fails this never opens a window. */
  export function resolveBoardRoot(candidate: string, cwd: string): BoardRoot | undefined {
      const root = BoardRoot.tryFrom(path.resolve(cwd, candidate));
      if (!root) return undefined;
      try {
          if (!fs.statSync(root.path).isDirectory()) return undefined;
          return fs.existsSync(path.join(root.path, BOARD_MANIFEST_FILE)) ? root : undefined;
      } catch {
          return undefined;
      }
  }
  ```
  In `parseLaunchArguments` replace the `--board` branch body:
  ```ts
  // before
  const resolvedPath = path.resolve(cwd, boardPath);
  try {
      if (fs.statSync(resolvedPath).isDirectory()) inputs.push({ kind: "board", path: resolvedPath });
  } catch { /* Invalid board roots are ignored like invalid file inputs. */ }
  continue;
  // after
  const boardRoot = resolveBoardRoot(boardPath, cwd);
  if (boardRoot) inputs.push({ kind: "board", path: boardRoot.path });
  continue;
  ```
  (Invalid board roots are still ignored like invalid file inputs; keep that comment on the `if`.) `BoardRoot.path`
  is the same resolved absolute path with normalized separators; `openBoardWindow` already calls `BoardRoot.from(root)`
  on its argument, and the IPC already passes `identity.path`.

- [x] **2. `src/main/open-windows.ts`: use the rule in the IPC and add the readiness query.**
  Replace `openBoardWindowFromRequest`:
  ```ts
  // before
  openBoardWindowFromRequest = async (boardRoot: string): Promise<void> => {
      if (typeof boardRoot !== "string" || !boardRoot.trim()) throw new Error("Invalid board root.");
      const resolvedRoot = path.resolve(boardRoot);
      const identity = BoardRoot.from(resolvedRoot);
      if (!fs.existsSync(path.join(identity.path, BOARD_MANIFEST_FILE))) throw new Error(`Not a board folder: "${resolvedRoot}" is missing or has no board-manifest.json.`);
      this.openBoardWindow(identity.path);
  };
  // after
  openBoardWindowFromRequest = async (boardRoot: string): Promise<void> => {
      if (typeof boardRoot !== "string" || !boardRoot.trim()) throw new Error("Invalid board root.");
      const root = resolveBoardRoot(boardRoot, process.cwd());
      if (!root) throw new Error(`Not a board folder: "${boardRoot}" is missing or has no board-manifest.json.`);
      this.openBoardWindow(root.path);
  };
  ```
  (`path.resolve(boardRoot)` resolved against `process.cwd()`; `resolveBoardRoot(boardRoot, process.cwd())` is the same.)
  Add (replaces `dispatchNormalInputs`):
  ```ts
  /** The normal window, created if none is open, once its renderer can receive events (BUG-8). */
  whenNormalWindowReady = async (): Promise<void> => {
      const data = this.findWindowDataByOpenWindow(this.ensureNormalWindow());
      if (data?.whenReady) await data.whenReady;
  };
  ```
  Delete `handleSecondInstance`, `dispatchLaunchInputs`, `handleOpenFile`, `handleOpenDiff`, `handleOpenUrl`,
  `handleLaunchInput`, `dispatchNormalInputs`. Remove imports that become unused (verify with `npm run lint`):
  `parseLaunchInputs`, `LaunchInput`, `errMessage`, `fs`, `path`, `BOARD_MANIFEST_FILE`; keep `BoardRoot` (used by
  `openBoardWindow`); add `import { resolveBoardRoot } from "./utils";`. Keep `ensureNormalWindow`, `openBoardWindow`,
  `bringToFront` unchanged. If US-2379 already changed how these methods call `focus()`/reveal, carry the current
  form into step 3 instead of the `focus()` shown there.

- [x] **3. New `src/main/launch-dispatch.ts`.**
  ```ts
  import type { LaunchInput } from "../shared/launch-input";
  import { errMessage } from "../shared/utils";
  import { openWindows } from "./open-windows";
  import { parseLaunchInputs, takeBoardStartupInputs, takeStartupInputsForMain } from "./launch-inputs";

  /** Second instance: a launch with no inputs just reveals the app. */
  export function handleSecondInstance(commandLine: string[], workingDirectory: string): void {
      const inputs = parseLaunchInputs(commandLine, workingDirectory);
      if (inputs.length === 0) openWindows.bringToFront();
      dispatchLaunchInputs(inputs);
  }

  /** The one launch path: board inputs open their windows at once; every other input waits for the normal
   *  window's renderer, or a launch that arrives while the window is loading loses its file (BUG-8). */
  export function dispatchLaunchInputs(inputs: LaunchInput[]): void {
      if (inputs.some((input) => input.kind !== "board")) openWindows.bringToFront();
      for (const input of inputs) if (input.kind === "board") openWindows.openBoardWindow(input.path);
      void openNormalInputs(inputs).catch((error: unknown) => console.warn("Launch input failed: " + errMessage(error)));
  }

  /** Startup row: only a launch with board inputs is dispatched from main. Otherwise the normal window pulls the
   *  inputs after its startup page restore (`getStartupInputs`, app-startup.ts "startup-inputs" row). */
  export function dispatchStartupLaunch(): void {
      const boards = takeBoardStartupInputs();
      openWindows.restoreState(boards.length === 0);
      if (boards.length) dispatchLaunchInputs([...boards, ...takeStartupInputsForMain()]);
  }

  async function openNormalInputs(inputs: LaunchInput[]): Promise<void> {
      const normalInputs = inputs.filter((input) => input.kind !== "board");
      if (!normalInputs.length) return;
      await openWindows.whenNormalWindowReady();
      normalInputs.forEach(openNormalInput);
  }

  function openNormalInput(input: LaunchInput): void {
      const window = openWindows.ensureNormalWindow();
      switch (input.kind) {
          case "file": window.send("eOpenFile", input.path); break;
          case "url": window.send("eOpenExternalUrl", input.url); break;
          case "diff": window.send("eOpenDiff", { firstPath: input.firstPath, secondPath: input.secondPath }); break;
          case "board": return;
      }
      window.focus();
  }
  ```
  Keep the `eOpen*` event names and payload shapes byte-identical to the deleted senders.

- [x] **4. `src/main/launch-inputs.ts`: keep every board input (startup decision).**
  ```ts
  // before
  let boardStartupInput: Extract<LaunchInput, { kind: "board" }> | undefined;
  startupInputs = startupInputs.filter((input) => {
      if (input.kind !== "board") return true;
      boardStartupInput ??= input;
      return false;
  });
  export function takeBoardStartupInput(): Extract<LaunchInput, { kind: "board" }> | undefined { ... }
  // after
  let boardStartupInputs: LaunchInput[] = startupInputs.filter((input) => input.kind === "board");
  startupInputs = startupInputs.filter((input) => input.kind !== "board");
  export function takeBoardStartupInputs(): LaunchInput[] {
      const inputs = boardStartupInputs;
      boardStartupInputs = [];
      return inputs;
  }
  ```
  Delete `takeBoardStartupInput`. `getStartupInputs` (renderer pull) and `takeStartupInputsForMain` stay.
  Update the doc comment above `parseLaunchInputs` only if it mentions the single board input.

- [x] **5. `src/main/main-services.ts`: the startup row calls the one dispatcher.**
  ```ts
  // before
  start: () => {
      const boardStartupInput = takeBoardStartupInput();
      openWindows.restoreState(!boardStartupInput);
      if (boardStartupInput) {
          openWindows.openBoardWindow(boardStartupInput.path);
          void openWindows.dispatchNormalInputs(takeStartupInputsForMain());
      }
  },
  // after
  start: dispatchStartupLaunch,
  ```
  Replace `import { takeBoardStartupInput, takeStartupInputsForMain } from "./launch-inputs";` with
  `import { dispatchStartupLaunch } from "./launch-dispatch";`. Keep the row name and its position in the table
  (after "test-mode logs", before "tray setup" and "pipe server"). Remove the `openWindows` import only if no other
  row uses it (verify with lint).

- [x] **6. `src/main/main-setup.ts`: second-instance.** Replace
  `openWindows.handleSecondInstance(stripTestInstanceOptions(commandLine), workingDirectory);` with
  `handleSecondInstance(stripTestInstanceOptions(commandLine), workingDirectory);` and add
  `import { handleSecondInstance } from "./launch-dispatch";`. `openWindows` stays imported (`doQuit` at the quit
  handler).

- [x] **7. `src/main/pipe-server.ts`: `BOARD` goes through the parser.**
  ```ts
  // before
  import { openWindows } from "./open-windows";
  import { parseLaunchArguments } from "./utils";
  ...
  } else if (trimmed.startsWith("BOARD ")) {
      const root = trimmed.substring(6).trim();
      // The pipe is reachable by any process of this user: only a real board folder opens a window.
      if (root) void openWindows.openBoardWindowFromRequest(root).catch((error: unknown) => console.warn("Pipe BOARD request refused: " + errMessage(error)));
  } else if (trimmed === "SHOW") {
  ...
  function dispatchInputs(inputs: ReturnType<typeof parseLaunchArguments>): void {
      if (inputs.length) openWindows.dispatchLaunchInputs(inputs);
  }
  // after
  import { openWindows } from "./open-windows";
  import { dispatchLaunchInputs } from "./launch-dispatch";
  import { parseLaunchArguments } from "./utils";
  ...
  } else if (trimmed.startsWith("BOARD ")) {
      const root = trimmed.substring(6).trim();
      if (!root) return;
      // The pipe is reachable by any process of this user: parseLaunchArguments keeps only a real board folder.
      const inputs = parseLaunchArguments(["--board", root], process.cwd());
      if (!inputs.length) console.warn(`Pipe BOARD request refused: "${root}" is not a board folder.`);
      dispatchInputs(inputs);
  } else if (trimmed === "SHOW") {
  ...
  function dispatchInputs(inputs: ReturnType<typeof parseLaunchArguments>): void {
      if (inputs.length) dispatchLaunchInputs(inputs);
  }
  ```
  `openWindows` stays for `SHOW` (`bringToFront()`). Remove the `errMessage` import if unused. `handleConnection`, the
  line protocol, `SHOW`, `OPEN` and `DIFF` are otherwise untouched.

- [x] **8. Verification.** `npm run lint`, `npm run typecheck`, then the live checks below. Confirm
  `open-windows.ts` line count dropped (expected about 470-475 after this task; US-2381 takes it under 455).

- [ ] **9. Docs (at completion, via `/document`).** `doc/architecture/overview.md` (the instance-endpoint paragraph,
  "A `BOARD <path>` message goes through `openWindows.openBoardWindowFromRequest`...") now says: all pipe messages and
  the second-instance and startup rows go through `launch-dispatch.ts`; `BOARD` goes through `parseLaunchArguments`;
  one `resolveBoardRoot` rule (folder + manifest). Add a `key-files.md` row for `/src/main/launch-dispatch.ts`.

## Concerns

1. **Renderer startup pull (no board input).** Decision: keep it. The normal window's renderer opens startup inputs
   only after `startupRestore` settles (so restored tabs are not clobbered and the inputs open into the restored
   layout), and it runs `checkEmptyPage` and `releaseStartupEvents` afterwards. Dispatching those inputs from main
   through `whenReady` would send `eOpenFile` events at a moment unrelated to the restore. The startup row is still
   "the one dispatcher" for the board case; the no-board case is the documented renderer pull, now named in the
   `dispatchStartupLaunch` comment. No renderer change.
2. **Startup opens all board inputs, not only the first.** Decision: yes. Today `boardStartupInput ??= input` silently
   drops later `--board` operands on a cold start while a second instance opens every one. `launchOperands` already
   emits every `--board`, so `app --board A --board B` opens A and B in both cases. Nobody relies on dropping. This
   is a small behaviour change on cold start; record it in the completion notes.
3. **Startup now reveals the normal window when files accompany a board.** With `--board X file.txt` at cold start,
   `dispatchLaunchInputs` calls `bringToFront()` (it did not before; the old code only created the window through
   `dispatchNormalInputs`). Decision: accept. It is the same behaviour as a second instance with the same arguments,
   and the only visible difference is that the window created for the file is shown and focused. The board-only cold
   start is unchanged: no normal window is created (`restoreState(false)`, no non-board input).
4. **Board validation tightening for the CLI.** `--board <folder without board-manifest.json>` used to open a dead
   board window (cold start, second instance, `OPEN`-style pipe parsing, shortcuts); it is now ignored like an
   invalid file operand. On a cold start where that was the only input, no board input remains, so the normal window
   opens (a user sees the app instead of an empty board window). Decision: full check everywhere (conservative, one
   rule). A stale shortcut to a deleted board also ends up in the normal window, which is the same fallback as a
   missing folder today.
5. **Pipe `BOARD` refusal message loses the reason.** Today the log says whether the folder was missing or had no
   manifest (`errMessage`); the parser path returns an empty list, so the warning is "is not a board folder".
   Decision: accept; the IPC path still throws the descriptive message to the renderer. The warning must remain a
   `console.warn`, never a throw (the pipe handler must not crash on any message).
6. **`BoardRoot.tryFrom` in the rule.** A path it rejects (for example `\\?\` / `\\.\` device paths, relative paths)
   previously made `openBoardWindow` throw inside `handleLaunchInput` for the CLI path. Now it is filtered at parse
   time. Decision: keep; fewer unhandled throws, same final outcome (no window).
7. **`focus()` after US-2379.** US-2379 centralises reveal in `openWindows.reveal` / `OpenWindow.focus()`. If it
   rewrote the `focus()` calls in the deleted `handleOpen*` senders, move that exact form into `openNormalInput`;
   this task does not decide reveal behaviour (out of scope).
8. **BUG-8 ordering stays.** Every non-board input awaits the same record `whenReady`, so continuations run in arrival
   order. A window that closed between the await and the send is recreated by the per-input `ensureNormalWindow()` in
   `openNormalInput` (same as the deleted senders).
9. **Guardrails.** 1 (no new protocol code: reuses the pipe line protocol and `parseLaunchArguments`), 2 (board rule
   in one place beside the shared board identity types), 3 (`open-windows.ts` shrinks; the new file has one job),
   4/9 (owner named: `launch-dispatch.ts` for dispatch, `resolveBoardRoot` for the rule; both existing paths reuse
   `dispatchNormalInputs` logic rather than copying it), 5 (no `await import()`, no zone dodge; the dependency is
   one direction), 6 (no `window.persephone` change, no `BOARD_BRIDGE_VERSION` bump; `openBoardWindow` IPC contract
   unchanged), 7 (`src/main` files here are not in `scripts/typecheck-strict.mjs`; check the list and keep strictness
   if they are).

## Acceptance criteria

- [ ] `src/main/launch-dispatch.ts` exists and is the only module that decides "a launch arrived; open these inputs":
  `handleSecondInstance`, `dispatchLaunchInputs`, `dispatchStartupLaunch`.
- [ ] `open-windows.ts` has no `handleSecondInstance`, `dispatchLaunchInputs`, `handleLaunchInput`,
  `dispatchNormalInputs`, `handleOpenFile`, `handleOpenDiff`, `handleOpenUrl`, and no import of `launch-inputs`;
  it is shorter than before this task.
- [ ] `pipe-server.ts` has no direct call to `openBoardWindowFromRequest`; `BOARD` goes through
  `parseLaunchArguments(["--board", root], process.cwd())` and `dispatchLaunchInputs`; a refused `BOARD` logs a
  warning and opens nothing; the line protocol is unchanged.
- [ ] `resolveBoardRoot` in `src/main/utils.ts` is the only board-folder rule: `parseLaunchArguments` and
  `openBoardWindowFromRequest` both call it; no other `fs.statSync(...).isDirectory()` or `BOARD_MANIFEST_FILE`
  existence check for launch/board-window requests remains in `src/main` (grep).
- [ ] The startup row in `main-services.ts` is `start: dispatchStartupLaunch`; the renderer pull for the no-board case
  is unchanged.
- [ ] BUG-8 stays fixed on every path (second instance, `OPEN`, `DIFF`, startup with a board input); BUG-5 stays
  fixed (pipe `BOARD` to a non-board folder or a missing path opens no window).
- [ ] `npm run lint` and `npm run typecheck` pass; no `window.persephone` change.

### Live checks (owner runs these against a dev build)

1. Cold start `persephone.exe --board <board folder>`: only the board window opens (no normal window).
2. Cold start with two `--board` operands: both board windows open. Cold start with `--board <board> <file.txt>`: the
   board window and a normal window showing the file.
3. Cold start `--board <folder without board-manifest.json>`: no board window; the normal window opens.
4. Launcher pipe `OPEN <file>` with only a board window open (no normal window): a normal window is created and the
   file opens in it (BUG-8). Same for `DIFF a<TAB>b`.
5. Launcher pipe `BOARD <board root>`: board window opens or the existing one is focused. `BOARD <empty folder>` and
   `BOARD C:\does\not\exist`: nothing opens, a single warning in the main log. `SHOW`: the window is revealed.
6. Second instance with a file while the window is minimized, then while a freshly started window is still loading:
   the file opens in the normal window and the window is revealed. Second instance with `--board <board>` while a
   normal window exists: the board window opens. Second instance with no arguments: the window is revealed.
7. From a board page, run `app` board-window opening (the `openBoardWindow` IPC, for example "open in new window" for a
   board): still opens; with a path that has no manifest it still fails with "Not a board folder".

## Files changed

| File | Change |
|---|---|
| `src/main/launch-dispatch.ts` | New: `handleSecondInstance`, `dispatchLaunchInputs`, `dispatchStartupLaunch`, private normal-input senders |
| `src/main/utils.ts` | New `resolveBoardRoot`; `parseLaunchArguments` `--board` branch uses it |
| `src/main/open-windows.ts` | Delete the seven launch methods and unused imports; add `whenNormalWindowReady`; `openBoardWindowFromRequest` uses `resolveBoardRoot` |
| `src/main/launch-inputs.ts` | Keep all startup board inputs: `takeBoardStartupInputs` replaces `takeBoardStartupInput` |
| `src/main/main-services.ts` | "window restoration" row is `dispatchStartupLaunch`; imports updated |
| `src/main/main-setup.ts` | Second-instance calls `handleSecondInstance` from `launch-dispatch` |
| `src/main/pipe-server.ts` | `BOARD` via `parseLaunchArguments`; `dispatchInputs` calls `dispatchLaunchInputs` |
| `doc/architecture/overview.md`, `doc/architecture/key-files.md` | Completion-time doc updates (`/document`) |

## Files that need NO change

- `src/shared/launch-input.ts` (the `LaunchInput` union is unchanged).
- `src/ipc/main/window-handlers.ts` (`openBoardWindow` IPC still calls `openWindows.openBoardWindowFromRequest`).
- `src/ipc/main/files-handlers.ts`, `src/ipc/contracts/files.ts` (`getStartupInputs` pull unchanged).
- `src/renderer/api/app-startup.ts` ("launch-board-window" and "startup-inputs" rows unchanged).
- `src/main/test-mode/*` (no dependency on the moved names; `stripTestInstanceOptions`, `hasTestControllerArguments`,
  `isTestInstance` stay).
- `src/main/open-window.ts` (US-2379 / US-2381 own it), `src/main/window-names.ts`, `src/main/board-manifest-reader.ts`,
  `src/main/board-window-identity.ts`, `src/shared/board/*` (`BoardRoot`, `BOARD_MANIFEST_FILE` are used as they are).
- The Rust launcher and pipe line protocol (`OPEN`, `BOARD`, `SHOW`, `DIFF`, `END`).
- `openWindows.json` / electron-store keys, tray and close-to-tray code, `ensureNormalWindow`, `openBoardWindow`,
  `bringToFront`, `restoreState`.
- Tests: none are added (project rule); no scripted UI test references these names.
