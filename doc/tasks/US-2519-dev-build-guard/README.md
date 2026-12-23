# US-2519: One guard for the running development build

Epic: [EPIC-266](../../epics/EPIC-266.md). Findings: AUT-B17, AUT-B19 in
[06-automation-testing.md](../../reviews/code-review-2026-12-21/06-automation-testing.md).

## Goal

A second `npm start` or a production build cannot delete or replace the files of a running development build, and quick
main-process rebuilds cannot start two dev apps.

## Differences from the epic design

- **The restart guard also covers a rebuild before the first launch.** `restartElectron` today starts an app when
  `electronProc` is null. That happens only while `dev.mjs` is still starting (first builds done, fuse check running),
  and the later `startElectron()` then makes a second app: the same outcome as AUT-B19. The `else` branch is removed.
- **A timeout counts as "running".** A process of that id lives and something holds the port; refusing costs the user
  one file delete, a wrong "allowed" breaks a running app.
- **Any HTTP answer counts; the guard does not identify Vite.** A false block needs a reused process id and another
  server on the same port at the same time, and the message says what to delete.

## Background

- `scripts/dev.mjs`: removes five `.vite` folders, then `createServer` + `listen` (port 5273, `strictPort`), then writes
  `.vite/dev-server.json` (`{ url, pid, startedAt }`). `shutdown` removes the marker first; `process.on("exit")` removes
  it only when `marker.pid === process.pid`.
- `scripts/build-prod.mjs`: no check; the first build empties `.vite/build`.
- `integration-test/lib/launcher.mjs`: `markerHasLivePid` + `assertProductionBuildAllowed` (called by `run.mjs` for
  `--prod` and again by `buildProduction`). A reused process id blocks it today. `verifyDevTarget` answers another
  question (may tests use this dev build) and does not change.
- Every path in both scripts and in `check-capability-contract.mjs` (their first import) is relative to the working
  directory; only `electron` and the packages resolve from the script's location. Checked by running today's scripts
  with a made-up folder as working directory: `dev.mjs` deleted that folder's `.vite/build` and failed on the missing
  `vite.renderer.config.ts`; `build-prod.mjs` with a one-line `src/main.ts` replaced that folder's `main.js` and failed
  on `src/preload.ts`; with a taken port `dev.mjs` deleted the build and then said `Port N is already in use`. The
  repository's build and marker were unchanged. With no `src/main.ts`, `build-prod.mjs` fails before it empties anything.

### Measured (Node 24, Vite 8.3.8, Windows)

- The running dev server listens on `[::1]:5273` only; `fetch("http://localhost:5273/")` answered 200 in 106 ms.
- `fetch` to `localhost` reaches a server bound only to `::1` and one bound only to `127.0.0.1`.
- A closed port gives `ECONNREFUSED` in under 10 ms; a listener that never answers gives `TimeoutError`.
- A second Vite server on the same address and port throws `Port N is already in use` (no `error.code`). Vite on `::1`
  does not notice another program on `127.0.0.1` or `0.0.0.0` of that port; that is harmless here.
- A started Vite server does not watch `.vite/` folders, so deleting them after `listen` works on Windows
  (`vite.renderer.config.ts` needs no new ignore).

## Implementation plan

- [x] New `scripts/lib/dev-build-guard.mjs`, the only owner of "does a dev server use this build folder now":
  ```js
  import { readFile } from "node:fs/promises";
  import path from "node:path";

  /** A server that holds its port but gives no answer in this time counts as running: refusing is the safe mistake. */
  const ANSWER_TIMEOUT_MS = 5000;

  export async function findRunningDevServer(root = process.cwd()) {
      // no file, broken JSON, or bad pid / url → undefined
      // process.kill(pid, 0) throws anything but EPERM → undefined
      // fetch(url, { signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS), redirect: "manual" }):
      //     any response → marker (cancel the body); TimeoutError → marker; any other error → undefined
  }

  export function describeDevServer(marker) {
      return `process ${marker.pid}, ${marker.url}, started ${marker.startedAt}`;
  }

  export async function exitIfDevServerRuns(command) {
      const marker = await findRunningDevServer();
      if (!marker) return;
      console.error(`A development server is using this build folder: ${describeDevServer(marker)}.\n`
          + `Stop it first (Ctrl+C in its terminal), then run ${command} again.\n`
          + "If that process is not a Persephone development server, delete .vite/dev-server.json.");
      process.exit(1);
  }
  ```
- [x] `scripts/build-prod.mjs`: `await exitIfDevServerRuns("the build");` before the first `build(...)`.
- [x] `scripts/dev.mjs`, "Main" section, new order:
  1. `await exitIfDevServerRuns("npm start");`
  2. Create and listen:
     ```js
     try {
         server = await createServer({ configFile: "vite.renderer.config.ts", mode: "development" });
         await server.listen();
     } catch (error) {
         console.error(`[dev] Cannot start the renderer dev server: ${error.message}\n`
             + "The build folder was not changed. If the port is taken, stop the program that uses it, then run npm start again.");
         process.exit(1);
     }
     ```
     (keep the existing coloured `[dev]` prefix).
  3. `printUrls`, write the marker (at once, so the unguarded window is as short as possible).
  4. The five `rmSync` calls, with the comment "only the server that owns the port cleans the build".
  5. Watch builds, cookie fuse, `startElectron` as today.
- [x] `scripts/dev.mjs` `restartElectron` (AUT-B19):
  ```js
  // after
  function restartElectron() {
      // Only a running app is restarted. Before the first launch, and while the old app is stopping, the launch that
      // follows reads the newest files from disk.
      if (shuttingDown || restarting || !electronProc) return;
      restarting = true;
      electronProc.once("close", () => {
          restarting = false;
          if (!shuttingDown) startElectron();
      });
      electronProc.kill();
  }
  ```
- [x] `integration-test/lib/launcher.mjs`: delete `markerHasLivePid`; import from `../../scripts/lib/dev-build-guard.mjs`:
  ```js
  export async function assertProductionBuildAllowed() {
      const running = await findRunningDevServer(REPOSITORY_ROOT);
      if (running) throw new Error(`${PROD_BUILD_BLOCKED_MESSAGE} (${describeDevServer(running)})`);
  }
  ```
  `DEV_MARKER_PATH` stays for `verifyDevTarget`.
- [ ] Documents (all done except the skill file, which waits for the user's approval)
  - `doc/architecture/folder-structure.md`: add `scripts/lib/dev-build-guard.mjs`.
  - `doc/standards/release-process.md` ("Local builds"): `dist` / `build-prod` refuse while a dev server runs.
  - `doc/standards/integration-tests.md` and `integration-test/README.md`: "live dev marker" → "a running dev server";
    a stale marker no longer blocks.
  - `doc/linux-development.md`, `CONTRIBUTING.md`: one sentence that `build-prod` needs `npm start` stopped.
  - **Open, needs the user's approval:** `.claude/skills/persephone-codex-dev/SKILL.md`: the brief tells Codex to run `npm run build-prod`, which is now
    refused while the dev app runs. Change to "run `build-prod` only when no dev server runs". This is an agent
    instruction file: the coordinator confirms the edit with the user.

## Tests

New module `integration-test/tests/tools/dev-build/dev-build.test.mjs` (`tools/dev-build`). Run:

`npm run test:ui -- --area tools/dev-build --with virtual-desktop,git --desktop 2`

Common helper in the file: `ctx.fixture("dev-build/<case>")` is the working directory. It holds made-up
`.vite/build/main.js`, the three contract files the first import reads (minimal text that matches its patterns) and,
per case, a marker. The script runs as `execFile("node", [<repo>/scripts/<name>.mjs], { cwd, timeout: 60000, env })`.
The loopback server lives in the test process, on `127.0.0.1` port 0.

**Safety:** `env.ELECTRON_OVERRIDE_DIST_PATH` points to a folder that does not exist, for every `dev.mjs` run. The
`electron` package then returns a path that cannot be spawned, so no app can start and the real `electron.exe` is not
read or patched, even if a script gets further than expected. The folder has no `vite.renderer.config.ts` (except in
case 4) and no `src/preload.ts`, so no long build can run.

| # | Name | Set-up | Assert | Today |
|---|------|--------|--------|-------|
| 1 | `npm start refuses while a dev server uses the folder` | marker: test pid, answering server | exit ≠ 0; output has `development server is using` and the pid; `main.js` and marker unchanged | fails: `main.js` deleted |
| 2 | `a production build refuses while a dev server uses the folder` | same, plus `src/main.ts` with one line | same | fails: `main.js` replaced |
| 3 | `a server that holds its port without answering blocks` | marker: test pid, server that never responds; `build-prod` with `src/main.ts` | refused, `main.js` unchanged (waits 5 s) | fails |
| 4 | `a taken port keeps the old build` | no marker; config `export default { server: { host: "127.0.0.1", port: <test server's port>, strictPort: true } }` | exit ≠ 0; `is already in use` and `build folder was not changed`; `main.js` unchanged | fails: `main.js` deleted |
| 5 | `a marker left behind does not block npm start` | three runs: pid of an ended `node -e ""`; test pid with a closed port's address; marker `not json` | exit ≠ 0; output names `vite.renderer.config.ts`, not `development server is using`; `main.js` and marker unchanged | fails: `main.js` deleted |
| 6 | `a marker left behind does not block a production build` | same three markers, no `src/main.ts` | output `Cannot resolve entry module src/main.ts`, no refusal; `main.js` unchanged | guard (passes) |

All cases are deterministic: no script waits on anything but its own exit, and the server is listening before the
script starts.

**AUT-B19 has no UI test.** It needs a real `dev.mjs` with all watch builds and an app that is slow to exit. It was checked
by hand, see "AUT-B19 seen and measured".

## Test results

`npm run test:ui -- --area tools/dev-build --with virtual-desktop,git --desktop 2`

- **Unfixed code:** 1 passed, 5 failed, 0 skipped. Cases 1, 4 and 5 failed because `main.js` was deleted, cases 2 and 3
  because it was replaced by the build. Case 6 (guard) passed.
- **Fixed code:** 6 passed, 0 failed, 0 skipped.
- `npm run typecheck` and `npm run lint` pass.
- With the dev server running, `findRunningDevServer()` from the repository root returns its marker.
- AUT-B19 (restart guard) has no test; verified by reading.

## Concerns

- **A dev server that is starting.** The marker appears after `listen`, so before that the guard passes. Two starts at
  once: one gets the port, the other fails and deletes nothing. A build started in the seconds before the marker exists
  can still overlap with a starting server; the server cleans the folders after `listen` and rebuilds. Not covered
  further.
- **A dev server that is shutting down.** The marker is removed first and the process exits right away, so a build is
  allowed. A new `npm start` that is a moment too early gets the port message.
- **A crashed or killed dev server** leaves the marker; its process is dead, so nothing is blocked.
- **Does anything between `listen` and `rmSync` need the old folders?** No. The renderer config writes to
  `assets/editor-types` and `node_modules/`; the builds that write `.vite/` start after the cleanup.
- **Can a failed start remove the running server's marker or files?** No: it exits before it writes a marker or deletes
  anything, and `process.on("exit")` removes a marker only with its own pid.
- **Rebuild that ends while the old app stops.** `END` means the files are written. The second restart request is
  dropped and the app that starts after `close` reads them. A request whose 150 ms timer fires after the new start gives
  one more restart. A rebuild still in progress at launch raises its own `END` later. Nothing is lost.
- **Shutdown during a restart.** `shutdown` sets `shuttingDown`, clears the timer and calls `process.exit`
  synchronously; the `close` handler cannot run, and it checks `shuttingDown` anyway.
- **`dist`, `dist:zip`, `dist:publish`, `dist:linux`, CI, `--prod`.** All go through `build-prod.mjs`; after a proper
  stop or on a fresh checkout there is no marker. `git:fetch` runs before the guard and does not write into `.vite/`.
  The `--prod` wrapper refuses with its own message before it touches the profile.
- **A checkout shared by Windows and WSL:** a process of the other system is not seen. The documented setup uses a
  separate checkout.

## Acceptance criteria

- [x] With a dev server running, `npm start` and `build-prod` exit non-zero, change nothing, and name the process.
- [x] A stale or broken marker blocks neither script nor the wrapper.
- [x] A taken port leaves the old build in place.
- [x] One rule, in `scripts/lib/dev-build-guard.mjs`, used by both scripts and the wrapper.
- [x] A restart request while the app stops, or before the first launch, starts nothing.
- [x] The new tests pass (1-5 fail on today's code); `npm run typecheck` and `npm run lint` pass.

## Files changed

| File | Change |
|------|--------|
| `scripts/lib/dev-build-guard.mjs` | new |
| `scripts/dev.mjs` | guard, port first then cleanup, restart guard |
| `scripts/build-prod.mjs` | guard |
| `integration-test/lib/launcher.mjs` | use the shared function |
| `integration-test/tests/tools/dev-build/dev-build.test.mjs` | new |
| `doc/architecture/folder-structure.md`, `doc/standards/release-process.md`, `doc/standards/integration-tests.md`, `integration-test/README.md`, `doc/linux-development.md`, `CONTRIBUTING.md` | behavior |
| `.claude/skills/persephone-codex-dev/SKILL.md` | only with the user's approval |

No change: `vite.renderer.config.ts`, `package.json`, `scripts/check-capability-contract.mjs`,
`integration-test/run.mjs`, `integration-test/lib/config.mjs`, `.github/workflows/publish.yml`.

## AUT-B19 seen and measured

The dev server that ran during this epic had loaded the old script and ended by itself with exit code 0. Its log has two "restarting Electron"
lines with no app start between them, then an app that could not open the cache of its profile. So the finding is real, not only plausible.

Reproduced on purpose in the development app (own profile, nobody's data): the app gets 3 GB of memory, which makes its end slow, and
`src/preload.ts` changes twice within 200 to 300 ms.

| Script | Rounds | Result |
|---|---|---|
| old `dev.mjs` | 1 | two restart requests, the app is gone, the dev server ended |
| new `dev.mjs` | 4 | two restart requests each, one app start each, the dev server lives |

Without the memory the app ends in less than 200 ms and the old script passes too, so quick edits alone prove nothing. This stays a manual
check: a UI test would have to restart the development server that runs the tests.
