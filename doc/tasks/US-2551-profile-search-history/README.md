# US-2551: Deleting or clearing a browser profile leaves nothing behind and changes no route

Epic: [EPIC-271](../../epics/EPIC-271.md). Finding: BRW2-B6 ([05-browser.md](../../reviews/code-review-2026-12-24/05-browser.md)).

## Goal

"Delete profile" and "clear data" also remove the profile's search history, in every window, and empty the Electron session as
completely as the end of a private session does. A page of a deleted proxied profile stays on its proxy.

## Background

- `browserProfiles.remove` / `clearData` (`src/renderer/api/browser-profiles.ts`) are called only from Settings
  (`BrowserProfilesSectionModel.handleRemoveProfile` / `handleClearData`). No script, `call` or dialog API reaches them.
- `editors/browser/browser-search-history.ts` owns `browserSearchHistory-<profile>.txt` in the data folder (up to 2,000 searches and
  host names). `searchHistoryManager` keeps one storage per profile **per window**, with the entries in memory and a `FileWatcher`.
  Nothing deletes the file; `clear()` has no caller.
- `add` and `removeMany` write the **in-memory** list, so a window that has not yet seen a change writes old entries back.
- A deleted file is safe for watchers: a file watch watches the parent folder, sends `deleted`, and `fileChanged` then loads `[]`.
- Main: `browserService.clearProfileData` (`src/main/browser/browser-service.ts`) does only `clearStorageData` and `clearCache`.
  `emptyPrivateSession` (`src/main/browser/private-session.ts`) also closes connections and clears code caches, host and auth caches.
- **Open pages of a removed profile stay open** and keep its partition. Nothing closes them today.
- **A deleted proxied profile's open page goes direct today.** `BrowserProfileNetworkModel` (`editors/browser/`) watches
  `browser-profiles`; `resolveProfileNetwork` finds no entry and returns `direct`, and `armProxy` applies it to the page's session.
  A change of the default or Incognito network, and Retry after a failed apply, take the same path.
- Built-in default profile: name `""`, file `browserSearchHistory-default.txt`, partition `persist:browser-default`.
- `integration-test/tests/tools/settings-page/settings-page.test.mjs` (US-2534) replaces the IPC handler `browser:clear-profile-data`
  to make "clear data" fail. Keep the channel.

### Data kept for a profile, and what "delete" and "clear data" do with it

| Data | Delete | Clear data | Decision |
|---|---|---|---|
| Cookies, storage, service workers, HTTP cache | yes (today) | yes (today) | unchanged |
| Code caches, shared dictionaries, host and auth caches, open connections | **add** | **add** | the shared function |
| Search history file and its copies in memory | **add** | **add** | this task |
| Saved site permission decisions | yes (today) | no | unchanged: "clear data" names cookies, storage, cache; permissions have their own menu |
| Color, network, bookmarks file path (settings entry) | yes (today) | no | unchanged |
| The bookmarks `.link.json` file | no | no | the user's own file at a path the user chose |
| Board URL-scheme answers (`content/page-scheme-handoff.ts`) | no | no | memory only, ends with the app |
| Downloads list, search engine choice, zoom | no | no | not kept per profile |

The confirmations promise "all browsing data (cookies, storage, cache)". With this task that is true; **no message changes**.

## Implementation plan

1. [x] New `src/main/browser/empty-session.ts`, the one "empty a session" function:

   ```ts
   /** Release everything a session holds. The proxy is not touched. Every step runs; the failures are returned. */
   export async function emptySession(ses: Session): Promise<string[]>
   ```

   - First `ses.closeAllConnections()`, then in parallel: `clearStorageData()`, `clearCache()`, `clearCodeCaches({})`,
     `clearSharedDictionaryCache()`, `clearHostResolverCache()`, `clearAuthCache()`.
   - Each step in its own `try`; a failure adds `"<step name>: <errMessage(error)>"` to the returned list.
2. [x] `private-session.ts`: delete `emptyPrivateSession`. In `endPrivateSession` call `emptySession(session.fromPartition(partition))`
   and `console.warn` each returned failure with the partition (same prefix `[private-session]`). `endStep` stays for the other steps.
3. [x] `browser-service.ts`, `clearProfileData`: replace the two clear calls with

   ```ts
   const failures = await emptySession(sessionFor(partition));
   // The renderer keeps the profile and tells the user, so they can try again.
   if (failures.length) throw new Error(failures.join("; "));
   ```

   `clearCache` (page close) stays as it is: it must keep site data.
4. [x] `browser-search-history.ts`:
   - `getFileName`: a name must stay one file. Replace `/` with `%2F` and `\` with `%5C` in the name. Other names keep their file.
   - Replace `save` and the `loaded` flag with one writer that reads the file in the same queued task (imports: `onDataPath` from
     `../../api/data-files`, `readDataFile` and `writeFileAtomic` from `../../../shared/node/durable-file`, `decodeBuffer` from
     `../../core/utils/text-encoding`):

     ```ts
     /** The file is the truth: a window with an old list in memory must not write removed entries back. */
     private change = async (apply: (entries: string[]) => string[]): Promise<void> => {
         this.state.update((s) => { s.entries = apply(s.entries); }); // the URL bar reads this at once
         const filePath = await fs.dataFileName(getFileName(this.profileName));
         await onDataPath(filePath, async () => {
             const read = await readDataFile(filePath, (content) => decodeBuffer(content).content);
             if (read.status !== "ok" && read.status !== "missing") throw read.error; // locked: never overwritten
             const entries = apply(parseEntries(read.status === "ok" ? read.value : ""));
             this.state.update((s) => { s.entries = entries; });
             if (read.status === "missing" && !entries.length) return; // nothing to create
             const content = entries.join("\n");
             this.echoGuard.arm(content);
             await writeFileAtomic(filePath, content);
         });
     };
     ```

     `parseEntries` is the split/trim/filter that `load` does today; `load` uses it too. Do not call `fs.getDataFile` or
     `fs.saveDataFile` inside the task (same queue: it would wait for itself).
   - `add` = `change` with "query first, without its duplicate, cut to `MAX_ENTRIES`"; `removeMany` = `change` with the filter.
   - `init`: remove the `fs.prepareDataFile` call, so opening a page never creates an empty history file. The watcher accepts a missing
     file, and `writeFileAtomic` creates folders.
   - Remove `clear` (no caller).
   - `SearchHistoryManager.forSession`: after the private check, a profile that is no longer in the list keeps no history. This stops an
     open page of a deleted profile, in any window, from creating the file again:

     ```ts
     if (profileName && !settings.get("browser-profiles").some((profile) => profile.name === profileName)) return undefined;
     ```

     (`settings` from `../../api/settings/settings`, not `browser-profiles.ts`: no import back into the caller.)
   - A failed write must not break a navigation or become an unhandled rejection. The callers (`BrowserNavigationModel` two `add`
     calls, `BrowserUrlBarModel.handleClearVisible`) do not await, so `change` never rejects: wrap its body from `fs.dataFileName` on in
     `try`/`catch` and report with `reportSaveFailed(filePath, error)` (`../../api/data-file-report`), once until a write succeeds (a
     `failing` flag, as in `watched-data-file.ts`). `delete` does not use `change` and still throws.
   - `SearchHistoryManager.delete(profileName)` (owner of the removal):

     ```ts
     async delete(profileName: string): Promise<void> {
         this.storages.get(profileName || "default")?.forget(); // state.entries = []
         await fs.deleteDataFile(getFileName(profileName)); // queued with the writes; a missing file is fine
     }
     ```

5. [x] `src/renderer/api/browser-profiles.ts`: a local helper with a dynamic import (the editor chunk stays lazy; it is not there to break a
   cycle):

   ```ts
   async function deleteSearchHistory(name: string): Promise<void> {
       const { searchHistoryManager } = await import("../editors/browser/browser-search-history");
       await searchHistoryManager.delete(name);
   }
   ```

   - `remove`: `clearProfileData` → `clearPermissionDecisions` → `await deleteSearchHistory(name)` → remove the settings entry and the
     default → `await deleteSearchHistory(name)` again (a page of the profile may have written between the first delete and the removal
     of the entry; comment this). A failure in one of the first three keeps the entry, so the user can try again.
   - `clearData`: `async`; `await ipcRenderer.invoke(...)`, then `await deleteSearchHistory(profileName)`. Change the interface type to
     `Promise<void>`.
6. [x] `src/renderer/editors/browser/BrowserProfileNetworkModel.ts` (owner of the page's route): a deleted profile keeps the route that
   was last asked for.

   ```ts
   /** The network `armProxy` last asked for. */
   private lastNetwork: BrowserNetwork | undefined;

   /** A deleted profile's open page stays on its last route: with no entry left, the settings would read as "direct". */
   private desiredNetwork(): BrowserNetwork {
       const { profileName, isIncognito } = this.model.state.get();
       const removed = !isIncognito && !!profileName
           && !settings.get("browser-profiles").some((profile) => profile.name === profileName);
       return (removed && this.lastNetwork) || resolveProfileNetwork(profileName, isIncognito);
   }
   ```

   - `armProxy`: `const network = this.desiredNetwork(); this.lastNetwork = network;` instead of the `resolveProfileNetwork` call. The
     unchanged key returns early, so nothing is applied; after a failed apply (`appliedKey` cleared) Retry applies the same proxy again.
   - `routed`: use `this.desiredNetwork().kind === "proxy"`. `imageRoute` needs no change: `networkToken` stays set (profile image
     route), a route that is not ready is closed, and with no token `routed` keeps it closed.
7. [x] Docs: `doc/architecture/browser-editor.md` (search history section: removed with the profile's data; the writer reads first; a
   deleted profile's open page keeps its route).
   `doc/architecture/key-files.md` browser page, if it lists the session files: add `empty-session.ts`.

No change: `BrowserProfilesSectionModel.ts`, `BrowserNavigationModel.ts`, `BrowserUrlBarModel.ts`, `browser-handlers.ts`, `browser-ipc.ts`,
`site-permission-store.ts`, the i18n files. No new English messages.

## Concerns

- **Open pages of a removed profile** stay open and their session collects cookies and cache again, so a new profile of the same name can
  see what the page did after the delete. History is covered (step 4). Closing those pages is not part of this task (open decision).
- **A page whose profile is not listed keeps no search history** (decision). `pages.showBrowserPage({ profileName })` accepts any name
  today (only `ctx.openBrowser` and board sessions refuse unknown ones): the page gets its own persistent partition on a direct route.
  It still opens and browses; it records and suggests nothing.
- **Follow-up, not covered:** a *new* page of a deleted proxied profile has no last route and arms as **direct**: restore after a restart,
  duplicate, move to another window, or `showBrowserPage` with that name. In the same run it also sets the shared partition direct, so
  an older open page follows. Refusing it would change what `showBrowserPage` promises for an unlisted name; it needs its own task.
- **Other windows** see the history delete through the file watcher: the watch of a file watches its folder and reports `deleted`
  (`path-watch-service.ts`, `classify`), `FileWatcher.onFileChange` calls `fileChanged`, `getDataFile` returns `undefined`, and `load`
  then sets `SearchHistoryStorage.state.entries` to `[]`. So a page open in another window stops suggesting the entries.
- **`closeAllConnections` with open pages** (persistent profile): requests in flight, WebSockets and running downloads of that profile fail,
  and the pages connect again. This is accepted: a connection can carry a login (NTLM), which "clear data" must end. The proxy stays set.
- **A user profile named "default"** (any case) shares the built-in default's partition, permissions and history file: it is the same data
  under two names, so deleting or clearing either removes it, as for cookies today. No change here (open decision: reserve the name).
- **Names with other characters** that Windows does not allow in a file name (`: * ? " < > |`) never get a history file there; delete
  finds nothing (`ENOENT`, checked in Node) and succeeds. A file that an older build wrote into a subfolder for a name with `/` stays.
- **Another window** learns the removed profile from the settings file (about 300 ms). A visit inside that time can create the file again;
  accepted.
- A private partition gains `clearSharedDictionaryCache`; harmless.

## Test

File: `integration-test/tests/browser/profiles/profiles.test.mjs`. `requires: ["launch"]`.

Setup for both: add a profile `US-2551 <time stamp>` to `browser-profiles` with `network: { kind: "proxy", protocol: "http",
host: "127.0.0.1", port }` pointing to a loopback `node:http` server that destroys every `connect` socket. A search then records its text
and never reaches the search engine. The fixture server on `127.0.0.1` stays direct. The history file is
`path.join(await userData(ctx), "data", "browserSearchHistory-<name>.txt")` (`userData` from `../../boards/helpers.mjs`), read with
`ctx.callText("fs.read", [file])` and checked with `ctx.app.fs.exists`. Settings rows: `profileRow` / `clickAndAsk` as in
`settings-page.test.mjs`; "Remove profile" is the last button of the row's header, "clear data" is found by its text; confirm with
`dialogs[0].click` "Delete" / "Clear". Restore `browser-profiles` and close all pages and windows in `finally`.

1. **"deleting a browser profile deletes its search history"**
   1. `openBrowserPage(ctx, fixture, { profile })`, then `page.editor.navigate("us2551 secret words")`; wait until the file holds the words
      and `127.0.0.1`. Close the page.
   2. Delete the profile in Settings. Wait until the profile is out of `browser-profiles`.
   3. Assert that the file does not exist.
   4. Add the same profile again, open the fixture page, wait for the file, and assert that it does not hold the words.
   - Fails today at step 3.
2. **"clearing a profile's data clears its search history in every window"**
   1. Page A in the main window: visit and search as above. Second window (`moveToNewWindow` of an anchor page, as in
      `private-sessions.test.mjs`), there `windows[i].pages.showBrowserPage({ profileName, url })`, then search other words with its
      `editor.navigate`. Both windows now hold history in memory.
   2. Settings in the main window: "clear data". Wait until the file does not exist.
   3. In window B navigate to `fixture + "?after=1"`; wait for the file.
   4. Assert that the file holds `127.0.0.1` and neither search text.
   - Fails today at step 2.

3. **"a deleted proxied profile's open page stays on its proxy"** (`browser/profiles/route.test.mjs`, with its `withServers` and
   `withProfile`; `requires: ["launch"]`)
   1. Open `http://route-test.invalid/page` with the profile; wait until the loopback proxy has the request.
   2. Delete the profile in Settings (as above), wait until it is out of `browser-profiles`, then `settle(ctx)`.
   3. `main.script`: `await electron.session.fromPartition("persist:browser-<name>").resolveProxy("http://route-test.invalid/after")`;
      assert it is `PROXY 127.0.0.1:<proxy port>`.
   4. Only then `page.editor.navigate("http://route-test.invalid/after")` and wait until the proxy has that request.
   - Fails today at step 3 with `DIRECT`. `resolveProxy` sends nothing, and the test stops before navigating, so no DNS query for the
     made-up name leaves the computer. (`.localhost` cannot be used: Chromium never sends loopback names to a proxy.)

Not tested: the added session steps (code caches, auth and host caches have no cheap observable effect); "clear data" failing is already
covered by US-2534. Run US-2534 once, because `clearData` changed.

### Results on the unfixed code

- "deleting a browser profile deletes its search history": FAILED as expected (the file still exists after the delete).
- "clearing a profile's data clears its search history in every window": FAILED as expected (the file still exists).
- "route state: a deleted proxied profile's open page stays on its proxy": FAILED as expected (`DIRECT`).

The Settings actions that the two files share are in the new `integration-test/tests/browser/profiles/helpers.mjs`.

### Results on the fixed code

The three new tests PASS, and so do the two US-2534 tests ("a failed Clear Data", "a failed Remove Profile"), run singly with 0
skipped. `typecheck` and `lint` pass. Not tested: an open page of a deleted profile not creating the file; Retry or a later network
setting change on such a page; a locked history file; a failing session step in main (the US-2534 tests replace the whole handler).

## Acceptance criteria

- [x] After "delete profile" no `browserSearchHistory-<name>.txt` exists, and a new profile of that name suggests nothing.
- [x] After "clear data" the history is gone in every open window and does not come back with the next visit.
- [x] An open page of a deleted profile does not create the file again. (Checked live in the dev app.)
- [ ] An open page of a deleted proxied profile stays on its proxy, also after a network setting change or Retry.
- [ ] A locked history file does not break navigation and causes no unhandled rejection.
- [ ] One function empties a session for both a private session's end and "clear profile data"; a failed step does not skip the others, and
  a failed clear keeps the profile and shows the existing error.
- [x] `npm run typecheck` and `npm run lint` pass; the new tests pass.

## At epic end

- `doc/architecture/browser-editor.md`; `key-files.md` if step 7 applies.
- User guides: the profile section of `assets/guides/editors/browser/index.md` (search history goes with the data); a `whats-new.md` line.

## Files changed

| File | Change |
|---|---|
| `src/main/browser/empty-session.ts` | New: `emptySession` |
| `src/main/browser/private-session.ts` | Uses `emptySession` |
| `src/main/browser/browser-service.ts` | `clearProfileData` uses `emptySession` and reports failures |
| `src/renderer/editors/browser/browser-search-history.ts` | Read-first writer, `delete`, unlisted profile keeps none, safe file name |
| `src/renderer/api/browser-profiles.ts` | `remove` and `clearData` delete the history |
| `src/renderer/editors/browser/BrowserProfileNetworkModel.ts` | A deleted profile's page keeps its route |
| `doc/architecture/browser-editor.md` | Search history |
| `integration-test/tests/browser/profiles/profiles.test.mjs` | Two tests |
| `integration-test/tests/browser/profiles/route.test.mjs` | One test |
| `integration-test/tests/browser/profiles/helpers.mjs` | New: Settings profile actions for the tests |
