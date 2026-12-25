# UI test runner

How the built-in runner is put together. Writing and running tests: [UI integration
tests](../standards/integration-tests.md) and the [web-app test
guide](../../assets/guides/agents/web-app-tests/index.md). When an agent may run tests: [Smoke test, not UI
tests](../agents-common.md#smoke-test-not-ui-tests).

The built-in UI test runner keeps execution outside the window being tested. A windowless main-process controller
starts a test-host utility process and a separate Persephone instance with a visible window. The host imports the
test file, sends requests through the instance's per-run MCP endpoint, gathers per-test results, and returns the
final exit code. This lets the host survive a renderer crash or an app restart. `persephone-test.exe` is the console
entry point that forwards arguments and exposes the runner's output and exit status to command shells.

The Linux development test host removes `CHROME_DESKTOP` from the environment used to spawn the test app. Electron's
main process sets this variable, and inheriting it caused the child app's Chromium zygote to exit during startup.
Other inherited display, session, and test-fixture variables are preserved. The Windows spawn environment is
unchanged.

The product runner owns test execution, context APIs, page cleanup, screenshots, and per-run reports. The
repository's `integration-test/run.mjs` stays a suite wrapper: it owns test discovery, fixtures, profile seeding,
suite filters and aggregate reports. The suite contract and user guide are documented in [UI integration
tests](../standards/integration-tests.md) and the [web-app test
guide](../../assets/guides/agents/web-app-tests/index.md).

`persephone-test --reporter json-lines` streams versioned run, test, hook-failure, and completion events to stdout
while keeping ordinary diagnostics on stderr; `report.json` remains the detailed per-run artifact.

Inside the host, `RunSession` holds the per-run state (configuration, timeouts, launcher, log, test window) and
follows the current MCP client across restarts, `RunPlan` selects and orders files and tests, and `ScopedPhase` is
the timeout, setup and failure-capture skeleton shared by test attempts and file hooks. The human and JSON Lines
reporters are separate classes fed by the same run summary. Automation wait limits live in
`src/shared/automation-timeouts.ts`, derived from the `call` bridge ceiling, so clamps in the renderer, main and
call policy follow one number. `app-exit.ts` owns "the app under test exited":
every request of `McpClient` races the process exit, so a crash is reported at once, and an exit that the launcher
asked for is not a crash. `expect-rejects.ts` owns what counts as the expected failure.
`src/shared/test-saved-failures.ts` owns the rule of `last-failed.json` for the product runner and the suite wrapper. `persephone-test --init <folder>` copies the offline starter suite from
`assets/test-suite-template/` and exits without starting an app window.

## Desktop placement

`--desktop` places the windows of an owned run on another Windows virtual desktop. The test-facing behaviour is in
[Virtual desktop](../standards/integration-tests.md#virtual-desktop).

`virtualDesktopManager` (`src/main/windows/virtual-desktop-manager.ts`) calls `CoCreateInstance`, `RegGetValueW` and the
`IVirtualDesktopManager` COM vtable through `koffi`. Its methods are `IsWindowOnCurrentVirtualDesktop`,
`GetWindowDesktopId` and `MoveWindowToDesktop`, at vtable slots 3-5 after the three `IUnknown` entries. HWND and
`HKEY_CURRENT_USER` are passed as `intptr_t` integers (a BigInt for a 64-bit HWND); `koffi.as()` does not turn an
integer into a pointer. A negative HRESULT is a failure, except `TYPE_E_ELEMENTNOTFOUND` from `GetWindowDesktopId`
for a window that was not yet shown. Desktop ids and names come from the current user's Explorer
`VirtualDesktopIDs` value and the per-desktop `Name` values: binary GUID arrays and UTF-16 strings. Keep the value
type and length checks when you change this adapter.

`DesktopPlacementService` (`src/main/test-mode/desktop-placement.ts`) moves a window right before its first show. A
move during `browser-window-created` returns success and has no effect. The guard replaces `show()` and
`showInactive()`, makes `focus()`, `moveTop()`, `setAlwaysOnTop()` and `webContents.focus()` do nothing, and sends
`restore()` through `showInactive()`, so a minimized window cannot switch the user's desktop.
