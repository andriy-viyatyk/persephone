# US-2267: Clear the remaining page caches when a browser tab closes

## Goal

When a profile browser page closes, also clear the profile's shared compression dictionaries and its
GPU shader caches, so a profile with no open pages keeps only site data (cookies, localStorage,
IndexedDB, …) and no page caches.

## Background

Closing a browser page already clears the profile partition's caches:

- `src/renderer/editors/browser/BrowserEditor.ts:230-234` — `dispose()` calls
  `this.guest.clearCache(this.partition)` for every non-private page.
- `src/renderer/editors/browser/BrowserGuestChannel.ts:31` → IPC `BrowserChannel.clearCache`
  (`src/ipc/browser-ipc.ts:19`, handler `src/ipc/main/browser-handlers.ts:31`).
- `src/main/browser-service.ts:302-309` — `clearCache(partition)` (persistent profile partitions only):

  ```ts
  await Promise.all([ses.clearCache(), ses.clearCodeCaches({}),
      ses.clearStorageData({ storages: ["serviceworkers", "cachestorage"] })]);
  ```

This works. On the user's machine, with no browser tabs open, each profile's HTTP `Cache` was only the
0.8 MB empty index and `Service Worker` was empty. What survives (measured 2026-12-01):

| Partition folder | default | evergreen | Cleared today? |
|---|---|---|---|
| `Shared Dictionary` | 19 MB | 15 MB | No. `clearCache()` leaves it ([Electron docs](https://www.electronjs.org/docs/latest/api/session#sesclearshareddictionarycache): use `clearSharedDictionaryCache`) |
| `GPUCache`, `DawnWebGPUCache`, `DawnGraphiteCache` | ~16 MB | ~6 MB | No |
| `Code Cache` | 2.8 MB | 1 MB | Partly (`clearCodeCaches({})`); the remainder looks like the `wasm` / index files |
| IndexedDB, WebStorage, File System, Local Storage, cookies | ~290 MB | ~190 MB | Intentionally kept: site data |
| `Session Storage` | 5.8 MB | 3.3 MB | Chromium-managed; out of scope |

Electron 44 has what is needed (`node_modules/electron/electron.d.ts`):
- `Session.clearSharedDictionaryCache(): Promise<void>` (line ~13720)
- `clearStorageData({ storages: [..., "shadercache"] })` (line ~21569)

Precedent for a fuller clear: `emptyClosedSession` in `src/main/browser-network-service.ts:45`
(Incognito/in-memory partitions) and the Tor clear in `src/main/tor-service.ts:444-447`.

## Implementation plan

- [x] `src/main/browser-service.ts` `clearCache(partition)`: add `ses.clearSharedDictionaryCache()` and
      add `"shadercache"` to the `storages` list. Keep the persistent-partition guard and the single `Promise.all`.

  Before:
  ```ts
  const ses = session.fromPartition(partition);
  await Promise.all([ses.clearCache(), ses.clearCodeCaches({}), ses.clearStorageData({ storages: ["serviceworkers", "cachestorage"] })]);
  ```
  After:
  ```ts
  const ses = session.fromPartition(partition);
  // Page caches only — cookies, localStorage, IndexedDB and File System are site data and stay.
  await Promise.all([
      ses.clearCache(),
      ses.clearCodeCaches({}),
      ses.clearSharedDictionaryCache(),
      ses.clearStorageData({ storages: ["serviceworkers", "cachestorage", "shadercache"] }),
  ]);
  ```
- [x] `src/renderer/editors/browser/BrowserEditor.ts:230`: the comment "Clear HTTP cache for this partition
      to free disk space." becomes "Clear this profile's page caches (HTTP, code, shader, shared dictionaries)
      to free disk space; site data stays."
- [ ] Live check in a dev build: open a page in the default profile, browse a few sites, close it, then
      compare the sizes of `Partitions/browser-default/{Shared Dictionary,GPUCache,DawnWebGPUCache,DawnGraphiteCache}`.
      If the Dawn folders survive `shadercache`, record that under Concerns. Don't add file deletion for
      folders Chromium holds open.

### Verification results (2026-12-01, same calls run from `main.script.execute` on `persist:browser-default`)

- `clearSharedDictionaryCache()`: `Shared Dictionary` 18.96 MB → 0.08 MB, with no page of the profile open.
- `clearCodeCaches({})`: `Code Cache/js` and `Code Cache/wasm` are empty. The remaining 2.8 MB is
  `Code Cache/electron-preload`, Electron's own preload V8 cache, which is expected to stay.
- `"shadercache"` with **no page of the profile open**: no effect (`GPUCache` 5.8 MB, `DawnWebGPUCache` 9.8 MB unchanged).
- `"shadercache"` with **a page of the profile open**: `GPUCache`, `DawnWebGPUCache` and `DawnGraphiteCache` all
  went to their 0.53 MB empty index. Chromium clears the GPU disk cache only while the partition's cache is
  registered, which needs a live guest of that partition.
- Still open: whether the clear in `BrowserEditor.dispose()` catches the shader cache when the **last** page
  of a profile closes. It runs after `webview.dispose()`, so the guest may already be gone. Check after a
  restart: browse a graphics-heavy page, close the tab, and measure `GPUCache`. If it survives, accept it
  (decision 2 below). The next close with another page of the profile open clears it.

## Concerns (decided)

1. **Other open pages of the same profile.** The clear is partition-wide and already runs while other
   pages of that profile are open (existing behavior for the HTTP cache). Clearing shader caches under a
   live page only costs a shader recompile, and clearing dictionaries only loses a compression
   optimisation. Decision: no "last page of this profile closed" check.
2. **Dawn caches.** `shadercache` may cover only `GPUCache` and not `DawnWebGPUCache` /
   `DawnGraphiteCache`. Decision: accept whatever the Electron API clears and record the measured result in
   this document; no hand deletion of folders Chromium holds open.
3. **Out of scope:** removed-profile partition folders (`Partitions/browser-<name>` stays after Settings →
   remove profile, with ~3 MB of empty cache shells), Session Storage, and the app's own `Cache` folder.

## Acceptance criteria

- Closing a profile browser page clears the profile's HTTP cache, code cache, service workers, Cache
  Storage, shared dictionaries and GPU shader cache; site data (cookies, localStorage, IndexedDB, File
  System) is untouched, so the user stays signed in.
- Incognito and Tor pages behave as before.
- `npm run lint` and `npm run typecheck` pass.

## Files changed

| File | Change |
|---|---|
| `src/main/browser-service.ts` | `clearCache(partition)` also clears shared dictionaries and the shader cache |
| `src/renderer/editors/browser/BrowserEditor.ts` | Comment on the dispose-time clear names what is cleared |

**No changes needed:** `src/ipc/browser-ipc.ts`, `src/ipc/main/browser-handlers.ts`,
`src/renderer/editors/browser/BrowserGuestChannel.ts` (the IPC path stays the same);
`src/main/browser-network-service.ts` and `src/main/tor-service.ts` (Incognito/Tor already clear everything);
`src/renderer/api/browser-profiles.ts` (profile removal is out of scope).
