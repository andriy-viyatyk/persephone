# US-2383: Backend selection and one unavailable-reason rule

**Epic:** [EPIC-246: Per-concern platform backends](../../epics/EPIC-246.md)
**Findings:** PLT-1, PLT-3 (area report [07](../../reviews/refactoring-2026-12/07-platform-shell.md), review §3.7)
**Status:** Planned

## Goal

Add the one helper that ties a platform backend to the feature table (`selectPlatformBackend`) and the one rule for
"why is this feature unavailable" (`featureUnavailableReason`), then use them: replace every copied
`"reason" in feature` lookup, make settings sections, quick-settings entries and creatable items declare the feature
they need (`requiresFeature`), and convert `clip-service.ts` to the new backend shape as the first and reference
backend.

## Background

Verified in the code (search by symbol; line numbers drift):

- `src/shared/platform-features.ts` owns `PlatformFeatureId`, the `featureAvailability` table
  (`Record<PlatformFeatureId, Record<PlatformSlot, boolean>>`), `getPlatformFeature(id, runtimeAvailability?)` and
  `translatedUnavailableReason(feature)`. An unavailable result is
  `{ available: false; reason: string /* English */; reasonMessage: PlatformReasonMessage }`.
- `src/shared/platform.ts` exports `SupportedPlatform = "win32" | "linux" | "darwin"`, `supportedPlatform`
  (`undefined` for any other Node platform), `platform`, `isWindows`, `isLinux`, `isMac`. The file is loaded directly by
  Node with type stripping: it must stay import-light (this task does not edit it).
- `src/shared/coded-error.ts`: `codedError(code, message = code)` returns a plain `Error` with an own enumerable
  `code`. `"unsupported-platform"` already exists as a coded-error code (`src/main/terminal-startup-command.ts`, listed
  in the board bridge guides). It is **not** in `CAPABILITY_ERROR_CODES`
  (`src/shared/capability-constants.ts`); that list only constrains capability invocations (audio-service uses
  `"no-handler"` for its own unavailable cases and keeps doing so). Backend throws are not capability errors, so the
  code fits and nothing in `capability-constants.ts` changes.
- `src/main/clip-service.ts` is the only existing backend shape: `readClipboardFiles()` / `writeClipboardFiles()` with
  `if (isLinux) ... if (isWindows) ... return EMPTY / false`. The slot files export
  `readWindowsClipboardFiles` / `writeWindowsClipboardFiles` and `readLinuxClipboardFiles` /
  `writeLinuxClipboardFiles`; only `clip-service.ts` imports them. The feature `clipboard.files` is `win32: true`,
  `linux: true`, `darwin: false`, `unsupported: false`, so on every platform Persephone supports the backend exists; the
  unsupported path is reachable only on macOS or an unknown Node platform.
- The duplicated lookup idiom (`"reason" in x ? x.reason : ""` and the `"reasonMessage" in x` variant) exists at:
  `src/shared/platform-capabilities.ts` (2), `src/renderer/editors/settings/settings-catalog.ts` (1),
  `src/renderer/api/settings-schema.ts` (2), `src/main/mcp/manifest.ts` (1), `src/main/audio-service.ts` (2),
  `src/renderer/audio/CaptureSourcePool.ts` (1),
  `src/renderer/editors/monaco/contributions/transcript/TranscriptToolbarContributionView.ts` (1, translated),
  `src/renderer/editors/settings/sections/MicrophoneAudioSection.ts` (1, translated),
  `src/renderer/scripting/ai-vision/namespaces/clipboard.ts` (1). Nine files, twelve sites; no others (grep
  `"reason" in`, `"reasonMessage" in`).
- Other readers use the discriminated union (`availability.available === false` then `availability.reason`):
  `clipboard-handlers.ts`, `mneme-service.ts`, `test-mode/controller.ts`, `test-mode/desktop-placement.ts`,
  `main/mcp/ai-vision/main-root.ts`, `board-shortcut.ts`, ai-vision `boards.ts` / `shell.ts`. That is the type-safe
  narrowing, not the copied idiom; they stay (see "Files that need no change").
- String-id feature matches: `getAvailableSettingsCatalog()` in `settings-catalog.ts`
  (`catalog.id === "default-browser"`, `catalog.id === "clipboard"`); `HeaderQuickSettingsPopover.ts` `onMount`
  (`entry.key === "mneme.enabled" ? ... : entry.key !== "clipboard.enabled" || ...`); `getCreatableItems()` in
  `src/renderer/api/creatable-items.ts` (`item.id !== "clipboard" || ...`). `getAvailableSettingsCatalog` is also the
  source for the agent `settings` namespace (`ai-vision/namespaces/settings.ts`), so a section hidden by the field is
  hidden there too, exactly as today.
- Feature ids with no reader in `src` (outside the table): `desktop.fileAssociations`, `media.vlcAutoDetect`,
  `clipboard.files`, `speech.windowsVoiceTyping`. **`desktop.tray` is read**: `src/main/open-windows.ts` calls
  `getPlatformFeature("desktop.tray", { "desktop.tray": ... })` (it was wired by US-2320), so the review's "five unused"
  is now four. No script, test or guide reads any of the four (grep over `.ts`, `.mjs`, `.json`, `.md`); the only
  mentions are the table, review/epic documents and a doc note that voice typing "stays not offered".

### Owners and reused helpers (guardrail 4)

| New rule | Owner module | Reuses |
|---|---|---|
| Pick the backend for this platform, refuse a table/backend mismatch, one unsupported behaviour | `src/shared/platform-backend.ts` (`selectPlatformBackend`) | `getPlatformFeature`, `supportedPlatform` / `SupportedPlatform` (`platform.ts`), `codedError` (`coded-error.ts`) |
| English reason for an unavailable feature | `src/shared/platform-features.ts` (`featureUnavailableReason`) | `getPlatformFeature` (the existing `reason` text) |
| Translated reason at the UI edge | `src/shared/platform-features.ts` (`translatedFeatureUnavailableReason`) | existing `reasonMessage` + `t()` (becomes the only caller of the old function) |
| "Does this entry's required feature exist here" | `src/shared/platform-features.ts` (`isFeatureRequirementMet`) | `getPlatformFeature` |
| File clipboard backend interface | `src/main/clip-service.ts` (`ClipboardFilesBackend`) | existing slot-file logic, unchanged |

## Implementation plan

### 1. `src/shared/platform-features.ts`: remove two dead ids, add the reason and requirement helpers

- [ ] Delete `"desktop.fileAssociations"` and `"speech.windowsVoiceTyping"` from the `PlatformFeatureId` union and from
  the `featureAvailability` table (two rows). Reason: no reader and no backend; the table must describe implemented
  features only (`overview.md`: "This matrix describes implemented availability"). Windows file-association
  registration is part of default-browser registration (`desktop.defaultBrowser`, US-2384) and voice typing is the
  platform-neutral transcript feature. Keep `media.vlcAutoDetect` (wired by US-2385) and `desktop.tray` (US-2386).
  Keep `clipboard.files` (wired in step 7).
- [ ] Make `translatedUnavailableReason` module-private (no `export`); after step 4 it has no other caller.
- [ ] Append after `getPlatformFeature`:

```ts
/** English reason a feature is unavailable on this platform, or undefined when it is available.
 *  For MCP, agents, logs and thrown errors. UI surfaces use `translatedFeatureUnavailableReason`. */
export function featureUnavailableReason(id: PlatformFeatureId): string | undefined {
    const feature = getPlatformFeature(id);
    return feature.available ? undefined : feature.reason;
}

/** The same reason in the active UI language, or undefined when the feature is available. */
export function translatedFeatureUnavailableReason(id: PlatformFeatureId): string | undefined {
    const feature = getPlatformFeature(id);
    return feature.available ? undefined : translatedUnavailableReason(feature);
}

/** True when an entry declares no required feature or the declared one is available here.
 *  The one filter behind `requiresFeature` on settings sections, quick-settings entries and creatable items. */
export function isFeatureRequirementMet(id: PlatformFeatureId | undefined): boolean {
    return id === undefined || getPlatformFeature(id).available;
}
```

  Neither function takes `runtimeAvailability`. The tray ids' runtime parameter stays with US-2386; both helpers answer
  from the static table, which is what every current `"reason" in` site does (none of them passes a runtime argument).

### 2. New `src/shared/platform-backend.ts`

- [ ] Create the file (shared; imports only `./platform`, `./platform-features`, `./coded-error`):

```ts
import { codedError } from "./coded-error";
import { platform, supportedPlatform, type SupportedPlatform } from "./platform";
import { featureUnavailableReason, getPlatformFeature, type PlatformFeatureId } from "./platform-features";

export type PlatformBackendSlots<T> = Partial<Record<SupportedPlatform, () => T>>;

// Property reads that must not look like backend methods: `await backend` and `JSON.stringify(backend)` probe these.
const NON_METHOD_PROPERTIES: ReadonlySet<string | symbol> = new Set(["then", "toJSON"]);

/**
 * The backend for this platform, chosen by the feature table. Backend interfaces are methods only: no data
 * members, and no member named `then` or `toJSON`.
 * - feature available and the slot exists: the slot's factory runs once, now;
 * - feature unavailable: the unsupported backend, whose every method throws
 *   `codedError("unsupported-platform", <English reason>)`;
 * - feature available but no slot: throws, because the table and the backends disagree.
 */
export function selectPlatformBackend<T extends object>(
    featureId: PlatformFeatureId,
    slots: PlatformBackendSlots<T>,
): T {
    if (!getPlatformFeature(featureId).available) return createUnsupportedBackend<T>(featureId);
    const factory = supportedPlatform === undefined ? undefined : slots[supportedPlatform];
    if (!factory) {
        throw new Error(`Platform feature "${featureId}" is available on ${platform} but has no backend for it.`);
    }
    return factory();
}

function createUnsupportedBackend<T extends object>(featureId: PlatformFeatureId): T {
    const target = {};
    return new Proxy(target, {
        get(object, property, receiver) {
            if (typeof property === "symbol" || NON_METHOD_PROPERTIES.has(property) || property in object) {
                return Reflect.get(object, property, receiver);
            }
            return () => { throw codedError("unsupported-platform", featureUnavailableReason(featureId)); };
        },
    }) as T;
}
```

  Decisions embedded above (see Concerns for the reasoning): the factory runs eagerly inside `selectPlatformBackend`;
  the unsupported methods throw synchronously; `then` / `toJSON` / symbols / `Object.prototype` members pass through to
  the plain target so the proxy is never a thenable and `String(backend)` does not throw.
- [ ] The reason is read at call time (inside the thrown function), not at selection, so selection cost is one table
  lookup and the message always matches the table.
- [ ] No unit test (project rule). Verify by hand in `execute_script`-free fashion: `npm run typecheck`, `npm run lint`,
  and the temporary-edit check in Acceptance criteria.

### 3. Replace every `"reason" in` site (English edges)

Each `before → after` also drops the `getPlatformFeature` import when the file has no other use (verified by grep: noted per file).

- [ ] `src/main/audio-service.ts` (lines ~312-319, inside the capture argument validation). Import
  `featureUnavailableReason` instead of `getPlatformFeature` (no other use in the file).

```ts
// before
const captureFeature = getPlatformFeature("audio.computerCapture");
if (argument.source === "computer" && !captureFeature.available) {
    throw codedError("no-handler", "reason" in captureFeature ? captureFeature.reason : "");
}
const cancellationFeature = getPlatformFeature("audio.computerCancellation");
if (argument.cancelComputerAudio === true && !cancellationFeature.available) {
    throw codedError("no-handler", "reason" in cancellationFeature ? cancellationFeature.reason : "");
}
// after
const captureReason = featureUnavailableReason("audio.computerCapture");
if (argument.source === "computer" && captureReason !== undefined) throw codedError("no-handler", captureReason);
const cancellationReason = featureUnavailableReason("audio.computerCancellation");
if (argument.cancelComputerAudio === true && cancellationReason !== undefined) {
    throw codedError("no-handler", cancellationReason);
}
```

  The code stays `"no-handler"`: it is a capability invocation and `no-handler` is in `CAPABILITY_ERROR_CODES`.
- [ ] `src/renderer/audio/CaptureSourcePool.ts` (~206-207). Import `featureUnavailableReason` instead of
  `getPlatformFeature` (no other use).

```ts
// before
const feature = getPlatformFeature("audio.computerCapture");
if (!feature.available) throw new Error("reason" in feature ? feature.reason : "Computer audio capture is unavailable.");
// after
const unavailableReason = featureUnavailableReason("audio.computerCapture");
if (unavailableReason !== undefined) throw new Error(unavailableReason);
```

  The dropped fallback sentence was dead: an unavailable result always carries `reason`.
- [ ] `src/main/mcp/manifest.ts` (`clipboardHistoryAvailability` constant and the `SERVER_INSTRUCTIONS` line). Import
  `featureUnavailableReason` instead of `getPlatformFeature` (no other use).

```ts
// before
const clipboardHistoryAvailability = getPlatformFeature("clipboard.history");
...
clipboardHistoryAvailability.available
    ? "- Clipboard history: `clipboard`, present only when ..."
    : `- Clipboard history is unavailable: ${"reason" in clipboardHistoryAvailability ? clipboardHistoryAvailability.reason : ""}`,
// after
const clipboardHistoryUnavailableReason = featureUnavailableReason("clipboard.history");
...
clipboardHistoryUnavailableReason === undefined
    ? "- Clipboard history: `clipboard`, present only when ..."
    : `- Clipboard history is unavailable: ${clipboardHistoryUnavailableReason}`,
```
- [ ] `src/renderer/scripting/ai-vision/namespaces/clipboard.ts` (`restricted` in the `aiVision` getter). Import
  `featureUnavailableReason` instead of `getPlatformFeature` (no other use).

```ts
// before
restricted: () => {
    const availability = getPlatformFeature("clipboard.history");
    return "reason" in availability ? availability.reason : undefined;
},
// after
restricted: () => featureUnavailableReason("clipboard.history"),
```
- [ ] `src/shared/platform-capabilities.ts` (top of file). Import `featureUnavailableReason` instead of
  `getPlatformFeature` (no other use).

```ts
// before
const computerCaptureFeature = getPlatformFeature("audio.computerCapture");
const computerCancellationFeature = getPlatformFeature("audio.computerCancellation");
const computerCaptureAvailability = computerCaptureFeature.available ? "Computer audio capture is available on this platform." : "reason" in computerCaptureFeature ? computerCaptureFeature.reason : "";
const computerCancellationAvailability = computerCancellationFeature.available ? "Computer-audio cancellation is available on this platform." : "reason" in computerCancellationFeature ? computerCancellationFeature.reason : "";
// after
const computerCaptureAvailability = featureUnavailableReason("audio.computerCapture")
    ?? "Computer audio capture is available on this platform.";
const computerCancellationAvailability = featureUnavailableReason("audio.computerCancellation")
    ?? "Computer-audio cancellation is available on this platform.";
```
- [ ] `src/renderer/api/settings-schema.ts` (top constants). Replace the import with `featureUnavailableReason` (no
  other use of `getPlatformFeature` in the file; `isLinux` import is untouched).

```ts
// before
const clipboardHistoryAvailability = getPlatformFeature("clipboard.history");
const clipboardHistoryAvailabilityDescription = "reason" in clipboardHistoryAvailability
    ? clipboardHistoryAvailability.reason
    : "available on this platform";
const computerCancellationAvailability = getPlatformFeature("audio.computerCancellation");
const computerCancellationAvailabilityDescription = computerCancellationAvailability.available
    ? "Computer-audio cancellation is available on this platform."
    : "reason" in computerCancellationAvailability ? computerCancellationAvailability.reason : "";
// after
const clipboardHistoryAvailabilityDescription = featureUnavailableReason("clipboard.history")
    ?? "available on this platform";
const computerCancellationAvailabilityDescription = featureUnavailableReason("audio.computerCancellation")
    ?? "Computer-audio cancellation is available on this platform.";
```
- [ ] `src/renderer/editors/settings/settings-catalog.ts` (top constants only; the section filter is step 5). Keep the
  `getPlatformFeature` import (still used for the `browser.windowsSso` row, which US-2384/2385 or the row work leaves
  alone) and add `featureUnavailableReason`.

```ts
// before
const computerCancellationFeature = getPlatformFeature("audio.computerCancellation");
const computerCancellationDescription = computerCancellationFeature.available
    ? "Computer-audio cancellation is available on this platform."
    : "reason" in computerCancellationFeature ? computerCancellationFeature.reason : "";
// after
const computerCancellationDescription = featureUnavailableReason("audio.computerCancellation")
    ?? "Computer-audio cancellation is available on this platform.";
```

  The "available" sentences stay at their sites: they are three short strings in three different surfaces (capability
  summary, settings comment, settings catalog) and importing `platform-capabilities.ts` (board-declaration imports)
  into the settings modules would add weight for a string. The rule being deduplicated is the unavailable lookup.

### 4. Replace the two translated sites (UI edge; BUG-15 stays fixed)

- [ ] `TranscriptToolbarContributionView.ts` (constructor, ~35-41). Import `translatedFeatureUnavailableReason`
  instead of `getPlatformFeature, translatedUnavailableReason` (no other use of either).

```ts
// before
const computerCapture = getPlatformFeature("audio.computerCapture");
const unavailableLabel = (label: string): string => "reasonMessage" in computerCapture
    ? t("transcript.unavailableMode", { label, reason: translatedUnavailableReason(computerCapture) })
    : label;
this.items = [
    { id: "transcript-mode-both", label: unavailableLabel(t("transcript.both")), onClick: ..., disabled: !computerCapture.available },
    { id: "transcript-mode-computer-audio", label: unavailableLabel(t("transcript.computerAudio")), onClick: ..., disabled: !computerCapture.available },
// after
const captureReason = translatedFeatureUnavailableReason("audio.computerCapture");
const unavailableLabel = (label: string): string => captureReason === undefined
    ? label
    : t("transcript.unavailableMode", { label, reason: captureReason });
this.items = [
    { id: "transcript-mode-both", label: unavailableLabel(t("transcript.both")), onClick: ..., disabled: captureReason !== undefined },
    { id: "transcript-mode-computer-audio", label: unavailableLabel(t("transcript.computerAudio")), onClick: ..., disabled: captureReason !== undefined },
```
- [ ] `MicrophoneAudioSection.ts` (`onMount`, ~48-52). Same import swap.

```ts
// before
const cancellation = getPlatformFeature("audio.computerCancellation");
if ("reasonMessage" in cancellation) {
    const reason = translatedUnavailableReason(cancellation);
    this.root.append(panel({ paddingBottom: "md" }, text(t("settings.microphoneCancellationUnavailable", { reason }), { color: "light", size: "xs" })));
}
// after
const cancellationReason = translatedFeatureUnavailableReason("audio.computerCancellation");
if (cancellationReason !== undefined) {
    this.root.append(panel({ paddingBottom: "md" }, text(t("settings.microphoneCancellationUnavailable", { reason: cancellationReason }), { color: "light", size: "xs" })));
}
```
- [ ] Run `grep -rn '"reason" in\|"reasonMessage" in' src` and `grep -rn translatedUnavailableReason src`: the first returns nothing, the
  second only `platform-features.ts`.

### 5. `requiresFeature` on settings sections, quick-settings entries and creatable items

- [ ] `src/renderer/editors/settings/settings-catalog.ts`:
  - Add the import `import type { PlatformFeatureId } ...` and `isFeatureRequirementMet` to the existing
    `../../../shared/platform-features` import.
  - Add to `SettingsCatalogSection`:

```ts
    /** The platform feature this section needs; the section is hidden (UI and agent `settings`) when it is unavailable. */
    readonly requiresFeature?: PlatformFeatureId;
```
  - Declare it on the two sections: `id: "clipboard"` gets `requiresFeature: "clipboard.history",`; `id: "default-browser"`
    gets `requiresFeature: "desktop.defaultBrowser",` (place it after `where`).
  - Replace the filter:

```ts
// before
export function getAvailableSettingsCatalog(): readonly SettingsCatalogSection[] {
    return SETTINGS_CATALOG.filter((catalog) => {
        if (catalog.id === "default-browser") return getPlatformFeature("desktop.defaultBrowser").available;
        if (catalog.id === "clipboard") return getPlatformFeature("clipboard.history").available;
        return true;
    });
}
// after
export function getAvailableSettingsCatalog(): readonly SettingsCatalogSection[] {
    return SETTINGS_CATALOG.filter((catalog) => isFeatureRequirementMet(catalog.requiresFeature));
}
```
  - Do **not** touch the `isLinux` ternaries in this file (header helpKey, terminal, default-browser description, vlc, tor) or the
    `browser.windowsSso` row: US-2384 and US-2385 own them. The `requiresFeature` edits above touch only the interface, the two
    section objects, the filter and imports, so those later edits merge without overlap.
- [ ] `src/renderer/ui/app/HeaderQuickSettingsPopover.ts`:
  - Import `isFeatureRequirementMet, type PlatformFeatureId` (keep `getPlatformFeature` for the snip row).
  - Add `requiresFeature?: PlatformFeatureId;` to `QuickServiceEntry` and declare it:

```ts
// before
{ key: "mneme.enabled", labelKey: "shell.mneme", icon: "memory", iconColor: MEMORY_ICON_COLOR },
{ key: "clipboard.enabled", labelKey: "shell.clipboardListener", icon: "paste" },
// after
{ key: "mneme.enabled", labelKey: "shell.mneme", icon: "memory", iconColor: MEMORY_ICON_COLOR, requiresFeature: "memory.mnemeSidecar" },
{ key: "clipboard.enabled", labelKey: "shell.clipboardListener", icon: "paste", requiresFeature: "clipboard.history" },
```
  - Replace the filter in `onMount`:

```ts
// before
const visibleServices = QUICK_SERVICE_ENTRIES.filter((entry) =>
    entry.key === "mneme.enabled"
        ? getPlatformFeature("memory.mnemeSidecar").available
        : entry.key !== "clipboard.enabled" || getPlatformFeature("clipboard.history").available);
// after
const visibleServices = QUICK_SERVICE_ENTRIES.filter((entry) => isFeatureRequirementMet(entry.requiresFeature));
```
  - `quickServiceLabel` (which distinguishes English `mcp`/`mneme` labels from translated ones by key) is a different
    rule and stays untouched.
- [ ] `src/renderer/api/creatable-items.ts`:
  - Replace `import { getPlatformFeature } ...` with `import { isFeatureRequirementMet, type PlatformFeatureId } ...`
    (`getPlatformFeature` has no other use in the file).
  - Add to `CreatableItem`: `/** The platform feature this item needs; the item is not offered when it is unavailable. */ requiresFeature?: PlatformFeatureId;`
  - Add `requiresFeature: "clipboard.history",` to the static item `id: "clipboard"`.
  - Filter:

```ts
// before
...staticItems.filter((item) => item.id !== "clipboard" || getPlatformFeature("clipboard.history").available),
// after
...staticItems.filter((item) => isFeatureRequirementMet(item.requiresFeature)),
```
  - `getDisabledBundledBoardItems()` and the board/profile items have no `requiresFeature` (always met); no change there.

### 6. Re-point nothing else to the table

- [ ] Leave the 30-odd `getPlatformFeature(id).available` readers as they are: they are the table read the epic wants,
  not a copied rule. Only the idioms in steps 3-5 are replaced.

### 7. Convert `src/main/clip-service.ts` to the backend helper (`clipboard.files`)

- [ ] `src/main/clip-service.ts` becomes the owner of the interface and the selection:

```ts
// before
import type { ClipboardFileList } from "../ipc/clipboard-ipc";
import { isLinux, isWindows } from "../shared/platform";
import { readWindowsClipboardFiles, writeWindowsClipboardFiles } from "./clip-service-windows";
import { readLinuxClipboardFiles, writeLinuxClipboardFiles } from "./clip-service-linux";

const EMPTY: ClipboardFileList = { paths: [], dropEffect: "none" };

export function readClipboardFiles(): Promise<ClipboardFileList> {
    if (isLinux) return readLinuxClipboardFiles();
    if (isWindows) return readWindowsClipboardFiles();
    return Promise.resolve(EMPTY);
}
export function writeClipboardFiles(paths: string[], cut: boolean): Promise<boolean> { ...same shape... }

// after
import type { ClipboardFileList } from "../ipc/clipboard-ipc";
import { selectPlatformBackend } from "../shared/platform-backend";
import { createLinuxClipboardFilesBackend } from "./clip-service-linux";
import { createWindowsClipboardFilesBackend } from "./clip-service-windows";

/** The OS file clipboard (CF_HDROP on Windows, `text/uri-list` plus the GNOME cut convention on Linux). */
export interface ClipboardFilesBackend {
    readFiles(): Promise<ClipboardFileList>;
    writeFiles(paths: string[], cut: boolean): Promise<boolean>;
}

const backend = selectPlatformBackend<ClipboardFilesBackend>("clipboard.files", {
    win32: createWindowsClipboardFilesBackend,
    linux: createLinuxClipboardFilesBackend,
});

/** Read file clipboard data. On an unsupported platform this rejects with `unsupported-platform`;
 *  callers that need a quiet answer ask the `clipboard.files` feature first. */
export async function readClipboardFiles(): Promise<ClipboardFileList> {
    return backend.readFiles();
}

/** Write file clipboard data; same unsupported behaviour as `readClipboardFiles`. */
export async function writeClipboardFiles(paths: string[], cut: boolean): Promise<boolean> {
    return backend.writeFiles(paths, cut);
}
```

  The wrappers are `async` so the unsupported backend's synchronous throw reaches every caller as a rejection.
  The exported function names and signatures are unchanged.
- [ ] `src/main/clip-service-windows.ts`: add `import type { ClipboardFilesBackend } from "./clip-service";`; make
  `readWindowsClipboardFiles` / `writeWindowsClipboardFiles` module-private (drop `export`; bodies unchanged); append

```ts
export function createWindowsClipboardFilesBackend(): ClipboardFilesBackend {
    return { readFiles: readWindowsClipboardFiles, writeFiles: writeWindowsClipboardFiles };
}
```
- [ ] `src/main/clip-service-linux.ts`: same: `import type`, drop `export` from `readLinuxClipboardFiles` /
  `writeLinuxClipboardFiles`, append `createLinuxClipboardFilesBackend()`.
  The `import type` from the owner is erased at compile time, so there is no runtime import cycle (the owner imports
  the slots, the slots import only the owner's type). This is the pattern every later backend task copies.
- [ ] `src/ipc/main/clipboard-handlers.ts`: the IPC edge keeps today's quiet unsupported answers by asking the table
  first (this is the only caller whose behaviour on macOS/unknown platforms would otherwise change):

```ts
// before
clipboardReadFilePaths: async () => readClipboardFiles(),
clipboardWriteFilePaths: async (_event: IpcMainEvent, paths: string[], cut: boolean) =>
    writeClipboardFiles(paths, cut),
// after
clipboardReadFilePaths: async (): Promise<ClipboardFileList> =>
    isClipboardFilesAvailable() ? readClipboardFiles() : { paths: [], dropEffect: "none" },
clipboardWriteFilePaths: async (_event: IpcMainEvent, paths: string[], cut: boolean) =>
    isClipboardFilesAvailable() ? writeClipboardFiles(paths, cut) : false,
```

  with, above `initClipboardHandlers`: `import type { ClipboardFileList } from "../clipboard-ipc";` and
  `const isClipboardFilesAvailable = (): boolean => getPlatformFeature("clipboard.files").available;`
  (`getPlatformFeature` is already imported there for `screen.snip`).
- [ ] Callers verified; none else changes:
  - Renderer `os-clipboard.ts` and `tree-clipboard.ts` call `api.clipboardReadFilePaths` / `clipboardWriteFilePaths`
    through the IPC handlers above; they keep receiving an empty list / `false` on an unsupported platform.
  - `src/main/clipboard-service.ts` `copyClipboardItem` calls `writeClipboardFiles(...)` inside its own
    `try { ... } catch { log; return false }`. Clipboard history (`clipboard.history`) is Windows-only, so the path is
    unreachable where `clipboard.files` is unavailable; if it were reached, the rejection is caught and logged and the
    result stays `false`, as before.

### 8. Verify

- [ ] `npm run typecheck` and `npm run lint` pass (no new `isLinux` / `isWindows` import; `clip-service.ts` loses its two).
- [ ] Temporary hand check (revert afterwards, not committed): in `clip-service.ts` temporarily remove the `linux:` slot
  and run on Linux/VM, or in `platform-features.ts` temporarily set `"clipboard.files"` `win32: false`; confirm load-time
  throw (missing slot) in the first case and a rejected `unsupported-platform` with the English reason in the second,
  and that `await selectPlatformBackend(...)`-style use does not hang.
- [ ] Windows: copy files in Explorer, paste in a Persephone tree (reads CF_HDROP); copy in the tree, paste in Explorer.
  Settings window still lists Clipboard and Default Browser sections; header quick-settings still lists the MCP, Mneme
  and Clipboard switches; the "+" creatable menu still lists Clipboard.
- [ ] On the Ubuntu VM (one check at a time, per the memory-pressure rule): Clipboard section, Clipboard creatable item and
  clipboard quick switch stay hidden; Mneme quick switch stays; Default Browser section present; tree copy/paste of files works.

## Concerns

1. **Eager or lazy factory? Eager, at selection.** Selection must fail at module load when the table and the backends
   disagree (the epic calls it "a programming error found at module load"); a lazy factory would defer that to the first
   use, possibly on a user's machine. Factories are cheap (they return an object of functions); the platform modules
   themselves are already statically imported today. The `() => T` slot type is still useful: only the current
   platform's backend object is constructed, and a backend that needs setup (a probe, a path lookup) does it in its
   factory. A backend that needs deferred work does it inside its methods.
2. **Sync throw or rejected promise from the unsupported methods?** Sync throw. The Proxy cannot know whether a method
   returns a promise, and the epic specifies "throws". Owners with promise-returning backends wrap them in an `async`
   function (as `clip-service.ts` does) so callers see a rejection; sync owners throw directly.
3. **Is `await backend` safe?** Only because the Proxy returns `undefined` for `then`. Any function-valued `then`
   would make the backend a thenable and `await selectPlatformBackend(...)` or `return backend` from an async function
   would hang or invoke the throwing method. `toJSON` and symbols (`Symbol.toPrimitive`, `util.inspect.custom`,
   `Symbol.toStringTag`) are passed through for the same reason (logging, `JSON.stringify`, `console.log`), and
   `Object.prototype` members (`toString`, `constructor`, `hasOwnProperty`) are real. The rule "interfaces are methods
   only, never a member called `then` or `toJSON`" is documented on `selectPlatformBackend`.
4. **TypeScript:** the Proxy target is `{}` cast to `T`; interface method types are not checked against the proxy (it
   answers every name). The real backend is type-checked where it is built (`createWindowsClipboardFilesBackend(): ClipboardFilesBackend`),
   which is the safety that matters. `T extends object` excludes primitives and accepts any interface.
5. **Does `"unsupported-platform"` fit `codedError`?** Yes. `codedError<C extends string>` takes any string code; the
   code is already used for an unsupported platform (`terminal-startup-command.ts`) and documented for boards. It is
   deliberately not added to `CAPABILITY_ERROR_CODES`: backend throws are not capability invocation errors.
6. **Who handles the unsupported case for `clipboard.files` callers?** The IPC edge asks the table first and returns the
   old empty list / `false` (step 7). Behaviour is unchanged on every platform the app runs on. No other caller needs it.
7. **Static table vs runtime availability.** `selectPlatformBackend` and `featureUnavailableReason` use the static table
   only. Tray (`desktop.tray`, `desktop.closeToTray`) is the only feature with a runtime probe; US-2386 decides whether
   its backend selection needs a runtime-aware variant. This task adds no runtime parameter and breaks no call.
8. **The four unused ids.** `desktop.fileAssociations` and `speech.windowsVoiceTyping`: delete (no reader, no backend,
   no planned feature; `win32`-only rows describing nothing implemented). `clipboard.files`: wired here.
   `media.vlcAutoDetect`: left for US-2385, which wires the VLC lookup backend and then has a reader.
   `desktop.tray`: not unused (read in `open-windows.ts`); US-2386 owns it.
9. **Narrowed `.reason` reads stay.** Sites such as `clipboard-handlers.ts` (`availability.available === false` then
   `availability.reason`) are type-safe narrowing, not the copied lookup; converting them is churn and several of them
   (`board-shortcut.ts`) are edited by US-2384. US-2389 (the ESLint rule) does not target them.
10. **Settings rows keyed by platform** (`browser.windowsSso` row, `isLinux` help text and descriptions in
    `settings-catalog.ts`, `DefaultBrowserSection`, `TerminalSection`) are not `requiresFeature` material (the field is
    section-level) and belong to US-2384 / US-2385's per-section descriptors.
11. **No `window.persephone` change**, so no `BOARD_BRIDGE_VERSION` bump. Settings keys and stored values are untouched. MCP
    `$help`, the server instructions and settings comments keep their exact English wording.

## Acceptance criteria

- `src/shared/platform-backend.ts` exports `selectPlatformBackend` and `PlatformBackendSlots`; an available feature
  with a slot returns the slot's backend, an unavailable one returns a backend whose methods throw
  `codedError("unsupported-platform", <English reason>)`, an available feature without a slot throws at selection.
  `await`ing or `JSON.stringify`ing the unsupported backend neither hangs nor throws.
- `featureUnavailableReason(id)` and `translatedFeatureUnavailableReason(id)` exist beside `getPlatformFeature`;
  `grep -rn '"reason" in\|"reasonMessage" in' src` finds nothing; `translatedUnavailableReason` is private.
- The two translated sites render the translated reason; MCP, server instructions, settings comments, audio errors
  and `restricted` text keep English (BUG-15 stays fixed); the English text is byte-identical to before.
- `requiresFeature` exists on `SettingsCatalogSection`, `QuickServiceEntry` and `CreatableItem`, declared on the
  clipboard and default-browser sections, the mneme and clipboard quick entries and the clipboard creatable item; the
  string-id matches (`catalog.id ===`, `entry.key === "mneme.enabled"`, `item.id !== "clipboard"`) are gone and the
  three filters call `isFeatureRequirementMet`. Visible sections, quick switches and "+" items are the same as before
  on Windows and Linux.
- `desktop.fileAssociations` and `speech.windowsVoiceTyping` are removed from the id union and table.
- `clip-service.ts` declares `ClipboardFilesBackend`, selects with `selectPlatformBackend("clipboard.files", ...)`,
  no longer imports `isLinux` / `isWindows`; the slot files export factories; clipboard file copy and paste work on
  Windows and Linux; the IPC handlers still answer an empty list / `false` when the feature is unavailable.
- `npm run typecheck` and `npm run lint` pass. No unit tests are added.

## Files changed

| File | Change |
|---|---|
| `src/shared/platform-backend.ts` | New: `selectPlatformBackend`, `PlatformBackendSlots`, unsupported-backend Proxy |
| `src/shared/platform-features.ts` | Remove 2 dead ids; add `featureUnavailableReason`, `translatedFeatureUnavailableReason`, `isFeatureRequirementMet`; make `translatedUnavailableReason` private |
| `src/shared/platform-capabilities.ts` | Use `featureUnavailableReason` (2 sites) |
| `src/main/audio-service.ts` | Use `featureUnavailableReason` (2 sites); drop `getPlatformFeature` import |
| `src/main/mcp/manifest.ts` | Use `featureUnavailableReason`; drop `getPlatformFeature` import |
| `src/renderer/audio/CaptureSourcePool.ts` | Use `featureUnavailableReason`; drop `getPlatformFeature` import |
| `src/renderer/api/settings-schema.ts` | Use `featureUnavailableReason` (2 sites); drop `getPlatformFeature` import |
| `src/renderer/scripting/ai-vision/namespaces/clipboard.ts` | `restricted` uses `featureUnavailableReason`; drop `getPlatformFeature` import |
| `src/renderer/editors/monaco/contributions/transcript/TranscriptToolbarContributionView.ts` | Use `translatedFeatureUnavailableReason` |
| `src/renderer/editors/settings/sections/MicrophoneAudioSection.ts` | Use `translatedFeatureUnavailableReason` |
| `src/renderer/editors/settings/settings-catalog.ts` | `requiresFeature` field, two declarations, filter via `isFeatureRequirementMet`, cancellation description via `featureUnavailableReason` |
| `src/renderer/ui/app/HeaderQuickSettingsPopover.ts` | `requiresFeature` field, two declarations, filter via `isFeatureRequirementMet` |
| `src/renderer/api/creatable-items.ts` | `requiresFeature` field, clipboard declaration, filter via `isFeatureRequirementMet`; import swap |
| `src/main/clip-service.ts` | `ClipboardFilesBackend`, `selectPlatformBackend("clipboard.files", ...)`, async wrappers; no `isLinux` / `isWindows` |
| `src/main/clip-service-windows.ts` | `createWindowsClipboardFilesBackend`; functions become private |
| `src/main/clip-service-linux.ts` | `createLinuxClipboardFilesBackend`; functions become private |
| `src/ipc/main/clipboard-handlers.ts` | Ask `clipboard.files` first; keep empty list / `false` when unavailable |
| `doc/architecture/overview.md`, `key-files.md`, `folder-structure.md` | At `/document` time (completion step, not implementation): describe `platform-backend.ts`, the new helpers and the clip-service shape |

## Files that need no change

- `src/shared/platform.ts` (provides `supportedPlatform`, `SupportedPlatform`, `platform`; import-light by design).
- `src/shared/coded-error.ts` and `src/shared/capability-constants.ts` (the code is already valid; not a capability code).
- `src/main/open-windows.ts` (reads `desktop.tray` / `desktop.closeToTray` with the runtime parameter; US-2386).
- `src/main/clipboard-service.ts` (history store; US-2387; its `writeClipboardFiles` call is already inside a try/catch).
- Renderer `os-clipboard.ts`, `tree-clipboard.ts` (go through IPC, behaviour unchanged).
- Narrowed `.reason` readers: `src/main/mneme-service.ts`, `src/main/test-mode/controller.ts`,
  `src/main/test-mode/desktop-placement.ts`, `src/main/mcp/ai-vision/main-root.ts`,
  `src/renderer/editors/board/board-shortcut.ts` (US-2384), `src/renderer/scripting/ai-vision/namespaces/boards.ts`,
  `namespaces/shell.ts`.
- Plain `getPlatformFeature(...).available` readers (media grants, permission policy, snip service, tree menus,
  explorer, transcript controller, MCP section, window behavior section, boards views, etc.).
- `src/shared/i18n/en/*` and `assets/languages/*` (no catalog message is added or changed, so the translation step is skipped).
- `eslint.config.mjs` (US-2389); `src/main/terminal-launcher.ts`, `browser-registration.ts`, `tor-executable.ts`,
  `vlc-launcher.ts`, tray modules, `board-file-access.ts` (US-2384 to US-2388).
- `integration-test/run.mjs` (its note about `platform-features.ts` is unchanged; this task adds no import to
  `platform.ts`).
