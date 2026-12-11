# US-2386: Tray service owns tray availability

**Epic:** [EPIC-246: Per-concern platform backends](../../epics/EPIC-246.md)
**Finding:** PLT-4 ([area report 07](../../reviews/refactoring-2026-12/07-platform-shell.md)), guardrails 8-12 of the
[2026-12 review](../../reviews/refactoring-review-2026-12.md)
**Depends on:** US-2383 (`selectPlatformBackend` in `src/shared/platform-backend.ts`; this plan assumes its
API as written in the epic Design and adds one small hook to it, see step 1).

## Goal

One module, `TrayService`, owns the `Tray`, the Linux StatusNotifier probe and the single answer to "can the last
window hide to the tray" (`closeToTrayAvailable()` and `resolveLastWindowClose(canQuit)`). The per-platform part is a
backend selected through `selectPlatformBackend`. `OpenWindows` keeps only window bookkeeping, the IPC returns the
resolved answer, and `getPlatformFeature` loses its runtime parameter.

## Background

### Today (verified in the code)

Tray availability is split across four modules:

- `src/main/tray-availability-linux.ts`: class `TrayAvailabilityLinux` (`setTrayCreated`, `snapshot()` =
  `trayCreated && hostRegistered`, `refresh()` joins or starts a `gdbus` probe of
  `org.kde.StatusNotifierWatcher`, getter `pending`). `probe()` guards with `!isLinux || !trayCreated`. It is
  instantiated on every platform.
- `src/main/tray-setup.ts`: module-level `tray`, `unsubscribeAudioCaptureCount`, and
  `const trayAvailability = new TrayAvailabilityLinux()`. `setupTray()` calls
  `openWindows.setTrayAvailability(trayAvailability)`, creates the `Tray` (on failure: `setTrayCreated(false)`, and
  `if (!isLinux) throw error; return;`), subscribes `rebuildTray` to `subscribeAudioCaptureCount`, wires the tray
  `click` (hide if `openWindows.anyVisible()`, else `showWindows()`), and `if (isLinux) void trayAvailability.refresh()`.
  `rebuildTray()` builds the menu (`main.trayShowApp`, `main.trayQuit` which sets `openWindows.doQuit = true` then
  `app.quit()`) and the tooltip (`Persephone`, ` — <profile>`, ` — <shell.audioCaptureActive>` while the capture count
  is above 0). `rebuildTray` is also called by `src/main/i18n-locale.ts` (line 47) on a language change.
  `setupTray` is registered in `src/main/main-services.ts` as the `tray setup` service (phase `ready`).
- `src/main/open-windows.ts`: field `trayAvailability`, `setTrayAvailability`, `getTrayAvailabilitySnapshot` (runs
  the raw probe through `getPlatformFeature("desktop.tray" | "desktop.closeToTray", runtime)`),
  `refreshTrayAvailabilityForClose` (`!isLinux || isTestInstance() || !trayAvailability` early return, skips board
  windows, starts a probe when this is the last normal window), `registerWindowCloseStart`, and in `setCanQuit`:
  `isLinux ? this.trayAvailability?.pending`, re-entry after the pending probe, `effectiveCanQuit = canQuit || (isLinux &&
  !trayAvailable)`, `process.platform !== "darwin"` before `this.doQuit = true`.
- `src/shared/platform-features.ts`: `getPlatformFeature(id, runtimeAvailability?)` honours `runtimeAvailability`
  only for `desktop.tray` / `desktop.closeToTray` on Linux; the table has both ids `{ win32: true, linux: false,
  darwin: false, unsupported: false }`. `PlatformFeatureRuntimeAvailability` is exported only for this.
- `src/ipc/main/window-handlers.ts`: `getTrayAvailability: async () => openWindows.getTrayAvailabilitySnapshot()`;
  contract `TrayAvailabilitySnapshot { trayAvailable; closeToTrayAvailable }` in `src/ipc/contracts/window.ts`.
- `src/renderer/editors/settings/sections/WindowBehaviorSection.ts`: shows the row when the IPC answer's
  `closeToTrayAvailable` is true; on IPC failure falls back to `getPlatformFeature("desktop.closeToTray").available`.

Readers (all found by search): `getPlatformFeature`'s second argument is passed only by `open-windows.ts` (two calls).
`desktop.tray` is read only by `open-windows.ts`; `desktop.closeToTray` by `open-windows.ts` and the
`WindowBehaviorSection.ts` fallback. `trayAvailable` (the IPC field) has no reader anywhere; only
`closeToTrayAvailable` is read. Both ids always have the same value (`TrayAvailabilityLinux.snapshot()` returns the same
boolean for both).

### The close decision today

`OpenWindow` intercepts `close`: if not `canQuit`, it cancels, calls `onCloseStart` (the probe refresh), sends
`eBeforeQuit`, and arms a 2-second `quitTimeout` that calls `close()` directly (the intentional "hung window is not
hidden" path, in `src/main/open-window.ts`, not touched). The renderer replies through `resolveWindowClose` /
`setCanQuit(canQuit)`; `resolveWindowClose` forces `canQuit = true` for board windows and test instances. `setCanQuit`
decides for the last normal window:

| Platform | Effective result today |
|---|---|
| Windows | `effectiveCanQuit = canQuit`. The table says tray available; `canQuit` false hides the window, true sets `doQuit` and closes. |
| Linux, tray host registered | same as Windows. |
| Linux, no host (or tray creation failed) | `effectiveCanQuit = true` regardless of the setting: `doQuit` set, window closes, app quits. |
| macOS / unsupported (table says no tray) | `effectiveCanQuit = canQuit`: hides when false; when true closes, and `doQuit` is set except on `darwin`. No tray is wanted, but one is still created and a creation failure throws (`!isLinux`). |

### Approach and owners (guardrail 4)

| New rule | Owner | Reuses |
|---|---|---|
| Per-platform tray availability (static on Windows, probed on Linux) | `TrayBackend` interface in `src/main/tray-service.ts`; implementations `src/main/tray-service-windows.ts`, `src/main/tray-service-linux.ts` | `selectPlatformBackend` (US-2383); the existing probe code, moved |
| "Is the table's tray available on this platform at all (statically or by probe)" | `platformFeatureSupport(id)` in `src/shared/platform-features.ts` | the feature table |
| Tray lifetime, menu, tooltip, one resolved availability, last-window close decision | `TrayService` in `src/main/tray-service.ts` | `getAssetPath`, `applicationProfileName`, `t`, the existing menu code |
| "Which window is last, which windows hide" | stays in `OpenWindows` (window bookkeeping) | `findWindowDataByOpenWindow`, `hideWindows` etc. |

A second platform backend extracts from the first (guardrail 9): the Linux backend is the existing probe class
unchanged in behaviour, and the Windows backend is the trivial static one.

### Design decisions

**D1. A new `tray-service.ts` (not `tray-setup.ts` renamed in place).** `tray-setup.ts` imports `open-windows.ts`;
`open-windows.ts` must now import the service, so the service cannot import `open-windows.ts` or anything that does.
`src/main/audio-capture-state.ts` imports `open-windows.ts` (it calls `openWindows.send`), so the service cannot import it
either. The service is a leaf: it receives the two things it needs from the composition root (`main-services.ts`, which
already imports `openWindows`) as a `TrayHost` argument of `start()`. `tray-setup.ts` and `tray-availability-linux.ts` are
deleted (the latter moved with `git mv` to `tray-service-linux.ts`). This also avoids `await import()` (refactoring
guardrail 5).

**D2. The table expresses "probed" as a third slot value.** `featureAvailability` slot type becomes
`boolean | "probed"`. The two tray ids collapse to one, `desktop.tray` (see D3):

```ts
"desktop.tray": { win32: true, linux: "probed", darwin: false, unsupported: false },
```

Readers of the table get a correct static answer with no runtime parameter: `getPlatformFeature(id)` returns
`{ available: true }` only for a `true` slot; for `"probed"` it returns the same "not available on Linux" answer the
static table gave before (`unavailableReason`), because statically it is not guaranteed. The renderer fallback reads
exactly that. Selection needs a three-valued answer, so `platform-features.ts` exports

```ts
export type PlatformFeatureSupport = "yes" | "probed" | "no";
/** Whether this platform has a backend for the feature: "probed" means the backend decides at run time. */
export function platformFeatureSupport(id: PlatformFeatureId): PlatformFeatureSupport;
```

and `selectPlatformBackend` treats `"yes"` and `"probed"` as "feature present, slot required" and `"no"` as "unsupported
backend". `getPlatformFeature` is reimplemented on top of it (`"yes"` -> available; otherwise the existing reason logic).
Linux therefore gets the probe backend (its slot exists, the support is `"probed"`), Windows the static backend,
macOS/unsupported the unsupported backend, and "the table says present but no slot" still throws at selection.

**D3. One id, `desktop.tray`; `desktop.closeToTray` and the `trayAvailable` field are removed.** The two ids always had
the same value and `trayAvailable` has no reader. Keeping both would leave an id with no backend reader (the PLT-3 problem).
`desktop.tray` is kept because the backend is the tray. The IPC returns `{ closeToTrayAvailable }` only.

**D4. Backend selection runs when the service module loads.** `export const trayService = new TrayService()`
selects at construction (factories are cheap and side-effect free; the Linux backend runs nothing until `refresh()`).
A table/backend disagreement therefore throws at main-process start, as the epic wants. This assumes `selectPlatformBackend`
runs the slot factory at selection; if US-2383 decided "lazily on first use", construct the backend inside the
`TrayService` constructor anyway (the call is the first use).

**D5. Unsupported platforms never call the backend.** The service computes `supported = platformFeatureSupport("desktop.tray")
!== "no"` once and never touches the unsupported backend (which throws `unsupported-platform` from any method). Where the
table says no tray, `start()` creates none and the answers are the static ones below.

## Implementation plan

### 1. Table and selection hook: `src/shared/platform-features.ts` (+ `src/shared/platform-backend.ts`)

- [ ] Change the slot type: `Record<PlatformFeatureId, Record<PlatformSlot, boolean | "probed">>`.
- [ ] Remove id `"desktop.closeToTray"` from `PlatformFeatureId` and the table. Change the `desktop.tray` row:

```ts
// before
"desktop.tray": { win32: true, linux: false, darwin: false, unsupported: false },
"desktop.closeToTray": { win32: true, linux: false, darwin: false, unsupported: false },
// after
"desktop.tray": { win32: true, linux: "probed", darwin: false, unsupported: false },
```

- [ ] Delete `export type PlatformFeatureRuntimeAvailability` and the second parameter:

```ts
// before
export function getPlatformFeature(id: PlatformFeatureId, runtimeAvailability?: PlatformFeatureRuntimeAvailability): FeatureAvailability {
    const currentPlatform: PlatformSlot = supportedPlatform ?? "unsupported";
    if (currentPlatform === "linux" && (id === "desktop.tray" || id === "desktop.closeToTray")
        && runtimeAvailability?.[id] === true) return { available: true };
    if (featureAvailability[id][currentPlatform]) return { available: true };
    ...
// after
export type PlatformFeatureSupport = "yes" | "probed" | "no";

export function platformFeatureSupport(id: PlatformFeatureId): PlatformFeatureSupport {
    const slot = featureAvailability[id][supportedPlatform ?? "unsupported"];
    return slot === "probed" ? "probed" : slot ? "yes" : "no";
}

/** Static platform availability. A "probed" feature reads as unavailable here; its backend decides at run time. */
export function getPlatformFeature(id: PlatformFeatureId): FeatureAvailability {
    const currentPlatform: PlatformSlot = supportedPlatform ?? "unsupported";
    if (platformFeatureSupport(id) === "yes") return { available: true };
    ...   // rest unchanged (cancellation reason, unavailableReason)
```

- [ ] `src/shared/platform-backend.ts` (added by US-2383): where it decides "feature present", use
  `platformFeatureSupport(featureId) !== "no"` instead of `getPlatformFeature(featureId).available` (one-line edit; if US-2383
  already wrote this through a helper, change only that helper). The unsupported-backend path
  (`featureUnavailableReason`) is unchanged because it runs only for `"no"`.

### 2. The service: `src/main/tray-service.ts` (new)

- [ ] Declare the interfaces and the service. Menu text, tooltip format, click behaviour and quit sequence are moved
  verbatim from `tray-setup.ts` (invariant 3).

```ts
import { app, Menu, Tray } from "electron";
import { applicationProfileName } from "./application-profile";
import { getAssetPath } from "./utils";
import { isTestInstance } from "./test-mode/instance-options";
import { t } from "../shared/i18n/t";
import { selectPlatformBackend } from "../shared/platform-backend";
import { platformFeatureSupport } from "../shared/platform-features";
import { WindowsTrayBackend } from "./tray-service-windows";
import { LinuxTrayBackend } from "./tray-service-linux";

/** One platform's answer to "can a hidden last window be reached from the tray". */
export interface TrayBackend {
    /** The tray exists and the platform can show it right now. */
    available(): boolean;
    onTrayCreated(): void;
    /** Windows rethrows (a missing tray there is a defect); Linux records it and carries on. */
    onTrayCreateFailed(error: unknown): void;
    /** Start a probe or join the running one; resolves immediately where nothing is probed. */
    refresh(): Promise<void>;
    /** The probe still running, if any: a close decision waits for it. */
    readonly pending: Promise<void> | undefined;
}

/** What the service needs from the rest of main; supplied by `main-services.ts` (keeps this module a leaf). */
export interface TrayHost {
    anyVisible(): boolean;
    hideWindows(): void;
    showWindows(): void;
    /** Tray -> Quit: mark the app as quitting, then quit. */
    requestQuit(): void;
    audioCaptureCount(): number;
    subscribeAudioCaptureCount(listener: () => void): () => void;
}

export class TrayService {
    private readonly supported = platformFeatureSupport("desktop.tray") !== "no";
    private readonly backend = selectPlatformBackend<TrayBackend>("desktop.tray", {
        win32: () => new WindowsTrayBackend(),
        linux: () => new LinuxTrayBackend(),
    });
    private tray: Tray | null = null;
    private host: TrayHost | undefined;
    private unsubscribeAudioCaptureCount: (() => void) | undefined;

    start(host: TrayHost): void {
        if (!this.supported) return;
        this.host = host;
        if (!this.tray) {
            try {
                this.tray = new Tray(getAssetPath("icon.png"));
                this.backend.onTrayCreated();
            } catch (error) {
                this.backend.onTrayCreateFailed(error);
                return;
            }
        }
        this.unsubscribeAudioCaptureCount?.();
        this.unsubscribeAudioCaptureCount = host.subscribeAudioCaptureCount(() => this.rebuildMenu());
        this.rebuildMenu();
        this.tray.on("click", () => {
            if (host.anyVisible()) host.hideWindows(); else host.showWindows();
        });
        void this.backend.refresh();
    }

    rebuildMenu(): void { /* body of rebuildTray(): menu 'main.trayShowApp' -> host.showWindows(),
        'main.trayQuit' -> host.requestQuit(); tooltip uses applicationProfileName() and
        host.audioCaptureCount() > 0 ? shell.audioCaptureActive ; guard `if (!this.tray || !this.host) return;` */ }

    /** The one resolved answer; the settings row and the close decision both read it. */
    closeToTrayAvailable(): boolean { return this.supported && this.backend.available(); }

    /** Called when the last normal window starts closing: re-check the tray host. Never in test instances. */
    refreshForClose(): void {
        if (!this.supported || isTestInstance()) return;
        void this.backend.refresh();
    }

    /** What happens to the last normal window once the renderer has answered. Waits for a pending probe. */
    async resolveLastWindowClose(canQuit: boolean): Promise<"hide" | "quit"> {
        if (this.supported) await this.backend.pending;
        const strandsApp = this.supported && !this.backend.available();
        return canQuit || strandsApp ? "quit" : "hide";
    }
}

export const trayService = new TrayService();
```

  `strandsApp` is the old `isLinux && !trayAvailable`, now "the table says there is a tray backend and it reports none"
  (true only for Linux without a host or with a failed tray; Windows is always available). On an unsupported platform it
  is false, so the result is `canQuit ? "quit" : "hide"` exactly as before.

### 3. Backends

- [ ] `src/main/tray-service-linux.ts`: `git mv src/main/tray-availability-linux.ts src/main/tray-service-linux.ts`, rename
  the class to `LinuxTrayBackend implements TrayBackend` (`import type { TrayBackend } from "./tray-service"`; a type-only
  edge, no runtime cycle), delete the `TrayAvailabilitySnapshot` interface and the `isLinux` import.

```ts
// before
setTrayCreated(created: boolean): void { this.trayCreated = created; if (!created) this.hostRegistered = false; }
snapshot(): TrayAvailabilitySnapshot { const available = this.trayCreated && this.hostRegistered; return {...}; }
private async probe(): Promise<void> { if (!isLinux || !this.trayCreated) { this.hostRegistered = false; return; } ...
// after
onTrayCreated(): void { this.trayCreated = true; }
onTrayCreateFailed(): void { this.trayCreated = false; this.hostRegistered = false; }
available(): boolean { return this.trayCreated && this.hostRegistered; }
private async probe(): Promise<void> { if (!this.trayCreated) { this.hostRegistered = false; return; } ...
```

  `refresh()`, `pending`, and the `execFile("gdbus", ... { timeout: 1000 })` body and regex are unchanged.
- [ ] `src/main/tray-service-windows.ts` (new, tiny):

```ts
import type { TrayBackend } from "./tray-service";

/** Windows always has a notification area, so the answer is static; a missing tray is a defect and is rethrown. */
export class WindowsTrayBackend implements TrayBackend {
    readonly pending = undefined;
    available(): boolean { return true; }
    onTrayCreated(): void {}
    onTrayCreateFailed(error: unknown): never { throw error; }
    refresh(): Promise<void> { return Promise.resolve(); }
}
```

### 4. `src/main/open-windows.ts`: window bookkeeping only

- [ ] Imports: delete `isLinux`, `getPlatformFeature`, and the `TrayAvailabilityLinux` / `TrayAvailabilitySnapshot` type
  import; add `import { app, BrowserWindow, type WebContents } from "electron";` (needed by `requestQuit`) and
  `import { trayService } from "./tray-service";`. `isTestInstance` stays (used by `resolveWindowClose`).
- [ ] Delete field `trayAvailability`, `setTrayAvailability`, `getTrayAvailabilitySnapshot`.
- [ ] Rewrite the close-start refresh (rename to keep the name accurate):

```ts
// before
private refreshTrayAvailabilityForClose = (window: OpenWindow): void => {
    if (!isLinux || isTestInstance() || !this.trayAvailability) return;
    const record = this.findWindowDataByOpenWindow(window);
    if (!record || record.boardRoot) return;
    const isLastNormalWindow = !this.windows.some((item) => item !== record && !item.boardRoot && item.window);
    if (isLastNormalWindow) void this.trayAvailability.refresh();
};
// after
private refreshTrayForClose = (window: OpenWindow): void => {
    const record = this.findWindowDataByOpenWindow(window);
    if (!record || record.boardRoot) return;
    const isLastNormalWindow = !this.windows.some((item) => item !== record && !item.boardRoot && item.window);
    if (isLastNormalWindow) trayService.refreshForClose();
};
```
  and `registerWindowCloseStart` calls `this.refreshTrayForClose(window)`. (The platform and test-instance gates moved into
  `trayService.refreshForClose`.)
- [ ] Add the quit hook the tray host uses (the tray Quit sequence, unchanged):

```ts
/** Tray -> Quit: `doQuit` overrides close-to-tray, then the app quits. */
requestQuit = (): void => { this.doQuit = true; app.quit(); };
```
- [ ] `setCanQuit` becomes async and asks the service; `resolveWindowClose` calls it with `void`:

```ts
// before
setCanQuit = (browserWindow, canQuit: boolean) => {
    const pendingTrayProbe = isLinux ? this.trayAvailability?.pending : undefined;
    if (pendingTrayProbe) { void pendingTrayProbe.then(() => this.setCanQuit(browserWindow, canQuit)); return; }
    const openWindowData = this.findWindowDataByWindow(browserWindow);
    ...
    const trayAvailable = this.getTrayAvailabilitySnapshot().closeToTrayAvailable;
    const effectiveCanQuit = canQuit || (isLinux && !trayAvailable);
    if (isLastWindow && effectiveCanQuit && process.platform !== "darwin") this.doQuit = true;
    if (isLastWindow && !this.doQuit && !effectiveCanQuit) { ...clear quitTimeout; hide; return; }
    if (openWindow) openWindow.close();
};
// after
setCanQuit = async (browserWindow, canQuit: boolean): Promise<void> => {
    const closeResult = await trayService.resolveLastWindowClose(canQuit); // waits for a pending probe
    const openWindowData = this.findWindowDataByWindow(browserWindow);    // looked up after the wait, as before
    const openWindow = openWindowData?.window;
    if (openWindowData?.boardRoot) { openWindow?.close(); return; }
    const isLastWindow = !this.windows.some(w => w !== openWindowData && !w.boardRoot && w.window);
    if (isLastWindow && closeResult === "quit") this.doQuit = true;
    if (isLastWindow && !this.doQuit) { ...same quitTimeout clear and openWindow.window.hide(); return; }
    if (openWindow) openWindow.close();
};
```
  `resolveWindowClose`: `void this.setCanQuit(browserWindow, data.boardRoot || isTestInstance() ? true : result.canQuit);`.
  Keep the long doc comment on `setCanQuit` and add one sentence: the hide/quit decision comes from `trayService`.
  `src/ipc/main/window-handlers.ts` already returns the promise from the handler (`openWindows.setCanQuit(...)`), so IPC
  completion now waits for the decision; the renderer ignores the value.
- [ ] Equivalence: the old code re-entered `setCanQuit` after a pending probe, which re-read everything afterwards; the new code
  awaits first and reads afterwards, identical. When no probe is pending `await` adds one microtask turn.

### 5. Composition and callers

- [ ] `src/main/main-services.ts`: replace `import { setupTray } from "./tray-setup";` with
  `import { trayService } from "./tray-service";` and `import { getAudioCaptureCount, subscribeAudioCaptureCount } from "./audio-capture-state";`
  (the file already imports `openWindows`):

```ts
// before
{ name: "tray setup", service: { start: setupTray }, startPhase: "ready" },
// after
{
    name: "tray setup",
    service: {
        start: () => trayService.start({
            anyVisible: openWindows.anyVisible,
            hideWindows: openWindows.hideWindows,
            showWindows: openWindows.showWindows,
            requestQuit: openWindows.requestQuit,
            audioCaptureCount: () => getAudioCaptureCount().count,
            subscribeAudioCaptureCount,
        }),
    },
    startPhase: "ready",
},
```
  (the four `openWindows` members are arrow properties, so they can be passed unbound; if one is a method, use `() =>`.)
- [ ] `src/main/i18n-locale.ts`: `import { trayService } from "./tray-service";` and `trayService.rebuildMenu();` in place of
  `rebuildTray();` (line 47).
- [ ] Delete `src/main/tray-setup.ts`.

### 6. IPC and renderer

- [ ] `src/ipc/contracts/window.ts`:

```ts
// before
export interface TrayAvailabilitySnapshot { trayAvailable: boolean; closeToTrayAvailable: boolean; }
// after
export interface TrayAvailabilitySnapshot { closeToTrayAvailable: boolean; }
```
- [ ] `src/ipc/main/window-handlers.ts`: `import { trayService } from "../../main/tray-service";`

```ts
// before
getTrayAvailability: async () => openWindows.getTrayAvailabilitySnapshot(),
// after
getTrayAvailability: async () => ({ closeToTrayAvailable: trayService.closeToTrayAvailable() }),
```
  Windows now answers `true` from the service itself (not by way of a renderer re-derivation); Linux answers the live probe.
- [ ] `src/renderer/editors/settings/sections/WindowBehaviorSection.ts`: the `.then` block stays (it reads
  `snapshot.closeToTrayAvailable` directly). The IPC-failure fallback uses the static table answer:

```ts
// before
if (this.row) this.row.hidden = !getPlatformFeature("desktop.closeToTray").available;
// after
if (this.row) this.row.hidden = !getPlatformFeature("desktop.tray").available;
```
  (Linux fallback stays hidden, as today; no runtime parameter is passed anywhere.)

### 7. Lint baseline and docs

- [ ] `eslint.config.mjs`: delete the line `"src/main/open-windows.ts": 1,` from `existingPlatformChecks` (the only
  `process.platform` read in the file, the `!== "darwin"` check, is gone). Run `npm run lint`: `open-windows.ts` must
  report no platform-check error. (`isLinux` imports are not counted by the current rule; US-2389 owns that.)
- [ ] Run `npm run typecheck` and `npm run lint`. Search for leftovers: `tray-setup`, `tray-availability-linux`,
  `TrayAvailabilityLinux`, `getTrayAvailabilitySnapshot`, `setTrayAvailability`, `PlatformFeatureRuntimeAvailability`,
  `desktop.closeToTray`, `trayAvailable` must return no source hits.
- [ ] Developer docs (done by `/document` at epic completion, listed so they are not forgotten): `doc/architecture/key-files.md`
  row for "System tray and Linux host availability" (now `/src/main/tray-service.ts`, `tray-service-windows.ts`,
  `tray-service-linux.ts`, `/src/main/open-windows.ts`); `doc/architecture/folder-structure.md` (the two `src/main` tree
  lines for `tray-availability-linux.ts` and `tray-setup.ts`); `doc/architecture/pages-architecture.md` section 11
  "Implementation" link (`tray-setup.ts` -> `tray-service.ts`).
- [ ] Manual verification (no unit tests, per project rule): on Windows, `npm start`: the tray icon shows, the tray menu and
  Quit work, with "Keep running in tray" on, closing the last window hides it, off it quits; the settings row shows. On the
  Ubuntu VM (`scripts/linux-vm/vm.ps1`; stop dev Persephone first, one at a time): with a tray host, the row shows and the last
  window hides; with the host disabled the row is hidden and closing the last window quits even when "Keep running in tray" is on.
  Change the language and confirm the tray menu text updates.

## Concerns

1. **Where the Linux "probed" fact lives (resolved).** Third slot value `"probed"` in the table plus
   `platformFeatureSupport()`. Alternatives rejected: a second table (the table and backends could disagree again) or keeping
   a runtime parameter (the thing PLT-4 removes). Renderer readers get the same static answer as today (false on Linux).
2. **Removing `desktop.closeToTray` and `trayAvailable` (resolved: remove).** Same value everywhere; `trayAvailable` has no
   reader; the IPC shape is internal (not `window.persephone`, so no `BOARD_BRIDGE_VERSION` change). Keeping them would leave a
   table id with no backend, which the epic's PLT-3 goal forbids.
3. **macOS / unsupported behaviour (resolved, tiny change).** Today the table says no tray there yet a `Tray` is created and
   a creation failure throws. After: no tray is created (the table is the truth; the unsupported-platform rule is one behaviour
   everywhere), and the close decision is exactly as before (`canQuit ? quit : hide`). Also the `process.platform !== "darwin"`
   carve-out for `doQuit` is dropped: `doQuit` is now set whenever the last window quits. Effect on macOS: `window-all-closed` in
   `main-setup.ts` still keeps the app resident there, and `doQuit` only makes `window-names.ts` skip clearing a window name
   on close. macOS is not a shipped platform (every feature is false there). Recommendation: accept; `main-setup.ts`'s own
   `window-all-closed` check is a separate rule and stays.
4. **Import cycle (resolved).** `tray-service.ts` must stay a leaf: it imports neither `open-windows.ts` nor
   `audio-capture-state.ts` (which imports `open-windows.ts`). Dependencies reach it through `TrayHost` from `main-services.ts`.
   Do not move the audio count import into the service.
5. **`setCanQuit` is now async (resolved).** The IPC handler already returns its result, and the renderer discards it. The only
   other caller, `resolveWindowClose`, uses `void`. Ordering is unchanged because the window is looked up after the wait.
6. **Tray -> Quit and `doQuit` (resolved).** `requestQuit` keeps `doQuit = true; app.quit()` in that order, in `OpenWindows`
   (which owns `doQuit`), so the tray never writes registry state directly. The `before-quit` handler in `main-setup.ts` also
   sets it; both remain.
7. **Test instances (resolved).** The probe refresh on close start is skipped (`isTestInstance()` moved into
   `refreshForClose`); `resolveWindowClose` still forces `canQuit = true` for board windows and test instances in `OpenWindows`;
   the startup `refresh()` and tray creation run in test instances as before.
8. **`desktop.tray` name for a close-to-tray gate (resolved).** The id names the backend's concern (a tray exists and can host
   the app). The renderer fallback and the doc comment on `TrayService.closeToTrayAvailable()` state that close-to-tray needs
   a reachable tray.
9. **US-2383 ordering (resolved).** This task needs `selectPlatformBackend` and edits one condition in it (step 1). If
   US-2383 is not merged yet, do it first. No other task touches these files except US-2389 (ESLint `isLinux` rule), which
   allowlists whatever remains; `open-windows.ts` and `tray-service*.ts` will hold no `isLinux` uses.

## Acceptance criteria

- [ ] `src/main/tray-service.ts` owns the `Tray`, the menu/tooltip, the backend and `closeToTrayAvailable()` /
  `resolveLastWindowClose(canQuit)` / `refreshForClose()`; `tray-setup.ts` and `tray-availability-linux.ts` no longer exist.
- [ ] The backend is chosen with `selectPlatformBackend("desktop.tray", { win32, linux })`; the Windows backend is static, the
  Linux backend is the existing probe; a darwin or unsupported run selects the unsupported backend and never calls it.
- [ ] `getPlatformFeature(id)` takes one argument; `PlatformFeatureRuntimeAvailability` and id `desktop.closeToTray` are gone;
  the table row says `linux: "probed"`.
- [ ] `open-windows.ts` has no `isLinux`, `process.platform` or `getPlatformFeature` use and no tray state; its tray calls are
  `trayService.refreshForClose()` and `trayService.resolveLastWindowClose(...)`.
- [ ] `existingPlatformChecks` no longer lists `src/main/open-windows.ts`; `npm run lint` and `npm run typecheck` pass.
- [ ] `getTrayAvailability` returns `{ closeToTrayAvailable }`, `true` on Windows without renderer help; `WindowBehaviorSection`
  reads it directly and its fallback passes no runtime data.
- [ ] Close decision unchanged: Windows hides/quits by the setting; Linux with a host hides/quits by the setting; Linux without
  a host always quits (and waits for a pending probe first); tray Quit still sets `doQuit` and quits; the 2-second force close
  and test-instance behaviour are untouched; the tray menu, tooltip and audio-capture suffix are unchanged.
- [ ] Manual checks in step 7 done on Windows and on the Ubuntu VM.

## Files changed

| File | Change |
|---|---|
| `src/main/tray-service.ts` | New: `TrayBackend`, `TrayHost`, `TrayService`, `trayService` |
| `src/main/tray-service-windows.ts` | New: static `WindowsTrayBackend` |
| `src/main/tray-service-linux.ts` | Moved from `tray-availability-linux.ts`; `LinuxTrayBackend` implements `TrayBackend` |
| `src/main/tray-setup.ts` | Deleted (content moved to `tray-service.ts`) |
| `src/main/tray-availability-linux.ts` | Deleted (moved) |
| `src/main/open-windows.ts` | Tray state and platform checks removed; `requestQuit`; async `setCanQuit`; `refreshTrayForClose` |
| `src/main/main-services.ts` | Starts `trayService` with a `TrayHost` |
| `src/main/i18n-locale.ts` | `trayService.rebuildMenu()` |
| `src/shared/platform-features.ts` | `"probed"` slot, `platformFeatureSupport`, one-argument `getPlatformFeature`, one tray id |
| `src/shared/platform-backend.ts` | Selection treats `"probed"` as present (one condition; file from US-2383) |
| `src/ipc/contracts/window.ts` | `TrayAvailabilitySnapshot` has only `closeToTrayAvailable` |
| `src/ipc/main/window-handlers.ts` | `getTrayAvailability` answers from `trayService` |
| `src/renderer/editors/settings/sections/WindowBehaviorSection.ts` | Fallback reads `desktop.tray` |
| `eslint.config.mjs` | Remove the `open-windows.ts` allowlist entry |
| `doc/architecture/key-files.md`, `folder-structure.md`, `pages-architecture.md` | Tray file names (at `/document`) |

## Files that need no change

- `src/main/open-window.ts` (`onCloseStart`, `quitTimeout` 2-second force close, `close` handler): unchanged by design.
- `src/main/main-setup.ts` (`before-quit` sets `doQuit`; `window-all-closed` darwin rule): separate rules, untouched.
- `src/main/window-names.ts` (reads `doQuit` through its `owner` type), `src/main/audio-capture-state.ts`,
  `src/main/application-profile.ts`, `src/main/utils.ts`, `src/main/test-mode/instance-options.ts`.
- `src/renderer/api/window.ts` (`signalReadyToQuit`) and the renderer `window.close-to-tray` setting plumbing.
- All other `getPlatformFeature(id)` callers (all pass one argument already); `src/shared/platform.ts`.
- `assets/guides/desktop-integration.md` ("Tray and closing the window" describes the unchanged behaviour); no translations
  (no catalog messages change); no `window.persephone` / `BOARD_BRIDGE_VERSION` change.
