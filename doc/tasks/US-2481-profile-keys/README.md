# US-2481: One module for browser partitions and profile keys

Epic: [EPIC-260](../../epics/EPIC-260.md). Findings: BRW-5 and BRW-B5 in
[05-browser.md](../../reviews/code-review-2026-12-21/05-browser.md).

## Goal

A profile with a capital letter, a space or a non-ASCII character in its name can list, revoke and delete its saved site permissions, and
they survive a restart. One module builds and parses browser partitions and profile keys, and main no longer reads
`Session.getStoragePath()` to learn which profile a session belongs to.

## Background

- `src/shared/browser-partition.ts` builds the partition: `persist:browser-<name || "default">`, `browser-incognito-<uuid>`,
  `browser-tor-<uuid>`. These strings do not change.
- `src/main/site-permission-store.ts` takes the profile from the storage folder name (`SESSION_PROFILE_PATH`), so decisions are stored under
  Electron's folder form of the name. The name-taking functions (list, has, remove, clear), called by `browser-service.ts` for
  `browser-profiles.ts`, look the **display name** up. They match only when the name is already its own folder name.
- `isSafeProfileName()` drops keys longer than 80 characters on load. A Cyrillic letter takes 6 characters of the key, so 14 letters lose
  their grants at every start.
- Six patterns read partitions or folder names: `browser-partition-policy.ts`, `browser-network-service.ts` (two),
  `tor-src-protocol.ts`, `site-permission-store.ts`, `windows-sso.ts`. No other code in `src` or `scripts` parses them.

### Measured on the pinned Electron (44.9.3), 2026-12-23

A throwaway app compared the function below with `getStoragePath()` for 1233 names (every UTF-16 unit below U+0250 alone and inside a name,
surrogates, separators, Cyrillic, umlauts, emoji, NUL, tab): no difference.

- The key is the name with ASCII letters in lower case, then UTF-8 percent-escaped (upper-case hex) for control characters, space,
  `" # % : < > ? [ ] { | } ^`, backtick, backslash, DEL and all non-ASCII. `^` is escaped (`a^b` → `a%5Eb`).
- A lone surrogate is kept as its own three bytes (`%ED%A0%80`), not replaced by U+FFFD. `TextEncoder` would give a wrong key, so the
  function encodes by code point. A lone surrogate therefore has a real key.
- `/` is not escaped and makes nested folders: `x/y` has no key. One trailing `/` is ignored by the current pattern (`x/` → `x`).
- `a/Partitions/browser-b` gets the folder `browser-a/partitions/browser-b`, which the current pattern reads as profile `b`.
- In `will-attach-webview`, `webPreferences.partition` equals `params.partition`; the session does not exist yet (`session-created` fires
  inside the `session.fromPartition` call made there) and it is the same object as the guest's `session`.

### Keys already on disk

No release ever stored a display name. The store appeared in `d794d63c2` (first tag v5.0.6) and already used the folder name; every write
takes the key from the session, and remove and clear require an existing key. So there is no second lookup and no migration.

## Design

### Owners

| Rule | Owner |
|---|---|
| Partition strings, parsing, profile name → key | `src/shared/browser-partition.ts` |
| Which partition a main-process session has | new `src/main/browser/session-partitions.ts` |
| Which partitions a feature accepts | `src/main/browser/browser-partition-policy.ts` |
| Which keys are saved (length limit) | `src/main/site-permission-store.ts` |

### `src/shared/browser-partition.ts`

`getPartitionString` is unchanged. Add (keep `isPersistentBrowserProfilePartition` where it is, in `src/main/browser/`):

```ts
const PROFILE_PREFIX = "persist:browser-";

export type BrowserPartition =
    | { kind: "profile"; profileName: string }
    | { kind: "incognito" }
    | { kind: "tor" };

/** What a partition string made by `getPartitionString` is; undefined for every other string. */
export function parseBrowserPartition(partition: unknown): BrowserPartition | undefined {
    if (typeof partition !== "string") return undefined;
    const priv = /^browser-(incognito|tor)-[0-9a-f-]+$/.exec(partition);
    if (priv) return { kind: priv[1] as "incognito" | "tor" };
    if (partition.startsWith(PROFILE_PREFIX) && partition.length > PROFILE_PREFIX.length) {
        return { kind: "profile", profileName: partition.slice(PROFILE_PREFIX.length) };
    }
    return undefined;
}

const ESCAPED = new Set(' "#%:<>?[]{|}^`\\');

/**
 * The profile's key in the permission file: the name as Electron writes it in the session's folder name
 * (`Partitions/browser-<key>`). Undefined when the name cannot be one folder (it holds a `/`).
 */
export function profileStorageKey(name: string): string | undefined {
    let key = "";
    const put = (byte: number): void => {
        const char = String.fromCharCode(byte);
        key += byte < 0x20 || byte >= 0x7f || ESCAPED.has(char)
            ? `%${byte.toString(16).toUpperCase().padStart(2, "0")}` : char;
    };
    // By code point, not TextEncoder: Electron keeps a lone surrogate as its own three bytes.
    for (const char of name || "default") {
        const code = char.codePointAt(0) as number;
        if (code < 0x80) put(code >= 0x41 && code <= 0x5a ? code + 32 : code);
        else if (code < 0x800) { put(0xc0 | (code >> 6)); put(0x80 | (code & 63)); }
        else if (code < 0x10000) { put(0xe0 | (code >> 12)); put(0x80 | ((code >> 6) & 63)); put(0x80 | (code & 63)); }
        else {
            put(0xf0 | (code >> 18)); put(0x80 | ((code >> 12) & 63));
            put(0x80 | ((code >> 6) & 63)); put(0x80 | (code & 63));
        }
    }
    return /^[^/]+\/?$/.test(key) ? key.replace(/\/$/, "") : undefined;
}
```

`parseBrowserPartition` sets no length or character limit on a profile name, because Windows sign-in has none today. Each caller keeps its own
limit, so no accepted set grows:

| Today | After | Accepted set |
|---|---|---|
| `isPersistentBrowserProfilePartition` (prefix, non-empty, ≤ 256) | `kind === "profile" && partition.length <= 256` | same |
| `PROFILE_PARTITION_RE` (`persist:browser-.+` or Incognito) | new `isProxyablePartition`: Incognito, or profile with no line terminator (`.` excludes them) | same |
| `INCOGNITO_PARTITION_RE` | `kind === "incognito"` | same |
| `TOR_PARTITION_RE` | `kind === "tor"` | same |
| `SESSION_PROFILE_PATH` (folder) | remembered `kind === "profile"` with a key | see below |
| `windows-sso.ts` pattern (folder) | the same test | see below |

The last two differ from today only for: a name holding `/Partitions/browser-` (read today as another profile, which is a bug; now no
saved decisions and no Windows sign-in), and a persistent session that no Persephone partition string made (none exists).

### `src/main/browser/session-partitions.ts` (new)

```ts
import { session, type Session } from "electron";
import { parseBrowserPartition, type BrowserPartition } from "../../shared/browser-partition";

const partitions = new WeakMap<Session, BrowserPartition>();

/** `session.fromPartition` for a browser partition: main remembers what the session is. */
export function sessionFor(partition: string): Session {
    const ses = session.fromPartition(partition);
    const parsed = parseBrowserPartition(partition);
    if (parsed) partitions.set(ses, parsed);
    return ses;
}

/** Undefined for a session that is not a known browser session. */
export function partitionOf(ses: Session): BrowserPartition | undefined {
    return partitions.get(ses);
}
```

Callers: `will-attach-webview` (every webview, so every page), `browserNetworkService.apply`, `clearProfileData`, `clearCache`,
`SiteExtensionRequestService.registerPartition`.

**Why nothing can ask before the session is remembered.** A permission is asked by a document, a frame or a service worker of a session.

- A document on a browser session exists only in a `<webview>` or in its popup. `will-attach-webview` runs in main before the guest is
  created (measured), and a popup uses its opener's session. This covers the app window and the browser-session windows.
- A service worker runs only on a session object that exists. Main creates browser sessions only at the callers above, or for Tor
  (`setProxyForPartition`, an in-memory session with no stored service worker before its first webview).
- Each caller creates and remembers in one synchronous step, so no request can arrive between them. `session-created` listeners run inside
  `fromPartition`, but they only install handlers.
- The other `session.fromPartition` calls in main are for the app, file-access and preview sessions, or for partitions already on a route
  (`routed-fetch-protocol.ts`, `isProxiedSession`, `isTorSession`).

A later call site that forgets the helper fails closed: **unknown means no Windows sign-in, no saved decisions and no grant by prompt**.
Silent grants (fullscreen, pointer lock, clipboard write, media keys, keyboard lock) stay as they are.

### Permission keys (`site-permission-store.ts`)

```ts
/** 80 name characters (the longest the permission endpoints accepted) × 9 (a 3-byte character as three %XX). */
const PROFILE_KEY_MAX_LENGTH = 80 * 9;
```

It is the only limit, used on load and on every name lookup. A name with a longer key keeps its decisions in memory for the run, like a
name with no key, so nothing reaches the file that Settings cannot manage.

Before → after:

```ts
// before
const SESSION_PROFILE_PATH = /[\\/]Partitions[\\/]browser-([^\\/]+)[\\/]?$/i;
return profile.length <= 80 && ...                        // in isSafeProfileName
private readonly sessionProfiles = new WeakMap<Session, string | null>();
profileNameFor(ses: Session): string | null { /* reads ses.getStoragePath() */ }

// after
return profile.length <= PROFILE_KEY_MAX_LENGTH && ...

function savedKey(profileName: string): string | undefined {
    const key = profileStorageKey(profileName);
    return key !== undefined && key.length <= PROFILE_KEY_MAX_LENGTH ? key : undefined;
}

/** A saved profile's key, null for decisions kept in memory, undefined for an unknown session. */
profileKeyFor(ses: Session): string | null | undefined {
    const partition = partitionOf(ses);
    if (!partition) return undefined;
    return partition.kind === "profile" ? savedKey(partition.profileName) ?? null : null;
}
```

- `get()` returns undefined for an unknown session; `list(ses, origin)` returns `[]`; `reset()` and `setSitePermissionDecision()` return false.
- `listProfilePermissionDecisions`, `hasSavedProfilePermissionDecisions`, `removeProfilePermissionDecision` and
  `clearProfilePermissionDecisions` take a **name** and convert it with `savedKey()`; no key means empty, false or no-op. The class methods
  stay keyed by key.

`permission-policy-service.ts`, `promptForRequest` (both the normal and the File System Access prompt pass through it):

```ts
// before
if (!promptHandler) { callback(false); return; }
pending.set(requestId, { ..., profileName: sitePermissionStore.profileNameFor(ses), ... });
// after
const profileName = sitePermissionStore.profileKeyFor(ses);
if (!promptHandler || profileName === undefined) { callback(false); return; }
pending.set(requestId, { ..., profileName, ... });
```

`browser-service.ts`: the endpoint check stops repeating name rules the key function now owns (today a name with `\` or over 80 characters
can save grants that can never be listed):

```ts
// before
return typeof name === "string" && name.trim().length > 0 && name.length <= 80 && !/[\\/]/.test(name)
    && !Array.from(name).some(/* control characters */);
// after
return typeof name === "string" && name.trim().length > 0;
```

### Profiles that share a key

Keys are equal only for names that differ in ASCII letter case (or by one trailing `/`). Such profiles also share the folder on disk, though
Electron gives them separate session objects. `canAdd` already blocks this between saved profiles. It does not block **"Default"** beside the
built-in profile (`""`, partition `persist:browser-default`; a profile named exactly `default` is the same session):

- list: both rows show the same grants;
- revoke (one or all): removes them for both;
- delete "Default": `browserProfiles.remove` clears its partition data (the shared folder, as today) and calls
  `clearPermissionDecisions("Default")`, which now removes the `default` grants. The built-in profile is asked again. Removing is the safe
  direction, so there is no special case.

### Windows sign-in

```ts
// before: eligibleSessions cache + getStoragePath() pattern
function isEligibleSession(ses: Session): boolean {
    const partition = partitionOf(ses);
    return partition?.kind === "profile" && profileStorageKey(partition.profileName) !== undefined;
}
```

No length limit here, as today. Incognito, Tor, app and file-access sessions stay excluded. Delete `eligibleSessions`.

## Implementation plan

- [x] 1. Add the two tests below and run them on the unfixed code; both must fail.
- [x] 2. `src/shared/browser-partition.ts`: add `BrowserPartition`, `parseBrowserPartition`, `profileStorageKey`.
- [x] 3. Add `src/main/browser/session-partitions.ts`.
- [x] 4. `src/main/browser/browser-partition-policy.ts`: rewrite `isPersistentBrowserProfilePartition` on the parser; add
  `isProxyablePartition`.
- [x] 5. `src/main/browser-service.ts`:
  - in `will-attach-webview`, before the `isPersistentBrowserProfilePartition` test:
    `const partition = webPreferences.partition ?? params.partition; if (parseBrowserPartition(partition)) sessionFor(partition);`
  - `clearProfileData` and `clearCache`: `sessionFor(partition)` in place of `session.fromPartition(partition)`;
  - shorten `validProfileName`.
- [x] 6. `src/main/browser-network-service.ts` (shared with US-2479; only these edits):
  - delete `PROFILE_PARTITION_RE`, `INCOGNITO_PARTITION_RE` and their comments; import `isProxyablePartition`, `parseBrowserPartition`,
    `sessionFor`;
  - `apply`: `if (!isProxyablePartition(partition))`, and `const ses = sessionFor(partition);`
  - `release`: `if (parseBrowserPartition(partition)?.kind !== "incognito") return;` (if US-2479 has removed `release`, apply the same
    test wherever it moved the check).
- [x] 7. `src/main/tor-src-protocol.ts`: delete `TOR_PARTITION_RE`; `if (parseBrowserPartition(host)?.kind !== "tor")`.
  `src/main/tor-service.ts`: **no edit**.
- [x] 8. `src/main/site-extension-request-service.ts`: `this.register(sessionFor(partition));`, drop nothing else.
- [x] 9. `src/main/site-permission-store.ts` and `src/main/permission-policy-service.ts`: as above.
- [x] 10. `src/main/windows-sso.ts`: as above. US-2477 moves the caller of `wantsWindowsSso`; its signature does not change.
- [x] 11. `npm run typecheck`, `npm run lint`, run the new test file, live smoke test (a throwaway profile "Work Két": allow, list,
  revoke, delete).
- [x] 12. Docs: `doc/architecture/browser-editor.md` (permission and Windows sign-in paragraphs that name the storage path),
  `doc/architecture/key-files.md` (`browser-partition.ts` row, new `session-partitions.ts` row).

### Implementation notes

- Unfixed code (2026-12-23): both tests failed. Each opened the Settings menu and got "No saved site permissions" instead of the origin
  (in test 2 the page already read `granted`). Fixed code: both pass. `npm run typecheck` and `npm run lint` pass.
- `--area browser/permissions/profile-keys` matches nothing: the module id is the folder. Each test was run alone with
  `--area browser/permissions --test <title text>`.
- The Settings menu is a UIKit menu, which `menus[0]` does not cover, so the test reads and clicks its rows through `window.screen`.
- Step 11's live smoke test is the UI test itself (isolated profile); no profile was added to the user's app.

## Tests

New file `integration-test/tests/browser/permissions/profile-keys.test.mjs` (`permissions.test.mjs` requires its popup test to stay last).
Fixture page `fixturePage(ctx, "permissions", "notifications.html")`; `origin = new URL(ctx.httpUrl("/")).origin`.

Shared steps in the file:

- `addProfile(ctx, name)`: set `browser-profiles` to the current list plus `{ name, color: "Dodger Blue" }`.
- `openSettingsMenu(ctx, name)`: `ctx.app.pages.showSettingsPage()`; with `window.screen.evaluate`, take the visible
  `[data-name="browser-profile-permissions"]` whose parent text contains the name and set `data-us2481="permissions"` on it; click that
  selector with `ctx.call("window.screen.click", [...], { dialog: true })`; return `menus[0].items`.
- `menus[0].click("Revoke all site permissions")` revokes; `menus[0].close()` closes.
- `removeProfile(ctx, name)`: in the same row header the last child is "Remove profile"; tag and click it, then
  `ctx.call("dialogs[0].click", ["Delete"], { dialog: true })`.

**Test 1: "a profile with a capital, a space and an accent lists, revokes and deletes its permissions"** (name `US-2481 Work Két`)

1. Add the profile; open the fixture page with `{ profile: name }`.
2. Click `#request-notification`, then `[data-name="permission-allow"]`; wait for the text `granted`.
3. Settings menu: it has an item whose label is the origin (unfixed code: only "No saved site permissions").
4. Click "Revoke all site permissions"; reopen the menu: "No saved site permissions". Reload the page:
   `Notification.permission` is not `"granted"`.
5. Request again and Allow. Close the page, remove the profile, add it again, open the page: `Notification.permission` is not `"granted"`,
   and the Settings menu has no saved permission.
6. `finally`: close menus, dialogs and pages; restore `browser-profiles`.

**Test 2: "decisions already in the file are found after a start"**, `{ requires: ["launch"] }`

Names: `US-2481 Old Két` and `US-2481 Робочий профіль` (key longer than 80). The test computes each key without the app code:
`encodeURIComponent(name.replace(/[A-Z]/g, (c) => c.toLowerCase()))`, which equals Electron's form for letters, digits, spaces and `-`.

1. `data = path.join((await ctx.app.main.runtime.paths).userData, "data")`.
2. `await ctx.restartApp(() => fs.writeFileSync(path.join(data, "browser-permissions.json"), JSON.stringify({ version: 1, profiles:
   { [key1]: { [origin]: { notifications: "allow" } }, [key2]: { [origin]: { notifications: "allow" } } } })))`.
3. Add both profiles. For each: open the page with `{ profile }`, `Notification.permission` is `"granted"`; the Settings menu lists the
   origin. Then revoke through the menu and check the key is gone from the file (`ctx.waitFor` on reading it).
4. `finally`: close pages and menus, restore `browser-profiles`.

Run only this file: `npm run test:ui -- --area browser/permissions/profile-keys` (through the epic's `heavy.sh` lock).

## Concerns

- **Old leftovers.** A profile deleted before this fix left its grants in the file. A new profile with the same name already gets them
  today; after the fix they are also listed and can be revoked. They cannot be told apart from live grants without comparing keys with the
  profile list, which is not part of this task.
- **Returning grants.** Entries with keys over 80 characters come back if nothing has rewritten the file since they were dropped.
- **Long names on disk (not changed).** A folder name over 255 characters cannot be created, so a profile with about 42 or more Cyrillic
  letters keeps no cookies or storage between runs. Its permission key is still valid.
- **Parallel tasks.** US-2478 and US-2480 also edit `will-attach-webview`; keep the `sessionFor` line before any early return. US-2479
  edits `browser-network-service.ts` and may move the Incognito check. It need not change `private-session.ts` for this task.

## Acceptance criteria

- For `Work Két`: an allowed permission is listed in Settings, can be revoked, and is not granted after the profile is deleted and created
  again.
- A file written by the current release is read unchanged, including a key longer than 80 characters.
- Partition strings and the permission file format are unchanged.
- No `getStoragePath()` call and no partition or folder pattern is left outside `browser-partition.ts`.
- An unknown session gets no Windows sign-in, no saved decision and no prompt grant; sign-in eligibility is otherwise unchanged.

## Files changed

| File | Change |
|---|---|
| `src/shared/browser-partition.ts` | `parseBrowserPartition`, `profileStorageKey` |
| `src/main/browser/session-partitions.ts` | New: `sessionFor`, `partitionOf` |
| `src/main/browser/browser-partition-policy.ts` | Predicates on the parser |
| `src/main/browser-service.ts` | Remember at attach and clear; shorter name check |
| `src/main/browser-network-service.ts` | Parser and `sessionFor` in `apply` / `release` |
| `src/main/tor-src-protocol.ts` | Parser |
| `src/main/site-extension-request-service.ts` | `sessionFor` |
| `src/main/site-permission-store.ts` | Key conversion, limit, unknown session |
| `src/main/permission-policy-service.ts` | No prompt for an unknown session |
| `src/main/windows-sso.ts` | Eligibility from the remembered partition |
| `integration-test/tests/browser/permissions/profile-keys.test.mjs` | New tests |
| `doc/architecture/browser-editor.md`, `doc/architecture/key-files.md` | Text |

No change: `src/main/tor-service.ts`, `src/main/network-logger.ts`, `src/main/browser/private-session.ts`,
`src/renderer/api/browser-profiles.ts` (it passes names; main converts), the profiles settings UI, `src/main/json-file-store.ts`,
`src/ipc/`, translations and user guides.
