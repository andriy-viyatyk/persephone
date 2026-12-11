# US-2401: Test-instance options and protocol in one place (AUT-11)

**Epic:** [EPIC-249](../../epics/EPIC-249.md) (roadmap item 5.3, finding AUT-11 in
[area report 05](../../reviews/refactoring-2026-12/05-automation-test-runner.md)).
**Status:** Planned. Implementation order: after US-2399 and US-2400, before US-2402 and US-2403.

## Goal

`src/ipc/test-host-protocol.ts` owns everything the test host and the app it launches must agree on: the
`--test-instance` option spellings (build and parse), the app log file names, the host configuration type (validated
where the host reads it) and `DEFAULT_TEST_TIMEOUT_MS`. Main parses the instance options once, one option table drives
both detection and parsing of the controller arguments, and the production virtual-desktop probe leaves the test-mode
desktop placement module. No CLI flag, error message, exit code or wire spelling changes (one detection fix, below).

## Background

Verified in the code (line numbers drift; search by symbol).

### Today's spellings and parsers

| Rule | Where it lives today |
|------|----------------------|
| Instance option spellings, built | `TestLauncher.arguments()` in `src/test-host/launcher.ts` |
| Instance option spellings, listed | `isTestInstanceOption` in `src/ipc/test-host-protocol.ts` |
| Instance option spellings, parsed and validated | `parseTestInstanceOptions` in `src/main/test-mode/instance-options.ts` (with its own `TestInstanceOptions` interface) |
| Log file names `app-main.log`, `app-console.log`, `site-console.log`, `network.log` | `run()` in `src/test-host/runner.ts` (all four, created empty), `TestLauncher.start()` in `launcher.ts` (`app-main.log`), `TestModeLog.start()` and its `write()` calls in `src/main/test-mode/TestModeLog.ts` (the other three) |
| Host configuration | `HostConfiguration` interface (`launcher.ts`), `TestControllerArguments` interface (`src/main/test-mode/arguments.ts`), the inline object literal `configuration` in `startTestController` (`src/main/test-mode/controller.ts`); the host does `JSON.parse(raw) as ControllerConfiguration` in `src/test-host/index.ts` with no validation |
| `300_000` default test timeout | `testTimeout = 300_000` in `parseTestControllerArguments`; `?? 300_000` in `runner.ts` (run-start log line), `test-attempt.ts` (`runAttempt`) and `file-hook-run.ts` (`runFileHook`) |
| Controller option detection | `hasTestControllerArguments` (hand-written `||` chain), separate from the `if/else` chain in `parseTestControllerArguments` |

Other readers of the instance option spellings (all through `isTestInstanceOption`):

- `stripTestInstanceOptions` / `hasTestInstanceOptions` in `instance-options.ts`, used by:
  - the `second-instance` handler in `src/main/main-setup.ts` (a command line carrying test-instance options is
    ignored; otherwise they are stripped before `handleSecondInstance`);
  - `launchOperands` in `src/main/utils.ts` (read at module load by `src/main/launch-inputs.ts`, which is why it strips
    without validating).
- `hasTestControllerArguments` (its `--test-*` catch-all excludes instance options) and the `continue` branch in
  `parseTestControllerArguments`.
- `TestLauncher.launchSecondInstance` in `launcher.ts` rejects instance options in caller-supplied args.

### Host configuration: the three copies are one shape plus extras

Compared field by field:

- `TestControllerArguments` = `testPath, attach, cwd, logFile?, logDirectory?, rerunFailed, testSelection?, testSetup?,
  with, timeoutScale, keepOpen, mcpPort?, retries, testTimeout, grep?, reporter, summaryOnly, window?, windowName?,
  desktop?`.
- The literal in `controller.ts` copies all of those except `mcpPort`, and adds `profile`, `profileDirectory`, `port`
  (the chosen or attached MCP port), `executable`, `devMain`, `packaged`.
- `HostConfiguration` equals that literal, with `retries?` and `testTimeout?` optional (the controller always sends
  both; the host re-defaults them with `?? 0` / `?? 300_000`).

So `TestControllerArguments` is the host configuration minus the launch facts, plus the controller-only `mcpPort`
(`port` is what the host receives). It has no `init` or `help` field; `--init` is the separate `InitSuiteArguments`
(`parseInitSuiteArguments`), unrelated to the host. The run mutates two fields on the host side
(`configuration.port = attachPort` and `configuration.logDirectory = outputDirectory` in `runner.ts`), so the type stays
mutable. The host and the controller always ship in the same app, so the JSON is never cross-version; only the
launched app (the `--attach` target) can be older.

### Parsing the instance options (ordering verified)

`setupMainProcess` (`src/main/main-setup.ts`) parses `process.argv.slice(process.defaultApp ? 2 : 1)` once, then calls
`configureTestModeMcp`, `configureTestModeLog`, runs the media, LocalAppData and certificate steps and starts services.
`DesktopPlacementService.start()` re-parses `process.argv.slice(1)` (a different slice) and calls `isTestInstance()`,
which re-scans all of `process.argv`.

Every caller of `isTestInstance()`, checked one by one:

| Caller | When it runs |
|--------|--------------|
| `src/main/test-mode/certificates.ts` (`installTestCertificateTrust`), `media-capture.ts`, `local-app-data.ts` | called inside `setupMainProcess`, after the parse |
| `src/main/unseen-mode.ts` (`start`), `src/main/test-mode/desktop-placement.ts` | main services, phase `setup-before-certificate`, after the parse |
| `src/main/board-catalog/catalog-scheduler.ts`, `src/main/open-windows.ts`, `src/main/tray-service.ts`, `src/ipc/main/app-handlers.ts` | handlers and methods, runtime only |
| `src/main/board-process-environment.ts`, `src/main/test-mode/board-process-sandbox.ts`, `downloads.ts`, `published-boards-catalog.ts` | per spawn, download or catalog read, runtime only |

No caller runs at import time. The only code reading argv at module load is `launch-inputs.ts`, which uses
`stripTestInstanceOptions` (no parse, no `isTestInstance`). The renderer and the utility-process hosts never import
`instance-options.ts`. Conclusion: the parse can happen exactly once; see "Design decision" below for why it is a lazy
memo rather than a value that only `setupMainProcess` assigns.

### The detection gap

`hasTestControllerArguments` lists `--test`, `--attach`, `--with`, `--keep-open`, `--mcp-port`, `--timeout-scale`,
`--retries`, `--test-timeout`, `--grep`, `--window`, `--reporter`, `--summary-only`, `--desktop`, `--window-name` and
any other `--test-*`. It does not list `--log`, `--log-dir` or `--rerun-failed`, which the parser accepts.

Behaviour today when a user passes only those (for example `persephone --log run.txt`):
`hasTestControllerArguments` is false, so `parseTestControllerArguments` returns `undefined` and `main.ts` starts the
normal app. `launchOperands` skips the `--` flag but keeps its separate value, so `run.txt` is treated as a file to
open. The user gets a Persephone window and no error. When `--test` is also present the options are detected through
`--test`, so the runner and the suite wrapper (which always pass `--test` with `--log-dir`) are unaffected.

After the fix, those three flags alone behave like every other controller flag: detection is true, the parser throws
`Test-mode options require --test <file-or-folder>.`, and `main.ts` handles it through its existing catch (see
Concerns 3). This is a deliberate, small behaviour change; every other combination is unchanged. Side effect:
`launch-inputs.ts` also returns no launch inputs for a command line carrying only these flags.

### Build and import-direction checks

- `src/ipc/test-host-protocol.ts` has no imports today. `src/test-host` already imports it (with the `.js` suffix the
  host uses) and `src/shared/*`; `src/main` imports `src/ipc` everywhere. `eslint.config.mjs` has no zone forbidding
  `src/test-host` -> `src/ipc` or `src/main` -> `src/ipc` (the zones target `src/renderer/*` layers, `src/shared`,
  `src/main/git`). Nothing in `src/renderer` imports the protocol module.
- The host is its own SSR bundle: `nodeEsmEntryConfig("test-host", "src/test-host/index.ts", ".vite/test-host",
  { bundleDependencies: true })` in `scripts/build-prod.mjs` and `scripts/dev.mjs`, with `external: nodeExternals`
  (Node built-ins stay external). The protocol module may import `node:path` (absolute-path check) and nothing else; it
  must not import `electron`, `src/main` or `src/renderer`, so the host bundle stays free of Electron and renderer
  code.
- `launcher.ts` has an ESLint platform-branch budget (`eslint.config.mjs`: `"src/test-host/launcher.ts": { max: 2 }`).
  This task adds no platform branch.

### Production virtual-desktop probe

`DesktopPlacementService.start()` ends with `if (getPlatformFeature("desktop.virtualPlacement").available)
desktopAwareness.setVirtualDesktopProbe({...})`, and `dispose()` clears it with `setVirtualDesktopProbe(undefined)`.
`desktopAwareness` (`src/main/desktop-awareness.ts`) is the only consumer of the probe (`isDesktopVisible`), and
`setVirtualDesktopProbe` has no other caller. `src/main/main-services.ts` starts, in phase `setup-before-certificate`
and table order: `virtual desktop placement`, `unseen mode`, `desktop awareness`, all synchronous (`startMainServices`
runs sync rows in order). The probe is read only when a window or an MCP call asks for visibility; no window exists in
that phase, so installing it in `desktopAwareness.start()` (two rows later, same phase) changes nothing observable.
`virtual-desktop-manager.ts` imports only `electron` types and `shared/utils`, so `desktop-awareness.ts` can import it
without a cycle.

### Owners (guardrail 4)

| Rule | Owner after this task | Existing helper reused |
|------|-----------------------|------------------------|
| Instance option spellings: build, parse, strip, detect | `src/ipc/test-host-protocol.ts` | none |
| Test-mode app log file names | `src/ipc/test-host-protocol.ts` | none |
| Host configuration type, encode, validation | `src/ipc/test-host-protocol.ts` | none |
| `DEFAULT_TEST_TIMEOUT_MS` | `src/ipc/test-host-protocol.ts` | none |
| Parse-once memo of the instance options, `isTestInstance()` | `src/main/test-mode/instance-options.ts` | protocol `parseTestInstanceOptions` |
| Controller CLI option table (detection and parsing) | `src/main/test-mode/arguments.ts` | `normalizeWindowName`, `isAutomaticRequirement`, `errMessage` (unchanged) |
| `--test-desktop` placement | `src/main/test-mode/desktop-placement.ts` | selector injected by `setupMainProcess` |
| Production desktop-visibility probe | `src/main/desktop-awareness.ts` | `virtualDesktopManager`, `getPlatformFeature` |

### Design decision: lazy memo, not a value set by setup

Ordering is safe today (table above), but a value that only `setupMainProcess` assigns fails silently if a future
caller runs earlier: `isTestInstance()` would return `false` in a test instance, routing board processes, downloads and
the LocalAppData redirect to the real profile. A memo parsed on first read, and read first by `setupMainProcess` (so a
parse error is reported and exits exactly as today), cannot be early. The memo also remembers a thrown error, so
`isTestInstance()` keeps today's meaning "a test option is present" even for invalid input. Desktop placement, the log
and the test-mode MCP are not memo readers: `setupMainProcess` injects plain values into them.

## Implementation plan

Do the steps in order; each leaves the build green.

### Step 1: protocol module

File: `src/ipc/test-host-protocol.ts`. Keep `TEST_HOST_CONFIG_MARKER` and `isTestInstanceOption` (same signature).
Add `import path from "node:path";` (the only import). All spellings come from constants:

```ts
const TEST_INSTANCE_FLAG = "--test-instance";
const MCP_PORT_PREFIX = "--test-mcp-port";
const LOG_DIR_PREFIX = "--test-log-dir";
const DESKTOP_PREFIX = "--test-desktop";

export interface TestInstanceOptions { port: number; logDirectory?: string; desktop?: string; }

export function buildTestInstanceOptions(options: TestInstanceOptions): string[] {
    return [
        TEST_INSTANCE_FLAG, `${MCP_PORT_PREFIX}=${options.port}`,
        ...(options.logDirectory ? [`${LOG_DIR_PREFIX}=${options.logDirectory}`] : []),
        ...(options.desktop ? [`${DESKTOP_PREFIX}=${options.desktop}`] : []),
    ];
}

export function isTestInstanceOption(argument: string): boolean {
    return argument === TEST_INSTANCE_FLAG || argument.startsWith(`${MCP_PORT_PREFIX}=`)
        || argument.startsWith(`${LOG_DIR_PREFIX}=`) || argument.startsWith(`${DESKTOP_PREFIX}=`);
}
export function hasTestInstanceOptions(args: string[]): boolean { return args.some(isTestInstanceOption); }
export function stripTestInstanceOptions(args: string[]): string[] { return args.filter((a) => !isTestInstanceOption(a)); }
```

`parseTestInstanceOptions(args)`: move the body of `parseTestInstanceOptions` from `instance-options.ts` verbatim
(same `startsWith("--test-mcp-port")` prefix matching that reports "Invalid or duplicate" when the `=` is missing,
same messages, listed under "Messages and spellings kept exactly"), replacing the string literals with the constants.
Names: `buildTestInstanceOptions` / `parseTestInstanceOptions` (free functions, matching the module's style).

Log file names (each spelled once):

```ts
export const TEST_APP_LOG_FILE = "app-main.log";
export const TEST_MODE_LOG_FILES = { appConsole: "app-console.log", siteConsole: "site-console.log", network: "network.log" } as const;
/** All four files the runner pre-creates in the run folder. */
export const TEST_LOG_FILE_NAMES = [TEST_APP_LOG_FILE, ...Object.values(TEST_MODE_LOG_FILES)] as const;
```

Timeout default:

```ts
/** Per-test and per-file-hook limit when neither the test nor `--test-timeout` sets one (scaled by `--timeout-scale`). */
export const DEFAULT_TEST_TIMEOUT_MS = 300_000;
```

Host configuration type and codec:

```ts
export type TestReporterName = "human" | "json-lines";

/** What the CLI controls: produced by the controller's argument parser, read by the host. */
export interface TestRunOptions {
    testPath: string; cwd: string; attach: boolean;
    window?: string; windowName?: string; desktop?: string;
    logFile?: string; logDirectory?: string; rerunFailed: boolean;
    testSelection?: string; testSetup?: string; with: string[];
    timeoutScale: number; keepOpen: boolean;
    retries: number; testTimeout: number; grep?: string;
    reporter: TestReporterName; summaryOnly: boolean;
}

/** The JSON after TEST_HOST_CONFIG_MARKER. Mutable: the run fills `port` (attach) and `logDirectory`. */
export interface HostConfiguration extends TestRunOptions {
    executable: string; devMain?: string; packaged: boolean;
    profile?: string; profileDirectory: string; port: number;
}

export function encodeHostConfiguration(configuration: HostConfiguration): string { return JSON.stringify(configuration); }
export function decodeHostConfiguration(raw: string): HostConfiguration { /* validator below */ }
```

`decodeHostConfiguration` is a hand-written validator for exactly the fields in the interface (`JSON.parse`, then small
local helpers; no new dependency). Sketch:

```ts
export function decodeHostConfiguration(raw: string): HostConfiguration {
    let value: unknown;
    try { value = JSON.parse(raw); } catch { throw new Error("Invalid test host configuration: not valid JSON."); }
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Invalid test host configuration: expected an object.");
    const record = value as Record<string, unknown>;
    const text = (key: string): string => { const v = record[key]; if (typeof v !== "string") throw invalid(key, "a string"); return v; };
    const optionalText = (key: string): string | undefined => { const v = record[key]; if (v === undefined) return undefined; if (typeof v !== "string") throw invalid(key, "a string"); return v; };
    const flag = (key: string): boolean => { const v = record[key]; if (typeof v !== "boolean") throw invalid(key, "a boolean"); return v; };
    // integer(key, min, max), positive finite number for timeoutScale, enum for reporter, string[] for `with`
    return { /* every field, in interface order */ };
}
const invalid = (key: string, expected: string): Error => new Error(`Invalid test host configuration: "${key}" must be ${expected}.`);
```

Rules: required strings `executable`, `cwd`, `profileDirectory`, `testPath`; optional strings `devMain`, `profile`,
`window`, `windowName`, `desktop`, `logFile`, `logDirectory`, `testSelection`, `testSetup`, `grep`; required booleans
`packaged`, `attach`, `rerunFailed`, `keepOpen`, `summaryOnly`; `with` an array of strings; `timeoutScale` a finite
number above 0; `retries` and `testTimeout` non-negative safe integers (required: the controller always sends them);
`port` an integer in 1..65535; `reporter` one of the two names. `JSON.stringify` drops `undefined`, so absent and
`undefined` both read as `undefined`; `null` is rejected.

### Step 2: main-side instance options

`src/main/test-mode/instance-options.ts` becomes the memo only (delete `TestInstanceOptions`, the parser,
`stripTestInstanceOptions`, `hasTestInstanceOptions`):

```ts
import { parseTestInstanceOptions, type TestInstanceOptions } from "../../ipc/test-host-protocol";

type Parsed = { options?: TestInstanceOptions; error?: unknown };
let parsed: Parsed | undefined;

function read(): Parsed {
    if (parsed) return parsed;
    try { parsed = { options: parseTestInstanceOptions(process.argv.slice(process.defaultApp ? 2 : 1)).options }; }
    catch (error) { parsed = { error }; }
    return parsed;
}

/** Parsed once on first use; throws the parse error (setupMainProcess reports it and exits). */
export function testInstanceOptions(): TestInstanceOptions | undefined {
    const result = read();
    if (result.error !== undefined) throw result.error;
    return result.options;
}

/** (keep the existing doc comment about quitting when the last window closes) */
export function isTestInstance(): boolean {
    const result = read();
    return result.options !== undefined || result.error !== undefined;
}
```

The memo slices `defaultApp ? 2 : 1`, the slice `setupMainProcess` uses today. The old `isTestInstance()` scanned all of
`process.argv`; in a dev run `argv[1]` is the app path, which never matches an option, so the result is identical.

Other files:

- `src/main/main-setup.ts`: import `testInstanceOptions` from `./test-mode/instance-options`, and
  `hasTestInstanceOptions`, `stripTestInstanceOptions` from `../ipc/test-host-protocol`; drop the
  `parseTestInstanceOptions` import; import `desktopPlacement` from `./test-mode/desktop-placement`.
  ```ts
  // before
  let testInstance: ReturnType<typeof parseTestInstanceOptions>["options"];
  try { testInstance = parseTestInstanceOptions(process.argv.slice(process.defaultApp ? 2 : 1)).options; }
  catch (error) { console.error(error); app.exit(1); return; }
  installTestModeMediaCapture();
  redirectTestInstanceLocalAppData();
  configureTestModeMcp(testInstance);
  configureTestModeLog(testInstance?.logDirectory);
  // after
  let testInstance: ReturnType<typeof testInstanceOptions>;
  try { testInstance = testInstanceOptions(); }
  catch (error) { console.error(error); app.exit(1); return; }
  installTestModeMediaCapture();
  redirectTestInstanceLocalAppData();
  configureTestModeMcp(testInstance);
  configureTestModeLog(testInstance?.logDirectory);
  desktopPlacement.configure(testInstance?.desktop);
  ```
  `configure` runs before `startMainServices("setup-before-certificate")`, the same position `configureTestModeMcp`
  has.
- `src/main/utils.ts`: `import { stripTestInstanceOptions } from "../ipc/test-host-protocol";` (was
  `./test-mode/instance-options`).
- `src/main/test-mode/mcp.ts`: `import type { TestInstanceOptions } from "../../ipc/test-host-protocol";`.
- `src/main/test-mode/desktop-placement.ts` (selector injected; no argv parsing, no `isTestInstance`):
  ```ts
  // before
  start(): void {
      if (this.started) return;
      this.started = true;
      const options = parseTestInstanceOptions(process.argv.slice(1)).options;
      if (isTestInstance() && options?.desktop) {
          ... virtualDesktopManager.resolveSelector(options.desktop) ... `Could not resolve ${options.desktop}: ...`
  // after
  private selector: string | undefined;
  configure(selector: string | undefined): void { this.selector = selector; }
  start(): void {
      if (this.started) return;
      this.started = true;
      if (this.selector) {
          ... virtualDesktopManager.resolveSelector(this.selector) ... `Could not resolve ${this.selector}: ...`
  ```
  Remove the `desktopAwareness`, `isTestInstance` and `parseTestInstanceOptions` imports and the probe block (Step 5).
  The `[test-desktop]` console messages and `app.exit(1)` paths stay byte-identical; `dispose()` keeps resetting
  `target` and `started`.
- `src/main/test-mode/TestModeLog.ts`: replace the three literals with the protocol constants.
  ```ts
  // before
  for (const name of ["app-console.log", "site-console.log", "network.log"]) {...}
  this.write("app-console.log", {...}); this.write("site-console.log", {...}); this.write("network.log", {...});
  // after
  for (const name of Object.values(TEST_MODE_LOG_FILES)) {...}
  this.write(TEST_MODE_LOG_FILES.appConsole, {...}); this.write(TEST_MODE_LOG_FILES.siteConsole, {...}); this.write(TEST_MODE_LOG_FILES.network, {...});
  ```

### Step 3: host side

- `src/test-host/launcher.ts`: delete the `HostConfiguration` interface and import the type from
  `../ipc/test-host-protocol.js`. Replace the `isTestInstanceOption` import with `buildTestInstanceOptions`,
  `isTestInstanceOption`, `TEST_APP_LOG_FILE`, `type HostConfiguration`.
  ```ts
  // before
  args.push("--test-instance", `--test-mcp-port=${this.configuration.port}`);
  if (this.configuration.logDirectory) args.push(`--test-log-dir=${this.configuration.logDirectory}`);
  if (this.configuration.desktop) args.push(`--test-desktop=${this.configuration.desktop}`);
  // after
  args.push(...buildTestInstanceOptions({ port: this.configuration.port, logDirectory: this.configuration.logDirectory, desktop: this.configuration.desktop }));
  ```
  and `path.join(this.configuration.logDirectory, "app-main.log")` becomes `TEST_APP_LOG_FILE`. The produced argv is
  identical (same order, same spellings).
- Type importers: change `import type { HostConfiguration } from "./launcher.js"` to
  `from "../ipc/test-host-protocol.js"` in `src/test-host/index.ts`, `results.ts`, `file-hook-run.ts`,
  `test-attempt.ts`, `test-file-run.ts`; in `runner.ts` split the import (`TestLauncher` from `./launcher.js`, the type
  from the protocol).
- `src/test-host/index.ts`:
  ```ts
  // before
  type ControllerConfiguration = HostConfiguration;
  const configuration = JSON.parse(raw) as ControllerConfiguration;
  // after
  const configuration = decodeHostConfiguration(raw);
  ```
  A bad configuration now fails with `Test host failed: Invalid test host configuration: ...` and exit code 1 (the
  existing catch path) instead of a later `undefined` access.
- `src/test-host/runner.ts` (log names and default timeout only):
  `for (const name of ["app-main.log", "app-console.log", "site-console.log", "network.log"])` becomes
  `for (const name of TEST_LOG_FILE_NAMES)`; `testTimeout: configuration.testTimeout ?? 300_000` becomes
  `testTimeout: configuration.testTimeout`.
- `src/test-host/test-attempt.ts`: `descriptor.timeout ?? configuration.testTimeout ?? 300_000` becomes
  `descriptor.timeout ?? configuration.testTimeout`. `src/test-host/file-hook-run.ts`:
  `input.configuration.testTimeout ?? 300_000` becomes `input.configuration.testTimeout`. The type now requires
  `testTimeout` and the decoder guarantees it, so the fallback is dead; removing it also drops an unscaled `??`
  fallback AUT-10 targets, without touching US-2400's constants. `retries ?? 0` in `runner.ts` and `test-file-run.ts`
  stays (dead too; US-2402 removes it when it moves those lines).

### Step 4: controller side and the option table

`src/main/test-mode/controller.ts`: build the configuration as a typed `HostConfiguration` and pass it through the
codec.

```ts
// before
const configuration = { testPath: options.testPath, ... executable: process.execPath, devMain: ..., packaged: app.isPackaged };
host = utilityProcess.fork(..., [TEST_HOST_CONFIG_MARKER, JSON.stringify(configuration)], {...});
// after
const runOptions: TestRunOptions = options;   // structural subset: mcpPort is controller-only
const configuration: HostConfiguration = {
    ...runOptions,
    profile: profileArgs.name, profileDirectory: targetProfile, port: mcp.port,
    executable: process.execPath, devMain: app.isPackaged ? undefined : path.resolve(__dirname, "main.js"), packaged: app.isPackaged,
};
host = utilityProcess.fork(..., [TEST_HOST_CONFIG_MARKER, encodeHostConfiguration(configuration)], {...});
```

`mcpPort` still rides along in the JSON (the spread copies every own property); the decoder reads named fields only and
ignores it. Fine (Concerns 6).

`src/main/test-mode/arguments.ts`:

- `export interface TestControllerArguments extends TestRunOptions { mcpPort?: number }` (import `TestRunOptions` and
  `DEFAULT_TEST_TIMEOUT_MS` from the protocol); `let testTimeout = DEFAULT_TEST_TIMEOUT_MS`.
- One table drives both functions:
  ```ts
  interface ControllerOption {
      name: string;          // "--desktop"
      takesValue: boolean;   // false for --attach, --keep-open, --summary-only, --rerun-failed
      apply(state: ControllerState, value: string | undefined, cwd: string): void;   // today's branch body, errors unchanged
  }
  const CONTROLLER_OPTIONS: readonly ControllerOption[] = [ /* one row per CLI flag */ ];
  ```
  One matching function: `argument === option.name`, or, only when `takesValue`,
  `argument.startsWith(`${option.name}=`)`. This reproduces today's detection exactly: bare flags match only bare;
  `--test` and the value options match both spellings.
  `hasTestControllerArguments` = `args.some((a) => findOption(a) !== undefined || (a.startsWith("--test-") && !isTestInstanceOption(a)))`.
  `parseTestControllerArguments` loop: `option = findOption(argument)`; if found: duplicate check
  (`state.seen.has(option.name)` throws `Duplicate ${option.name} option.`, then add), read the value (text after `=`,
  else `args[++index]` when `takesValue`), call `option.apply`; else `isTestInstanceOption(argument)` -> `continue`;
  else `startsWith("--test-")` -> `Unknown test option: ${argument}`; else `Unexpected argument in test mode:
  ${argument}`. The rows for `--log`, `--log-dir` and `--rerun-failed` are what put them into detection (the behaviour
  change above).
  Each row's `apply` keeps today's value checks verbatim, because they differ: `--timeout-scale` and `--mcp-port` do
  not reject a value starting with `--`; `--retries` and `--test-timeout` also check digits; `--with`, `--reporter`,
  `--grep`, `--window-name` have extra checks. A tiny helper `requireValue(value, message): string`
  (`!value || value.startsWith("--")` throws `message`) serves the common rows.
  Duplicate detection: today most rows throw on `!== undefined`, some on a seen flag that is set before the value is
  validated; the user-visible result is the same single `Duplicate <name> option.` and it still comes before the value
  is read or validated.
- The post-loop cross-option checks (`Test-mode options require --test ...` through the `--summary-only` check) and the
  returned object stay as they are; the object is built from the parser state.

### Step 5: probe moves to `desktopAwareness.start()`

`src/main/desktop-awareness.ts`: import `virtualDesktopManager` from `./virtual-desktop-manager`,
`getPlatformFeature` from `../shared/platform-features` and `errMessage` from `../shared/utils`. Remove the public
`setVirtualDesktopProbe` and stop exporting `VirtualDesktopVisibilityProbe` (no other user; verified).

```ts
start(): void {
    if (this.started) return;
    this.started = true;
    this.virtualDesktopProbe = createProductionDesktopProbe();   // undefined where the feature is unavailable
    this.lockedValue = this.sampleLocked();
    if (isLinux) { ... return; }
    ...
}
dispose(): void { /* existing body */ this.virtualDesktopProbe = undefined; this.started = false; }

function createProductionDesktopProbe(): VirtualDesktopVisibilityProbe | undefined {
    if (!getPlatformFeature("desktop.virtualPlacement").available) return undefined;
    return {
        isOnCurrentDesktop: (window) => {
            try { return virtualDesktopManager.isOnCurrentDesktop(window); }
            catch (error) {
                console.warn(`[test-desktop] Visibility probe failed; using lock/minimized/shown fallback: ${errMessage(error)}`);
                return true;
            }
        },
    };
}
```

The probe is installed before the Linux early `return` in `start()`; the feature table decides availability (guardrail
12: no `isLinux` check added; the table says `false` on Linux). The warning text is unchanged. `dispose()` in
`desktop-placement.ts` no longer touches the probe. `main-services.ts` stays as is: the `virtual desktop placement` row
is now purely test-mode, the `desktop awareness` row still starts two rows later in the same phase.

### Step 6: documentation pointers

Developer-doc updates belong to the epic's `/document` run (they would otherwise conflict with US-2402 and US-2403
edits to `key-files.md`): `src/ipc/test-host-protocol.ts` now also owns the instance options, log names, host
configuration and `DEFAULT_TEST_TIMEOUT_MS` (`doc/architecture/key-files.md` rows for the protocol module, the product
UI test controller and the desktop selection guard), and the production probe lives in `desktop-awareness.ts`. No user
guide changes (the only user-visible change is the three-flag detection fix).

### Messages and spellings kept exactly

Internal flags the host sends (must not change; `--attach` against an older app depends on them): `--test-instance`,
`--test-mcp-port=<n>`, `--test-log-dir=<abs path>`, `--test-desktop=<selector>`, plus `--profile <name> --profile-dir
<dir>`; the host configuration marker `--persephone-test-host-config`.

Instance-option errors (`parseTestInstanceOptions`): `Duplicate --test-instance option.`; `Invalid or duplicate
--test-mcp-port option.`; `--test-mcp-port must be an integer from 1024 to 65535.`; `Invalid or duplicate
--test-log-dir option.`; `--test-log-dir must contain an absolute folder path.`; `Invalid or duplicate --test-desktop
option.`; `--test-desktop requires a virtual desktop selector.`; `--test-instance and --test-mcp-port must be provided
together.`; `--test-log-dir requires --test-instance.`; `--test-desktop requires --test-instance.`; `--test-instance
requires --test-mcp-port.`

Controller CLI flags: `--test`, `--attach`, `--desktop`, `--log`, `--log-dir`, `--rerun-failed`, `--retries`,
`--test-timeout`, `--grep`, `--window`, `--window-name`, `--reporter`, `--summary-only`, `--test-selection`,
`--test-setup`, `--with`, `--timeout-scale`, `--keep-open`, `--mcp-port` (each also as `--name=value` when it takes a
value). Controller errors, all unchanged: `Duplicate <flag> option.` (every flag); `--test requires a file or folder
path.`; `--desktop requires a virtual desktop number or exact name.`; `--log requires a file path.`; `--log-dir
requires a folder path.`; `--retries requires a non-negative safe integer.`; `--test-timeout requires a non-negative
safe integer.`; `--grep requires a regular expression.`; `--grep requires a valid JavaScript regular expression.`;
`--window requires a window index or title substring.`; `--window-name requires a name.`; `Invalid --window-name:
<reason>`; `--reporter requires a value (human or json-lines).`; `Unsupported --reporter value: <v>. Expected human or
json-lines.`; `--test-selection requires a JSON file path.`; `--test-setup requires a module path.`; `--with requires a
comma-separated list of tags.`; `--with requires unique non-empty comma-separated tags.`; `--with does not accept the
built-in launch requirement tag.`; `--with does not accept the automatic <tag> requirement tag.`; `--timeout-scale must
be a positive finite number.`; `--mcp-port must be an integer from 1024 to 65535.`; `Unknown test option: <arg>`;
`Unexpected argument in test mode: <arg>`; `Test-mode options require --test <file-or-folder>.`; `--log and --log-dir
cannot be combined.`; `--log cannot be combined with --rerun-failed.`; `--attach cannot be combined with --keep-open or
--mcp-port.`; `--attach cannot be combined with --desktop.`; `--window requires --attach.`; `--window-name requires
--attach.`; `--window-name cannot be combined with --window.`; `--summary-only applies only to human output and cannot
be combined with --reporter json-lines.` The `--init` messages in `parseInitSuiteArguments` are untouched.

## Verification

No unit tests (project rule). The UI suite is the check; it launches the app through the product `--test` runner:

- `npm run typecheck` and `npm run lint` (import zones; the protocol module must import only `node:path`).
- `npm run test:ui -- --area core/smoke`: a full owned run. The host builds the `--test-instance --test-mcp-port=...
  --test-log-dir=...` argv through `buildTestInstanceOptions`; `app-main.log`, `app-console.log`, `site-console.log`
  and `network.log` appear in the staged module folder; `isTestInstance()` behaviour (quit on last window, board
  process sandbox) is exercised.
- `npm run test:ui -- --area core/startup`: module `integration-test/tests/core/startup/startup.test.mjs`;
  `ctx.launchSecondInstance` goes through `TestLauncher.launchSecondInstance` and the `second-instance` handler that now
  uses the protocol's `hasTestInstanceOptions` / `stripTestInstanceOptions`.
- `npm run test:ui -- --attach --area core/smoke`: attach mode (no instance options are built; `readProfileMcp` and the
  host-configuration round trip with `attach: true`). Start the owned app first as the README describes.
- Windows with a second virtual desktop: `npm run test:ui -- --area core/virtual-desktop --with virtual-desktop
  --desktop 2` (module `integration-test/tests/core/virtual-desktop/placement.test.mjs`): `--desktop` reaches
  `--test-desktop=` and `desktopPlacement.configure`, and `windows[i].desktopVisible` being false proves the probe that
  now installs from `desktopAwareness.start()`. Without a second desktop, note that in the task and confirm a plain owned
  run still reports `desktopVisible` true.
- Manual: `persephone --log x.txt` (no `--test`) now reports the controller-argument problem instead of opening a window;
  `persephone --test <folder> --rerun-failed` still runs.

## Concerns / Open questions

1. **Lazy memo vs set-by-setup. Decided: lazy memo read first by `setupMainProcess`.** Ordering is safe today, but the
   memo cannot fail open, and it stores a parse error so `isTestInstance()` keeps its "option present" meaning.
2. **`retries` and `testTimeout` required in `HostConfiguration`. Decided: required.** The controller always sends both
   and the decoder enforces them, so the `?? 300_000` fallbacks go away in three host files. After this task
   `DEFAULT_TEST_TIMEOUT_MS` is read by the CLI default only; it is exported from the protocol for any host-side use.
   US-2402's "one `DEFAULT_TEST_TIMEOUT_MS`" goal is satisfied here; tell that task so it does not re-introduce a
   second constant.
3. **Detection fix changes visible behaviour for `--log`, `--log-dir`, `--rerun-failed` used alone.** Today the app opens
   normally and treats the flag's value as a file to open; after, it fails like every other controller flag.
   Recommendation: accept. A pre-existing wart stays: `main.ts` prints `Test runner arguments: ...` only when `--test`
   is in argv and otherwise shows the profile-error dialog, so `--grep x` alone (today) and `--log x` alone (after)
   show a misleading dialog. Recommend a follow-up task: when `hasTestControllerArguments` is true, print the real
   message. Not done here because it changes `main.ts` startup flow.
4. **Port range in the decoder.** 1..65535, not 1024..65535: an attached profile's port comes from `readProfileMcp`,
   which this task does not audit. Recommendation: keep the loose range.
5. **Option-table parity.** Per-option value checks differ (see Step 4). The reviewer diffs the old branch bodies
   against the new rows line by line, especially `--timeout-scale` and `--mcp-port`, which read `args[++index]` even
   when absent and do not reject a `--` value.
6. **`mcpPort` in the host JSON.** The spread carries it; the decoder ignores it. Recommendation: accept, since an
   `Omit` step adds code for no safety gain.
7. **The suite wrapper spells the log name too.** `integration-test/run.mjs` and `integration-test/lib/aggregate-report.mjs`
   use `app-main.log`; they are plain `.mjs` outside the TypeScript build and cannot import the protocol. Leave them;
   the name does not change.
8. **Dev (`electron <appPath>`) argv.** The memo slices `defaultApp ? 2 : 1` like `setupMainProcess` did; the old
   `desktop-placement` sliced `1` and `isTestInstance()` scanned everything. No option can sit at `argv[1]` in dev (it
   is the app path), so behaviour is identical.

## Acceptance criteria

- [ ] `src/ipc/test-host-protocol.ts` exports `TestInstanceOptions`, `buildTestInstanceOptions`,
  `parseTestInstanceOptions`, `isTestInstanceOption`, `hasTestInstanceOptions`, `stripTestInstanceOptions`, the log file
  name constants, `TestRunOptions`, `HostConfiguration`, `encodeHostConfiguration`, `decodeHostConfiguration` and
  `DEFAULT_TEST_TIMEOUT_MS`; it imports only `node:path`.
- [ ] Outside the protocol module and `parseTestControllerArguments`' own CLI rows, no `src/` file spells
  `--test-instance`, `--test-mcp-port`, `--test-log-dir`, `--test-desktop`, an app log file name or `300_000` for the
  test timeout (search to confirm).
- [ ] `HostConfiguration` is declared once; `TestControllerArguments` extends `TestRunOptions`; the `controller.ts`
  configuration is typed `HostConfiguration`; the host decodes with `decodeHostConfiguration`, and a malformed
  configuration fails with an `Invalid test host configuration:` message and exit code 1.
- [ ] The instance options are parsed once per process; `desktop-placement.ts` neither parses argv nor calls
  `isTestInstance()`; `isTestInstance()` does not rescan `process.argv`.
- [ ] One option table in `arguments.ts` drives `hasTestControllerArguments` and `parseTestControllerArguments`;
  `--log`, `--log-dir` and `--rerun-failed` are detected; every flag spelling and error message listed above is
  unchanged.
- [ ] `DesktopPlacementService` no longer references `desktopAwareness`; `desktopAwareness.start()` installs the probe and
  `dispose()` clears it; `setVirtualDesktopProbe` is gone.
- [ ] The argv the host builds for the launched app is byte-identical to before (an `--attach` to an older app and the
  second-instance filter keep working).
- [ ] `npm run typecheck`, `npm run lint` and the UI runs listed under Verification pass.

## Files changed

| File | Change |
|------|--------|
| `src/ipc/test-host-protocol.ts` | Instance options build/parse/strip/has, log file names, `TestRunOptions`, `HostConfiguration`, codec and validator, `DEFAULT_TEST_TIMEOUT_MS` |
| `src/main/test-mode/instance-options.ts` | Reduced to the parse-once memo, `testInstanceOptions()`, `isTestInstance()` |
| `src/main/main-setup.ts` | Uses the memo, injects the desktop selector, imports `has`/`strip` from the protocol |
| `src/main/utils.ts` | `stripTestInstanceOptions` import path |
| `src/main/test-mode/mcp.ts` | `TestInstanceOptions` import path |
| `src/main/test-mode/desktop-placement.ts` | `configure(selector)`, no argv parse, no probe |
| `src/main/desktop-awareness.ts` | Installs and clears the production probe in `start()` / `dispose()` |
| `src/main/test-mode/TestModeLog.ts` | Log names from the protocol |
| `src/main/test-mode/arguments.ts` | One option table, `TestControllerArguments extends TestRunOptions`, `DEFAULT_TEST_TIMEOUT_MS` |
| `src/main/test-mode/controller.ts` | Typed `HostConfiguration`, `encodeHostConfiguration` |
| `src/test-host/launcher.ts` | Drop `HostConfiguration`; use `buildTestInstanceOptions` and `TEST_APP_LOG_FILE` |
| `src/test-host/index.ts` | `decodeHostConfiguration` |
| `src/test-host/runner.ts` | Type import, `TEST_LOG_FILE_NAMES`, no `?? 300_000` (those lines only) |
| `src/test-host/test-attempt.ts`, `src/test-host/file-hook-run.ts` | Type import, no `?? 300_000` |
| `src/test-host/results.ts`, `src/test-host/test-file-run.ts` | Type import path only |

## Files that need NO changes

- `src/main/main-services.ts` (both rows stay; start order unchanged).
- `src/main/launch-inputs.ts` (still strips without validating; `hasTestControllerArguments` keeps its signature) and
  `src/main.ts` (calls the same two functions).
- All other `isTestInstance()` callers: `src/ipc/main/app-handlers.ts`, `src/main/board-catalog/catalog-scheduler.ts`,
  `board-process-environment.ts`, `open-windows.ts`, `test-mode/board-process-sandbox.ts`, `certificates.ts`,
  `downloads.ts`, `local-app-data.ts`, `media-capture.ts`, `published-boards-catalog.ts`, `tray-service.ts`,
  `unseen-mode.ts` (same import path, same function).
- `src/main/test-mode/profile.ts`, `ports.ts`, `init-suite.ts`; `src/main/virtual-desktop-manager.ts`.
- `src/test-host/timeouts.ts`, `client.ts`, `test-timeout.ts` (timeouts other than `DEFAULT_TEST_TIMEOUT_MS` belong to
  US-2400); `src/main/cdp/*` (US-2399); reporter and summary code (US-2403); run plumbing (US-2402).
- `scripts/build-prod.mjs`, `scripts/dev.mjs`, `eslint.config.mjs` (no zone or build change needed).
- `integration-test/**` (the wrapper's own `.mjs` files cannot import the protocol and keep their literals).
